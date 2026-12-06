import test from "node:test";
import assert from "node:assert/strict";
import { attack, attackMarkdown } from "./attack.mjs";

const issue = { title: "cleanup can delete a newer OTP", body: "GET then DEL" };
const fuel = { API_KEY: "k", BASE_URL: "http://x/v1" };
const reply = (content) => async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }] }) });

test("a reviewer that finds a real problem says the fix does not hold, with where and why", async () => {
  const f = reply('Sure:\n```json\n{"questions":["what if redis is down?"],"attacks":[{"claim":"caller ignores the new argument","where":"auth.service.ts:154","evidence":"cleanup(phone)","severity":"high"}],"could_not_check":["real Redis"],"verdict":"does_not_hold","conclusion":"One caller still races."}\n```');
  const a = await attack({ issue, diff: "diff", fuel, model: "m", fetchImpl: f });
  assert.equal(a.verdict, "does_not_hold");
  assert.match(attackMarkdown(a), /does not hold[\s\S]*auth\.service\.ts:154[\s\S]*real Redis/);
});

test("a reviewer that finds nothing is allowed to say the fix holds", async () => {
  const a = await attack({ issue, diff: "d", fuel, model: "m", fetchImpl: reply('{"questions":[],"attacks":[],"could_not_check":[],"verdict":"holds","conclusion":"No path found."}') });
  assert.match(attackMarkdown(a), /the fix holds/);
});

test("when the reviewer cannot run or answers badly, the report says so instead of passing", async () => {
  assert.equal((await attack({ issue, diff: "d", fuel: {}, model: "m" })).ran, false);
  const bad = await attack({ issue, diff: "d", fuel, model: "m", fetchImpl: reply("no json here") });
  assert.equal(bad.ran, false);
  assert.match(attackMarkdown(bad), /did not run/);
});
