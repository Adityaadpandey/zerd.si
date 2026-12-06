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
  // paying returns a job at once; this follows it until it ends
  const hire = async (body = { repo: "https://github.com/a/b" }) => {
    const r = await post("/a/audit", body);
    assert.equal(r.status, 202);
    const { status_url } = await r.json();
    for (let i = 0; i < 100; i++) {
      const s = await (await fetch(base + status_url)).json();
      if (s.status !== "running") return s;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("job never ended");
  };
  return { store, base, post, hire, close: () => server.close() };
}

test("a paid job is accepted at once, then returns findings and the receipt, and lands in the ledger as revenue and cost", async () => {
  const s = await boot();
  const j = await s.hire();
  assert.equal(j.status, "done");
  assert.match(j.findings, /app\.js:6/);
  assert.equal(j.receipt.outcome, "complete");
  assert.deepEqual(s.store.entries().map((e) => e.kind), ["revenue", "cost"]);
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

test("a failed run is refunded in full: the books show the revenue and the refund", async () => {
  const s = await boot(async () => ({ ok: false, reason: "the run failed" }));
  const j = await s.hire();
  assert.equal(j.status, "failed");
  assert.equal(j.error, "the run failed");
  assert.deepEqual(s.store.entries().map((e) => e.kind), ["revenue", "refund"]);
  s.close();
});

test("an agent that keeps losing money is retired and stops taking jobs", async () => {
  const pricey = async () => ({ ok: true, summary: "x", receipt: { cost_usd: 50 } }); // inference costs far more than the sale
  const s = await boot(pricey);
  for (let i = 0; i < 3; i++) assert.equal((await s.hire()).status, "done");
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

test("only the fix agent takes an issue number, and a scope cannot climb out of the repo", async () => {
  const s = await boot();
  assert.equal((await s.post("/a/audit", { repo: "https://github.com/a/b", issue: 3 })).status, 400);
  assert.equal((await s.post("/a/audit", { repo: "https://github.com/a/b", scope: "../etc" })).status, 400);
  s.close();
});

test("each stage of a job is announced to the team channel, and a failure says it was refunded", async () => {
  const said = [];
  const store = openStore(mkdtempSync(join(tmpdir(), "agent-test-")));
  const server = createApp({ fleet, store, runJob: async () => ({ ok: false, reason: "no fix" }), paywall: devPaywall, hbarUsd: 0.2, notify: async (t) => said.push(t) }).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const { status_url } = await (await fetch(base + "/a/audit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ repo: "https://github.com/a/b" }) })).json();
  for (let i = 0; i < 100 && (await (await fetch(base + status_url)).json()).status === "running"; i++) await new Promise((r) => setTimeout(r, 20));
  assert.match(said[0], /was hired/);
  assert.match(said[1], /could not finish[\s\S]*Refunded/);
  server.close();
});

test("the agent directory lists each live agent with a spec-shaped id, and drops a retired one", async () => {
  const store = openStore(mkdtempSync(join(tmpdir(), "agent-test-")));
  const two = [...fleet, { name: "fix", ens: "fix.zerdsi.eth", kind: "fix", payTo: "0.0.2" }];
  const server = createApp({ fleet: two, store, runJob: okJob, paywall: devPaywall, hbarUsd: 0.2 }).listen(0);
  const get = async () => (await fetch(`http://127.0.0.1:${server.address().port}/.well-known/agent.json`)).json();
  const d = await get();
  assert.deepEqual(d.agents.map((a) => a.name), ["audit", "fix"]);
  assert.match(d.agents[1].uaid, /^uaid:aid:\w+;uid=0;registry=hedera;proto=rest;nativeId=hedera:testnet:0\.0\.2$/);
  store.retire("audit", "test");
  assert.deepEqual((await get()).agents.map((a) => a.name), ["fix"]);
  server.close();
});

test("with an approved list, any other repo is refused before payment and with a way to try it locally", async () => {
  const store = openStore(mkdtempSync(join(tmpdir(), "agent-test-")));
  const server = createApp({ allowRepos: ["a/b"], fleet, store, runJob: okJob, paywall: devPaywall, hbarUsd: 0.2 }).listen(0);
  const hire = (repo) => fetch(`http://127.0.0.1:${server.address().port}/a/audit`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ repo }) });
  assert.equal((await hire("https://github.com/evil/repo")).status, 403);
  assert.match((await (await hire("https://github.com/evil/repo")).json()).error, /install\.sh/);
  assert.equal((await hire("https://github.com/A/B.git")).status, 202);
  server.close();
});
