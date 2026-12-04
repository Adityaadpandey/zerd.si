// Layout and console checks for the rebuilt landing page. It drives the system Chrome over the
// DevTools protocol, so it needs no npm dependency.
//
// Run with the site served:  node scripts/check-landing.mjs [baseUrl]

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BASE = process.argv[2] || process.env.BASE || "http://localhost:4311";
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORT = 9333;

const profile = mkdtempSync(join(tmpdir(), "zerd-lp-"));
const chrome = spawn(CHROME, [
  "--headless=new",
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`,
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-gpu",
  // Skip the macOS keychain: without these, Chrome waits on a "Chrome Safe Storage" prompt
  // nobody can click in a headless run, and every CDP call hangs.
  "--use-mock-keychain",
  "--password-store=basic",
  // Chrome's own sandbox needs privileges a headless run does not have. When it cannot initialise,
  // the browser process traps and every DevTools call hangs with no answer.
  "--no-sandbox",
  "about:blank",
], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function wsUrl() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      const j = await r.json();
      if (j.webSocketDebuggerUrl) return j.webSocketDebuggerUrl;
    } catch { /* not up yet */ }
    await sleep(250);
  }
  throw new Error("Chrome did not expose a debugger");
}

// A minimal CDP client over one websocket.
function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    let id = 0;
    const pending = new Map();
    const events = [];
    ws.onopen = () => resolve({
      send(method, params = {}) {
        const msg = { id: ++id, method, params };
        ws.send(JSON.stringify(msg));
        // Chrome can accept the websocket and then never answer. Without a deadline the whole check
        // hangs with no output, so every call gives up and says what went wrong.
        return new Promise((res, rej) => {
          pending.set(msg.id, { res, rej });
          setTimeout(() => {
            if (!pending.has(msg.id)) return;
            pending.delete(msg.id);
            rej(new Error(`Chrome did not answer ${method} within 15s. This Chrome build may be blocking the DevTools protocol.`));
          }, 15000);
        });
      },
      events,
      close: () => ws.close(),
    });
    ws.onerror = reject;
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && pending.has(m.id)) {
        const { res, rej } = pending.get(m.id);
        pending.delete(m.id);
        m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
      } else if (m.method) {
        events.push(m);
      }
    };
  });
}

// Open a fresh page target and talk to it over its own debugger URL. A flattened browser-level
// session (Target.attachToTarget with flatten:true) never gets its replies routed back on this
// Chrome build, so every page call after the attach hangs. The per-target socket does not.
async function newPage() {
  // Chrome needs a moment before it answers on the debugging port.
  await wsUrl();
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: "PUT" })).json();
  const cdp = await connect(list.webSocketDebuggerUrl);
  for (const m of ["Page.enable", "Runtime.enable", "Log.enable", "Network.enable"]) await cdp.send(m);
  return cdp;
}
const cdp = await newPage();

// Headless Chrome starts at a small viewport. The first-screen check is about a desktop visitor, so
// measure at 1440x900 like the rest of the checks.
await cdp.send("Emulation.setDeviceMetricsOverride", {
  width: 1440, height: 900, deviceScaleFactor: 1, mobile: false,
});

const evaluate = async (expr, c = cdp) => {
  const r = await c.send("Runtime.evaluate", {
    expression: expr,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + " :: " + (r.exceptionDetails.exception?.description || ""));
  return r.result.value;
};

const consoleIssues = [];
const scrubRequests = [];

const goto = async (url, c = cdp) => {
  await c.send("Page.navigate", { url });
  await sleep(2500);
};

await goto(`${BASE}/`);

// 1. the promise and the receipt must be in the first screen, with no scrolling.
console.log("FIRST_VIEWPORT", JSON.stringify(await evaluate(`(() => {
  const out = {};
  for (const s of ["h1", ".hexword-text", ".hero-beat .tag", ".hero-install .cmd", ".hero-install .hero-links"]) {
    const el = document.querySelector(s);
    if (!el) { out[s] = "MISSING"; continue; }
    const r = el.getBoundingClientRect();
    out[s] = { top: Math.round(r.top), visibleInFirstScreen: r.top < window.innerHeight && r.bottom > 0 };
  }
  out.scrollY = window.scrollY;
  out.viewport = window.innerWidth + "x" + window.innerHeight;
  return out;
})()`), null, 1));

// 1b. the scroll story: one statement per screen, in order, and the wheel is not hijacked.
// The film used to swallow the wheel and jump statement to statement, which read as broken.
console.log("SCROLL_STORY", JSON.stringify(await evaluate(`(async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const film = document.querySelector(".film");
  if (!film) return { error: "no .film" };
  const span = film.offsetHeight - window.innerHeight;
  const topY = film.getBoundingClientRect().top + window.scrollY;
  const seen = [];
  for (let i = 0; i < 10; i++) {
    window.scrollTo(0, Math.round(topY + ((i + 0.5) / 10) * span));
    await sleep(260);
    const beats = [...document.querySelectorAll(".beat")].filter(b => getComputedStyle(b).visibility !== "hidden");
    seen.push({ i, count: beats.length, first: (beats[0]?.innerText || "").split("\\n").filter(Boolean)[0]?.slice(0, 48) || "" });
  }
  window.scrollTo(0, 0);
  await sleep(400);
  // a wheel event must not be cancelled by the page: the browser keeps scrolling itself.
  // A synthetic WheelEvent has no default action in Chrome, so the scroll itself is checked
  // with scrollBy, which is what a real wheel notch ends up doing.
  const ev = new WheelEvent("wheel", { deltaY: 100, cancelable: true, bubbles: true });
  window.dispatchEvent(ev);
  const hijacked = ev.defaultPrevented;
  await sleep(200);
  const before = window.scrollY;
  window.scrollBy(0, 300);
  await sleep(300);
  const moved = window.scrollY > before;
  // and the page must stay exactly where the visitor left it, not snap onto a statement
  window.scrollTo(0, 5123);
  await sleep(700);
  const rest = Math.round(window.scrollY);
  await sleep(600);
  const drift = Math.round(window.scrollY) - rest;
  window.scrollTo(0, 0);
  return {
    statements: seen,
    onePerScreen: seen.every(s => s.count === 1),
    wheelHijacked: hijacked,
    wheelScrollsPage: moved,
    scrollBehavior: getComputedStyle(document.documentElement).scrollBehavior,
    staysWhereYouStop: drift === 0,
    drift,
  };
})()`), null, 1));

// 2. no horizontal overflow at any width
for (const w of [390, 768, 1024, 1440]) {
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: w, height: 900, deviceScaleFactor: 1, mobile: w < 768,
  });
  await sleep(400);
  console.log(`OVERFLOW_${w}`, JSON.stringify(await evaluate(`(() => {
    const iw = window.innerWidth;
    const bad = [...document.querySelectorAll("body *")]
      .filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > iw + 1; })
      .slice(0, 5).map(e => e.tagName + "." + String(e.className).slice(0, 60));
    return { scrollWidth: document.documentElement.scrollWidth, innerWidth: iw, overflow: document.documentElement.scrollWidth > iw, offenders: bad };
  })()`)));
}
await cdp.send("Emulation.clearDeviceMetricsOverride");

// 3. the film is the page's own design: one canvas for the scroll film, one for the wordmark.
// The old hero-first build had no canvas at all; the scroll story has exactly these two.
await goto(`${BASE}/`);
await evaluate("window.scrollTo(0, document.body.scrollHeight)");
await sleep(1500);
console.log("CANVAS_COUNT", await evaluate("document.querySelectorAll('canvas').length"));

// 4. the demo recording mounts its player
console.log("DEMO_STAGE", JSON.stringify(await evaluate(`(() => {
  const s = document.querySelector(".demo .stage");
  if (!s) return "MISSING";
  return { hasPlayer: !!s.querySelector(".ap-player"), failed: !!s.querySelector(".stage-fail") };
})()`)));

// 5. console errors and failed requests
for (const e of cdp.events) {
  if (e.method === "Runtime.exceptionThrown") consoleIssues.push("pageerror: " + JSON.stringify(e.params.exceptionDetails?.text || ""));
  if (e.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(e.params.type)) {
    consoleIssues.push(`${e.params.type}: ${e.params.args.map(a => a.value ?? a.description ?? "").join(" ").slice(0, 200)}`);
  }
  if (e.method === "Log.entryAdded" && ["error", "warning"].includes(e.params.entry.level)) {
    consoleIssues.push(`${e.params.entry.level}: ${String(e.params.entry.text).slice(0, 200)}`);
  }
  if (e.method === "Network.requestWillBeSent" && e.params.request.url.includes("/scrub/")) scrubRequests.push(e.params.request.url);
  if (e.method === "Network.loadingFailed") consoleIssues.push("request failed: " + e.params.errorText);
}
console.log("SCRUB_REQUESTS", scrubRequests.length);
console.log("CONSOLE_ISSUES", consoleIssues.length);
for (const i of consoleIssues.slice(0, 12)) console.log("   ", i);

// 6. reduced motion: everything in normal document flow, nothing hidden
const rmCdp = await newPage();
await rmCdp.send("Emulation.setDeviceMetricsOverride", {
  width: 1440, height: 900, deviceScaleFactor: 1, mobile: false,
});
await rmCdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
await goto(`${BASE}/`, rmCdp);
console.log("REDUCED_MOTION", JSON.stringify(await evaluate(`(() => {
  const order = [".film", ".after", ".foot-lp"];
  const res = {};
  for (const s of order) {
    const el = document.querySelector(s);
    if (!el) { res[s] = "MISSING"; continue; }
    const r = el.getBoundingClientRect();
    res[s] = { top: Math.round(r.top + window.scrollY), height: Math.round(r.height) };
  }
  res.bodyHeight = document.body.scrollHeight;
  res.hiddenElements = [...document.querySelectorAll("main *")].filter(e => getComputedStyle(e).visibility === "hidden" && e.getBoundingClientRect().height > 0).length;
  res.canvas = document.querySelectorAll("canvas").length;
  res.beatsVisible = [...document.querySelectorAll(".beat")].filter(e => getComputedStyle(e).visibility !== "hidden").length;
  return res;
})()`, rmCdp), null, 1));

// 7. screenshots for the record
const shot = async (path) => {
  const r = await cdp.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(path, Buffer.from(r.data, "base64"));
};
await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await goto(`${BASE}/`);
await shot("/tmp/shot-hero.png");
await evaluate("document.querySelector('.receipt-sec').scrollIntoView()");
await sleep(500);
await shot("/tmp/shot-receipt.png");await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
await goto(`${BASE}/`);
await shot("/tmp/shot-mobile.png");
console.log("SCREENSHOTS", ["/tmp/shot-hero.png", "/tmp/shot-receipt.png", "/tmp/shot-mobile.png"].join(" "));

cdp.close();
chrome.kill();
await new Promise((r) => chrome.once("exit", r));
rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
