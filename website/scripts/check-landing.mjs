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
      send(method, params = {}, sessionId) {
        const msg = { id: ++id, method, params };
        if (sessionId) msg.sessionId = sessionId;
        ws.send(JSON.stringify(msg));
        return new Promise((res, rej) => pending.set(msg.id, { res, rej }));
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

const cdp = await connect(await wsUrl());
const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
let sessionId;
await cdp.send("Target.attachToTarget", { targetId, flatten: true }).then((r) => { sessionId = r.sessionId; });

const evaluate = async (expr, sid = sessionId) => {
  const r = await cdp.send("Runtime.evaluate", {
    expression: expr,
    returnByValue: true,
    awaitPromise: true,
  }, sid);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + " :: " + (r.exceptionDetails.exception?.description || ""));
  return r.result.value;
};

for (const m of ["Page.enable", "Runtime.enable", "Log.enable", "Network.enable"]) await cdp.send(m, {}, sessionId);

const consoleIssues = [];
const scrubRequests = [];

const goto = async (url, sid = sessionId) => {
  await cdp.send("Page.navigate", { url }, sid);
  await sleep(2500);
};

await goto(`${BASE}/`);

// 1. the promise and the receipt must be in the first screen, with no scrolling.
console.log("FIRST_VIEWPORT", JSON.stringify(await evaluate(`(() => {
  const out = {};
  for (const s of ["h1", ".hero-claims", ".hero-copy .cmd", ".hero .receipt", ".hero .lede"]) {
    const el = document.querySelector(s);
    if (!el) { out[s] = "MISSING"; continue; }
    const r = el.getBoundingClientRect();
    out[s] = { top: Math.round(r.top), visibleInFirstScreen: r.top < window.innerHeight && r.bottom > 0 };
  }
  out.scrollY = window.scrollY;
  out.viewport = window.innerWidth + "x" + window.innerHeight;
  return out;
})()`), null, 1));

// 2. no horizontal overflow at any width
for (const w of [390, 768, 1024, 1440]) {
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: w, height: 900, deviceScaleFactor: 1, mobile: w < 768,
  }, sessionId);
  await sleep(400);
  console.log(`OVERFLOW_${w}`, JSON.stringify(await evaluate(`(() => {
    const iw = window.innerWidth;
    const bad = [...document.querySelectorAll("body *")]
      .filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > iw + 1; })
      .slice(0, 5).map(e => e.tagName + "." + String(e.className).slice(0, 60));
    return { scrollWidth: document.documentElement.scrollWidth, innerWidth: iw, overflow: document.documentElement.scrollWidth > iw, offenders: bad };
  })()`)));
}
await cdp.send("Emulation.clearDeviceMetricsOverride", {}, sessionId);

// 3. the film is gone: no canvas, no /scrub/ request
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
const rm = await cdp.send("Target.createTarget", { url: "about:blank" });
const rmAttach = await cdp.send("Target.attachToTarget", { targetId: rm.targetId, flatten: true });
const rmSession = rmAttach.sessionId;
await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, rmSession);
await cdp.send("Page.enable", {}, rmSession);
await cdp.send("Runtime.enable", {}, rmSession);
await goto(`${BASE}/`, rmSession);
console.log("REDUCED_MOTION", JSON.stringify(await evaluate(`(() => {
  const order = [".hero", ".receipt-sec", ".recording-sec", ".teaser-sec", ".install-sec", ".faq-sec"];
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
  return res;
})()`, rmSession), null, 1));

// 7. screenshots for the record
const shot = async (path) => {
  const r = await cdp.send("Page.captureScreenshot", { format: "png" }, sessionId);
  writeFileSync(path, Buffer.from(r.data, "base64"));
};
await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
await goto(`${BASE}/`);
await shot("/tmp/shot-hero.png");
await evaluate("document.querySelector('.receipt-sec').scrollIntoView()");
await sleep(500);
await shot("/tmp/shot-receipt.png");
await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sessionId);
await goto(`${BASE}/`);
await shot("/tmp/shot-mobile.png");
console.log("SCREENSHOTS", ["/tmp/shot-hero.png", "/tmp/shot-receipt.png", "/tmp/shot-mobile.png"].join(" "));

cdp.close();
chrome.kill();
await new Promise((r) => chrome.once("exit", r));
rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
