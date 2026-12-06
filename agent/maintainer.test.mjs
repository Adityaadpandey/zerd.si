import test from "node:test";
import assert from "node:assert/strict";
import { tick } from "./maintainer.mjs";

test("each labelled issue is hired out once, and the result is posted back", async () => {
  const said = [], seen = new Set(); let hired = 0;
  const deps = { slug: "me/demo", label: "zerd-fix", seen, save() {}, list: async () => [{ number: 7 }], say: async (n, b) => said.push(b),
    hire: async () => (hired++, { ok: true, pr_url: "https://github.com/me/demo/pull/8", paid_hbar: 0.83, tx: "0.0.1@2.3" }) };
  await tick(deps); await tick(deps);
  assert.equal(hired, 1);
  assert.match(said.at(-1), /pull\/8/);
  assert.match(said.at(-1), /hashscan\.io\/testnet\/transaction\/0\.0\.1%402\.3/);
});

test("a failed hire says so and is not retried", async () => {
  const said = [];
  await tick({ slug: "me/demo", label: "x", seen: new Set(), save() {}, list: async () => [{ number: 1 }], say: async (n, b) => said.push(b), hire: async () => ({ ok: false, error: "no change", paid_hbar: 10, refund_tx: "0.0.1@9.9" }) });
  assert.match(said.at(-1), /could not fix this: no change/);
  assert.match(said.at(-1), /10 HBAR I paid was refunded: https:\/\/hashscan\.io\/testnet\/transaction\/0\.0\.1%409\.9/);
});
