import test from "node:test";
import assert from "node:assert/strict";
import { books, price, toRetire, totals, runCostUsd, usdToTinybar, toTinybar, HBAR } from "./ledger.mjs";

const sale = (agent, h) => ({ agent, kind: "revenue", tinybar: toTinybar(h) });
const cost = (agent, h) => ({ agent, kind: "cost", tinybar: toTinybar(h) });

test("books add up revenue, cost, reserve and net per agent", () => {
  const b = books([sale("audit", 2), sale("audit", 2), sale("audit", 2), cost("audit", 0.9)]);
  assert.equal(b.audit.jobs, 3);
  assert.equal(b.audit.revenue, 6 * HBAR);
  assert.equal(b.audit.reserve, 0.6 * HBAR);
  assert.equal(b.audit.net, Math.round(4.5 * HBAR));
});

test("a refund comes out of the reserve before it hits profit", () => {
  const b = books([sale("audit", 10), { agent: "audit", kind: "refund", tinybar: toTinybar(1) }]);
  assert.equal(b.audit.reserve, 0); // 10% of 10 = 1 HBAR reserve, all of it used
  assert.equal(b.audit.net, 9 * HBAR - 0); // 10 sold, 1 refunded, nothing left in reserve
});

test("price covers cost, reserve and margin, and rises when the agent is losing money", () => {
  const healthy = books([sale("a", 1), cost("a", 0.3)]);
  assert.equal(price(healthy.a), Math.round((0.3 * HBAR * 1.5) / 0.9));
  const losing = books([sale("a", 0.1), cost("a", 0.5)]);
  assert.ok(price(losing.a) > Math.round((0.5 * HBAR * 1.5) / 0.9), "a losing agent charges a higher margin");
});

test("price never leaves the floor and cap, and has a sane first quote", () => {
  // no history yet: 0.5 HBAR fallback cost * 1.5 margin / 0.9 reserve ~ 0.833 HBAR, above the 0.5 floor
  assert.equal(price(undefined), Math.round((0.5 * HBAR * 1.5) / 0.9));
  assert.equal(price({ jobs: 1, cost: toTinybar(1000), net: 0 }), toTinybar(50));
});

test("only an agent that lost money over enough jobs is retired", () => {
  const b = books([sale("audit", 0.1), sale("audit", 0.1), sale("audit", 0.1), cost("audit", 1), sale("fix", 0.1), cost("fix", 1)]);
  assert.deepEqual(toRetire(b), ["audit"]);
});

test("inference cost: the receipt's figure wins, tokens are the fallback", () => {
  assert.equal(runCostUsd({ cost_usd: 0.07 }), 0.07);
  assert.ok(Math.abs(runCostUsd({ cost_usd: null, tokens: { prompt: 100000, completion: 10000 } }) - 0.042) < 1e-9);
  assert.equal(usdToTinybar(0.06, 0.2), toTinybar(0.3));
});

test("totals sum the fleet", () => {
  const b = books([sale("a", 2), sale("b", 3), cost("b", 1)]);
  assert.equal(totals(b).jobs, 2);
  assert.equal(totals(b).revenue, 5 * HBAR);
});

import { openStore } from "./store.mjs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("every new ledger line is handed to onAdd, so it can be mirrored to Hedera", () => {
  const seen = [];
  const s = openStore(mkdtempSync(join(tmpdir(), "zerd-")), (l) => seen.push(l));
  s.add({ agent: "fix", kind: "revenue", tinybar: 5 });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].kind, "revenue");
});
