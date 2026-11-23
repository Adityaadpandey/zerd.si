//! The browser tool against a real headless Chrome and a tiny local page. Skipped when no Chrome is installed.
use crate::tools::builtin::browser::{find_chrome, BrowserTool};
use crate::tools::Tool;
use serde_json::{json, Value};
use std::io::{Read, Write};

const PAGE: &str = "<title>t</title><input id=q placeholder=name><button onclick=\"document.title='clicked '+q.value;console.error('boom')\">Go</button>";

fn serve() -> u16 {
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for s in l.incoming().flatten() {
            let mut s = s;
            let mut buf = [0u8; 1024];
            let _ = s.read(&mut buf);
            let _ = write!(s, "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{PAGE}", PAGE.len());
        }
    });
    port
}

async fn run(t: &BrowserTool, p: Value) -> String {
    let inv = crate::tools::ToolInvocation { params: p, cwd: std::env::temp_dir(), epoch: 0, call_id: "t".into(), progress: None };
    let r = t.execute(&inv).await;
    assert!(r.success, "{:?}", r.error);
    r.output
}

#[tokio::test]
async fn click_type_and_console() {
    if find_chrome().is_none() {
        return;
    }
    let (t, port) = (BrowserTool::default(), serve());
    run(&t, json!({"action": "goto", "url": format!("http://127.0.0.1:{port}/")})).await;
    let snap = run(&t, json!({"action": "snapshot"})).await;
    assert!(snap.contains("[2] button \"Go\""), "{snap}");
    run(&t, json!({"action": "type", "ref": 1, "text": "mew"})).await;
    run(&t, json!({"action": "click", "ref": 2})).await;
    assert!(run(&t, json!({"action": "eval", "script": "document.title"})).await.contains("clicked mew"));
    assert!(run(&t, json!({"action": "console"})).await.contains("console.error: boom"));
    run(&t, json!({"action": "close"})).await;
}
