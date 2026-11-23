//! One `browser` tool that drives Chrome over the DevTools protocol, so the agent can look at the app it is
//! building: open a page, see what is clickable, click and type, read the console, take a screenshot.
//!
//! Typical run: `goto http://localhost:3000` -> `snapshot` (numbered elements) -> `click ref=3` -> `console`.
//! By default it starts its own throwaway headless Chrome (fresh profile, no keychain prompt, never touches the
//! user's tabs). `open mode=attach` instead joins a Chrome the user started with --remote-debugging-port.

use crate::tools::{schema_of, Tool, ToolInvocation, ToolKind, ToolResult};
use async_trait::async_trait;
use futures_util::stream::SplitSink;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::any::Any;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;
use tokio::net::TcpStream;
use tokio::process::{Child, Command};
use tokio::sync::{oneshot, Mutex};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

type Sink = SplitSink<WebSocketStream<MaybeTlsStream<TcpStream>>, Message>;
type Pending = Arc<StdMutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>;

const CALL_TIMEOUT: Duration = Duration::from_secs(30);
const KEEP_EVENTS: usize = 200;

/// Lists what can be clicked and the visible text. Every interactive element gets a `data-zerd-ref` number that
/// `click` and `type` take back as `ref`, so the model never has to guess CSS selectors.
const SNAPSHOT_JS: &str = r#"(() => {
  document.querySelectorAll('[data-zerd-ref]').forEach(e => e.removeAttribute('data-zerd-ref'));
  const sel = 'a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[onclick],[tabindex]:not([tabindex="-1"])';
  let n = 0; const lines = [];
  for (const e of document.querySelectorAll(sel)) {
    const r = e.getBoundingClientRect(), cs = getComputedStyle(e);
    if (r.width < 1 || r.height < 1 || cs.visibility === 'hidden' || cs.display === 'none' || e.disabled) continue;
    n++; e.setAttribute('data-zerd-ref', n);
    const label = (e.getAttribute('aria-label') || e.innerText || e.value || e.placeholder || e.title || '').trim().replace(/\s+/g, ' ').slice(0, 60);
    const role = e.getAttribute('role') || e.tagName.toLowerCase() + (e.tagName === 'INPUT' ? ':' + e.type : '');
    lines.push('[' + n + '] ' + role + ' "' + label + '"' + (e.getAttribute('href') ? ' -> ' + e.getAttribute('href') : ''));
    if (n >= 150) break;
  }
  return { title: document.title, url: location.href, viewport: innerWidth + 'x' + innerHeight,
           text: document.body.innerText.replace(/\n{3,}/g, '\n\n').slice(0, 3000), elements: lines.join('\n') };
})()"#;

struct Conn {
    sink: Mutex<Sink>,
    pending: Pending,
    events: Arc<StdMutex<Vec<String>>>,
    next: AtomicU64,
    session: String,
    target: String,
    child: Option<Child>,
    // kept so the profile folder lives as long as the browser does
    _profile: Option<tempfile::TempDir>,
}

impl Conn {
    async fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, tx);
        let mut msg = json!({"id": id, "method": method, "params": params});
        if !self.session.is_empty() {
            msg["sessionId"] = json!(self.session);
        }
        self.sink.lock().await.send(Message::text(msg.to_string())).await.map_err(|e| format!("send failed: {e}"))?;
        match tokio::time::timeout(CALL_TIMEOUT, rx).await {
            Ok(Ok(r)) => r,
            Ok(Err(_)) => Err("Chrome closed the connection".into()),
            Err(_) => {
                self.pending.lock().unwrap().remove(&id);
                Err(format!("{method} timed out after {}s", CALL_TIMEOUT.as_secs()))
            }
        }
    }

    /// Run JavaScript in the page and hand back its value.
    async fn eval(&self, js: &str) -> Result<Value, String> {
        let r = self.call("Runtime.evaluate", json!({"expression": js, "returnByValue": true, "awaitPromise": true})).await?;
        if let Some(ex) = r.get("exceptionDetails") {
            let why = ex["exception"]["description"].as_str().or(ex["text"].as_str()).unwrap_or("script error");
            return Err(format!("JavaScript error: {why}"));
        }
        Ok(r["result"].get("value").cloned().unwrap_or(Value::Null))
    }

    /// Centre of the element, scrolled into view. `ref` is a snapshot number, `selector` is CSS.
    async fn locate(&self, p: &Value) -> Result<(f64, f64), String> {
        let sel = match (p["ref"].as_u64(), p["selector"].as_str()) {
            (Some(n), _) => format!("[data-zerd-ref=\"{n}\"]"),
            (None, Some(s)) => s.to_string(),
            _ => return Err("Give `ref` (a number from snapshot) or `selector`".into()),
        };
        let js = format!(
            "(() => {{ const el = document.querySelector({}); if (!el) return null; el.scrollIntoView({{block: 'center', inline: 'center'}}); const r = el.getBoundingClientRect(); return {{x: r.left + r.width / 2, y: r.top + r.height / 2}}; }})()",
            json!(sel)
        );
        let v = self.eval(&js).await?;
        match (v["x"].as_f64(), v["y"].as_f64()) {
            (Some(x), Some(y)) => Ok((x, y)),
            _ => Err(format!("Nothing matches {sel}. Run snapshot again: refs change after the page does.")),
        }
    }

    async fn click_at(&self, x: f64, y: f64) -> Result<(), String> {
        self.call("Input.dispatchMouseEvent", json!({"type": "mouseMoved", "x": x, "y": y})).await?;
        for t in ["mousePressed", "mouseReleased"] {
            self.call("Input.dispatchMouseEvent", json!({"type": t, "x": x, "y": y, "button": "left", "clickCount": 1})).await?;
        }
        Ok(())
    }

    async fn press(&self, key: &str) -> Result<(), String> {
        // (key, code, windows virtual key, text typed)
        let (code, vk, text) = match key {
            "Enter" => ("Enter", 13, "\r"),
            "Tab" => ("Tab", 9, ""),
            "Escape" => ("Escape", 27, ""),
            "Backspace" => ("Backspace", 8, ""),
            "ArrowDown" => ("ArrowDown", 40, ""),
            "ArrowUp" => ("ArrowUp", 38, ""),
            "ArrowLeft" => ("ArrowLeft", 37, ""),
            "ArrowRight" => ("ArrowRight", 39, ""),
            "Space" | " " => ("Space", 32, " "),
            other => return Err(format!("Unknown key '{other}'. Use Enter, Tab, Escape, Backspace, Space or an Arrow key.")),
        };
        let key = if key == "Space" { " " } else { key };
        let down = if text.is_empty() { "rawKeyDown" } else { "keyDown" };
        self.call("Input.dispatchKeyEvent", json!({"type": down, "key": key, "code": code, "windowsVirtualKeyCode": vk, "text": text})).await?;
        self.call("Input.dispatchKeyEvent", json!({"type": "keyUp", "key": key, "code": code, "windowsVirtualKeyCode": vk})).await?;
        Ok(())
    }

    /// Wait until the page says it has loaded, then a beat for client-side rendering to settle.
    async fn settle(&self) {
        for _ in 0..60 {
            if self.eval("document.readyState").await.ok() == Some(json!("complete")) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        tokio::time::sleep(Duration::from_millis(400)).await;
    }

    async fn close(mut self) {
        let _ = self.call("Target.closeTarget", json!({"targetId": self.target})).await;
        if let Some(mut c) = self.child.take() {
            let _ = c.kill().await;
        }
    }
}

pub(crate) fn find_chrome() -> Option<String> {
    if let Ok(p) = std::env::var("ZERD_CHROME") {
        return Some(p);
    }
    let fixed = [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    ];
    if let Some(p) = fixed.iter().find(|p| std::path::Path::new(p).exists()) {
        return Some(p.to_string());
    }
    let path = std::env::var_os("PATH")?;
    for name in ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "chrome"] {
        if let Some(p) = std::env::split_paths(&path).map(|d| d.join(name)).find(|p| p.exists()) {
            return Some(p.to_string_lossy().into());
        }
    }
    None
}

async fn attach(ws: &str, child: Option<Child>, profile: Option<tempfile::TempDir>) -> Result<Conn, String> {
    let (stream, _) = tokio_tungstenite::connect_async(ws).await.map_err(|e| format!("could not connect to {ws}: {e}"))?;
    let (sink, mut read) = stream.split();
    let pending: Pending = Arc::default();
    let events: Arc<StdMutex<Vec<String>>> = Arc::default();
    let (p2, e2) = (pending.clone(), events.clone());
    tokio::spawn(async move {
        while let Some(Ok(Message::Text(t))) = read.next().await {
            let Ok(m) = serde_json::from_str::<Value>(&t) else { continue };
            if let Some(id) = m["id"].as_u64() {
                if let Some(tx) = p2.lock().unwrap().remove(&id) {
                    let _ = tx.send(match m.get("error") {
                        Some(e) => Err(e["message"].as_str().unwrap_or("protocol error").to_string()),
                        None => Ok(m["result"].clone()),
                    });
                }
            } else if let Some(line) = event_line(&m) {
                let mut ev = e2.lock().unwrap();
                if ev.len() >= KEEP_EVENTS {
                    ev.remove(0);
                }
                ev.push(line);
            }
        }
        // connection gone: fail every call still waiting
        p2.lock().unwrap().clear();
    });
    let mut conn = Conn { sink: Mutex::new(sink), pending, events, next: AtomicU64::new(1), session: String::new(), target: String::new(), child, _profile: profile };
    // always a fresh tab, so the user's own tabs stay untouched
    let t = conn.call("Target.createTarget", json!({"url": "about:blank"})).await?;
    conn.target = t["targetId"].as_str().ok_or("no target id")?.to_string();
    let a = conn.call("Target.attachToTarget", json!({"targetId": conn.target, "flatten": true})).await?;
    conn.session = a["sessionId"].as_str().ok_or("no session id")?.to_string();
    for m in ["Page.enable", "Runtime.enable", "Network.enable"] {
        conn.call(m, json!({})).await?;
    }
    Ok(conn)
}

/// The one-line form of a protocol event worth showing the model, or None.
fn event_line(m: &Value) -> Option<String> {
    let p = &m["params"];
    match m["method"].as_str()? {
        "Runtime.consoleAPICalled" => {
            let kind = p["type"].as_str()?;
            if !["error", "warning", "log", "info"].contains(&kind) {
                return None;
            }
            let args: Vec<String> = p["args"].as_array()?.iter().map(|a| a["value"].as_str().map(String::from).or_else(|| a["description"].as_str().map(String::from)).unwrap_or_else(|| a["value"].to_string())).collect();
            Some(format!("console.{kind}: {}", args.join(" ")))
        }
        "Runtime.exceptionThrown" => {
            let d = &p["exceptionDetails"];
            Some(format!("uncaught: {}", d["exception"]["description"].as_str().or(d["text"].as_str()).unwrap_or("error")))
        }
        "Network.loadingFailed" if p["canceled"] != json!(true) => Some(format!("request failed: {}", p["errorText"].as_str().unwrap_or(""))),
        "Network.responseReceived" if p["response"]["status"].as_u64().unwrap_or(0) >= 400 => Some(format!("HTTP {} {}", p["response"]["status"], p["response"]["url"].as_str().unwrap_or(""))),
        _ => None,
    }
}

async fn open(mode: &str, port: u64, headed: bool) -> Result<Conn, String> {
    if mode == "attach" {
        let v: Value = reqwest::get(format!("http://127.0.0.1:{port}/json/version")).await.map_err(|e| format!("No Chrome on port {port} ({e}). Start one with: chrome --remote-debugging-port={port} --user-data-dir=<a separate folder> (Chrome refuses debugging on its default profile)."))?.json().await.map_err(|e| e.to_string())?;
        let ws = v["webSocketDebuggerUrl"].as_str().ok_or("Chrome gave no debugger url")?;
        return attach(ws, None, None).await;
    }
    let chrome = find_chrome().ok_or("No Chrome found. Install Chrome, or set ZERD_CHROME to the browser binary.")?;
    let profile = tempfile::Builder::new().prefix("zerd-chrome-").tempdir().map_err(|e| e.to_string())?;
    let mut args: Vec<String> = vec![
        "--remote-debugging-port=0".into(),
        format!("--user-data-dir={}", profile.path().display()),
        "--no-first-run".into(),
        "--no-default-browser-check".into(),
        // without these macOS Chrome waits on a keychain prompt nobody can click and every call hangs
        "--use-mock-keychain".into(),
        "--password-store=basic".into(),
        "--disable-gpu".into(),
        // Chrome's own sandbox needs privileges a headless agent run does not have. When it cannot
        // initialise, the browser process traps and every DevTools call hangs with no answer. The
        // browser we start here only ever loads pages the user asked for, so it does not need one.
        "--no-sandbox".into(),
        "about:blank".into(),
    ];
    if !headed {
        args.insert(0, "--headless=new".into());
    }
    let child = Command::new(&chrome).args(&args).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).kill_on_drop(true).spawn().map_err(|e| format!("could not start {chrome}: {e}"))?;
    // Chrome writes "<port>\n<path>" here once the debugger is listening
    let file = profile.path().join("DevToolsActivePort");
    for _ in 0..80 {
        if let Ok(s) = std::fs::read_to_string(&file) {
            let mut lines = s.lines();
            if let (Some(port), Some(path)) = (lines.next(), lines.next()) {
                return attach(&format!("ws://127.0.0.1:{port}{path}"), Some(child), Some(profile)).await;
            }
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    Err("Chrome started but never opened its debugger".into())
}

#[derive(Default)]
pub struct BrowserTool {
    conn: Mutex<Option<Conn>>,
}

impl BrowserTool {
    async fn run(&self, p: &Value) -> Result<String, String> {
        let action = p["action"].as_str().unwrap_or("");
        let mut slot = self.conn.lock().await;
        match action {
            "close" => {
                return Ok(match slot.take() {
                    Some(c) => {
                        c.close().await;
                        "Browser closed.".into()
                    }
                    None => "No browser was open.".into(),
                });
            }
            "open" => {
                if let Some(c) = slot.take() {
                    c.close().await;
                }
                *slot = Some(open(p["mode"].as_str().unwrap_or("headless"), p["port"].as_u64().unwrap_or(9222), p["headed"].as_bool().unwrap_or(false)).await?);
                if p["url"].as_str().is_none() {
                    return Ok("Browser ready.".into());
                }
            }
            _ => {}
        }
        // everything else needs a browser; start the default one on first use so `goto` just works
        if slot.is_none() {
            *slot = Some(open("headless", 9222, false).await?);
        }
        let c = slot.as_ref().unwrap();
        let go = |url: &str| -> Result<(), String> {
            if url.starts_with("http://") || url.starts_with("https://") || url == "about:blank" {
                Ok(())
            } else {
                Err("url must be http:// or https://".into())
            }
        };
        match action {
            "open" | "goto" => {
                let url = p["url"].as_str().ok_or("goto needs `url`")?;
                go(url)?;
                let r = c.call("Page.navigate", json!({"url": url})).await?;
                if let Some(e) = r["errorText"].as_str() {
                    return Err(format!("could not load {url}: {e}. Is the dev server running?"));
                }
                c.settle().await;
                let t = c.eval("document.title + ' | ' + location.href").await?;
                Ok(format!("Loaded {}", t.as_str().unwrap_or(url)))
            }
            "snapshot" => {
                let v = c.eval(SNAPSHOT_JS).await?;
                Ok(format!(
                    "{} ({}) viewport {}\n\nInteractive elements:\n{}\n\nVisible text:\n{}",
                    v["title"].as_str().unwrap_or(""),
                    v["url"].as_str().unwrap_or(""),
                    v["viewport"].as_str().unwrap_or(""),
                    v["elements"].as_str().unwrap_or("(none)"),
                    v["text"].as_str().unwrap_or("")
                ))
            }
            "click" => {
                let (x, y) = c.locate(p).await?;
                c.click_at(x, y).await?;
                c.settle().await;
                Ok("Clicked.".into())
            }
            "type" => {
                let text = p["text"].as_str().ok_or("type needs `text`")?;
                let (x, y) = c.locate(p).await?;
                c.click_at(x, y).await?;
                if p["clear"].as_bool().unwrap_or(true) {
                    c.eval("(() => { const e = document.activeElement; if (e && e.select) e.select(); })()").await?;
                }
                c.call("Input.insertText", json!({"text": text})).await?;
                if p["submit"].as_bool().unwrap_or(false) {
                    c.press("Enter").await?;
                    c.settle().await;
                }
                Ok("Typed.".into())
            }
            "press" => {
                c.press(p["key"].as_str().ok_or("press needs `key`")?).await?;
                c.settle().await;
                Ok("Pressed.".into())
            }
            "eval" => {
                let v = c.eval(p["script"].as_str().ok_or("eval needs `script`")?).await?;
                Ok(crate::util::text::clip(&serde_json::to_string_pretty(&v).unwrap_or_default(), 8000).to_string())
            }
            "wait" => {
                if let Some(sel) = p["selector"].as_str() {
                    let js = format!("!!document.querySelector({})", json!(sel));
                    for _ in 0..(p["seconds"].as_u64().unwrap_or(10) * 4) {
                        if c.eval(&js).await? == json!(true) {
                            return Ok("Found.".into());
                        }
                        tokio::time::sleep(Duration::from_millis(250)).await;
                    }
                    Err(format!("{sel} never appeared"))
                } else {
                    tokio::time::sleep(Duration::from_secs(p["seconds"].as_u64().unwrap_or(1).min(30))).await;
                    Ok("Waited.".into())
                }
            }
            "resize" => {
                let (w, h) = (p["width"].as_u64().unwrap_or(1280), p["height"].as_u64().unwrap_or(800));
                c.call("Emulation.setDeviceMetricsOverride", json!({"width": w, "height": h, "deviceScaleFactor": 1, "mobile": w < 768})).await?;
                Ok(format!("Viewport {w}x{h}."))
            }
            "screenshot" => {
                let full = p["full_page"].as_bool().unwrap_or(false);
                let r = c.call("Page.captureScreenshot", json!({"format": "png", "captureBeyondViewport": full})).await?;
                let bytes = base64_decode(r["data"].as_str().unwrap_or(""))?;
                let path = p["path"].as_str().map(String::from).unwrap_or_else(|| std::env::temp_dir().join(format!("zerd-shot-{}.png", chrono::Utc::now().timestamp_millis())).to_string_lossy().into());
                std::fs::write(&path, bytes).map_err(|e| format!("could not write {path}: {e}"))?;
                Ok(format!("Saved screenshot to {path}"))
            }
            "console" => {
                let lines: Vec<String> = std::mem::take(&mut *c.events.lock().unwrap());
                Ok(if lines.is_empty() { "Console is clean.".into() } else { lines.join("\n") })
            }
            other => Err(format!("Unknown action '{other}'.")),
        }
    }
}

fn base64_decode(s: &str) -> Result<Vec<u8>, String> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.decode(s).map_err(|e| e.to_string())
}

#[async_trait]
impl Tool for BrowserTool {
    fn name(&self) -> &str {
        "browser"
    }
    fn description(&self) -> String {
        "Drive a real Chrome to check the web app you are building. Starts its own isolated headless Chrome on first use. \
Loop: goto <url> -> snapshot (numbered clickable elements + visible text) -> click/type by ref -> console (errors, failed requests) -> screenshot. \
Use it to verify UI changes, layout at different widths (resize) and console errors instead of guessing. Refs are only valid until the page changes: snapshot again. \
Actions: open (mode headless|attach, headed, port), goto, snapshot, click, type, press, eval, wait, resize, screenshot, console, close. Close it when done."
            .into()
    }
    fn kind(&self) -> ToolKind {
        ToolKind::Network
    }
    fn as_any(&self) -> &dyn Any {
        self
    }
    // The throwaway profile is safe to drive freely; only joining the user's own Chrome asks first.
    fn is_mutating(&self, params: &Value) -> bool {
        params["action"] == "open" && params["mode"] == "attach"
    }
    fn schema(&self) -> Value {
        schema_of(
            json!({
                "action": {"type": "string", "enum": ["open", "goto", "snapshot", "click", "type", "press", "eval", "wait", "resize", "screenshot", "console", "close"]},
                "url": {"type": "string", "description": "goto/open: http(s) address, e.g. http://localhost:3000"},
                "ref": {"type": "integer", "description": "click/type: element number from the last snapshot"},
                "selector": {"type": "string", "description": "click/type/wait: CSS selector, when a ref is not handy"},
                "text": {"type": "string", "description": "type: text to enter"},
                "submit": {"type": "boolean", "description": "type: press Enter afterwards"},
                "clear": {"type": "boolean", "description": "type: replace existing text (default true)"},
                "key": {"type": "string", "description": "press: Enter, Tab, Escape, Backspace, Space or an Arrow key"},
                "script": {"type": "string", "description": "eval: JavaScript expression; its value is returned"},
                "seconds": {"type": "integer", "description": "wait: max seconds for the selector (default 10), or plain sleep"},
                "width": {"type": "integer", "description": "resize: viewport width, e.g. 390 for phone"},
                "height": {"type": "integer", "description": "resize: viewport height"},
                "full_page": {"type": "boolean", "description": "screenshot: capture the whole page, not just the viewport"},
                "path": {"type": "string", "description": "screenshot: where to save the PNG (default: temp folder)"},
                "mode": {"type": "string", "enum": ["headless", "attach"], "description": "open: headless = own throwaway Chrome (default); attach = join the user's Chrome started with --remote-debugging-port"},
                "headed": {"type": "boolean", "description": "open: show the window instead of running headless"},
                "port": {"type": "integer", "description": "open attach: debugging port (default 9222)"},
            }),
            &["action"],
        )
    }
    async fn execute(&self, inv: &ToolInvocation) -> ToolResult {
        match self.run(&inv.params).await {
            Ok(out) => ToolResult::ok(out),
            Err(e) => ToolResult::error(e),
        }
    }
}
