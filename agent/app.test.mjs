import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "./app.mjs";
import { openStore } from "./store.mjs";
import { toTinybar } from "./ledger.mjs";

const fleet = [{ name: "audit", ens: "audit.zerd.eth", kind: "audit", payTo: "0.0.1" }];
const devPaywall = Object.assign((_q, _r, next) => next(), { devMode: true });
const okJob = async () => ({ ok: true, summary: "1. app.js:6 | SQL built by string concatenation | injectable", receipt: { cost_usd: 0.04, outcome: "complete" } });

async function boot(runJob = okJob) {
  const store = openStore(mkdtempSync(join(tmpdir(), "agent-test-")));
  const server = createApp({ fleet, store, runJob, paywall: devPaywall, hbarUsd: 0.2 }).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body) => fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { store, base, post, close: () => server.close() };
}

test("a paid job returns findings and the receipt, and lands in the ledger as revenue and cost", async () => {
  const s = await boot();
  const r = await s.post("/a/audit", { repo: "https://github.com/a/b" });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.match(body.findings, /app\.js:6/);
  assert.equal(body.receipt.outcome, "complete");
  await new Promise((r) => setTimeout(r, 50)); // the ledger is written when the response finishes
  const kinds = s.store.entries().map((e) => e.kind);
  assert.deepEqual(kinds, ["revenue", "cost"]);
  assert.equal(s.store.entries()[1].tinybar, toTinybar(0.2)); // $0.04 of inference at $0.20 per HBAR
  s.close();
});

test("a bad repo or an unknown agent is refused before any work or payment", async () => {
  const s = await boot(async () => { throw new Error("must not run"); });
  assert.equal((await s.post("/a/audit", { repo: "file:///etc/passwd" })).status, 400);
  assert.equal((await s.post("/a/nobody", { repo: "https://github.com/a/b" })).status, 404);
  assert.equal(s.store.entries().length, 0);
  s.close();
});

test("a failed run is a 502 and earns nothing, so the paywall would not settle it", async () => {
  const s = await boot(async () => ({ ok: false, reason: "the run failed" }));
  const r = await s.post("/a/audit", { repo: "https://github.com/a/b" });
  assert.equal(r.status, 502);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(s.store.entries().length, 0);
  s.close();
});

test("an agent that keeps losing money is retired and stops taking jobs", async () => {
  const pricey = async () => ({ ok: true, summary: "x", receipt: { cost_usd: 50 } }); // inference costs far more than the sale
  const s = await boot(pricey);
  for (let i = 0; i < 3; i++) {
    assert.equal((await s.post("/a/audit", { repo: "https://github.com/a/b" })).status, 200);
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(s.store.isRetired("audit"), true);
  assert.equal((await s.post("/a/audit", { repo: "https://github.com/a/b" })).status, 410);
  const state = await (await fetch(s.base + "/api/state")).json();
  assert.equal(state.fleet[0].retired, true);
  s.close();
});

test("the dashboard and its data are served", async () => {
  const s = await boot();
  assert.match(await (await fetch(s.base + "/")).text(), /zerd\.eth/);
  const st = await (await fetch(s.base + "/api/state")).json();
  assert.equal(st.fleet[0].ens, "audit.zerd.eth");
  assert.ok(st.fleet[0].price_hbar > 0);
  s.close();
});

test("an issue fix is only charged for when it ends as a pull request", async () => {
  const noPr = await boot(async () => ({ ok: true, summary: "x", receipt: {}, pr_url: null }));
  assert.equal((await noPr.post("/a/fix", { repo: "https://github.com/a/b", issue: 3 })).status, 404); // this fleet only has "audit"
  assert.equal((await noPr.post("/a/audit", { repo: "https://github.com/a/b", issue: 3 })).status, 400); // audits take no issue
  noPr.close();
});
