import test from "node:test";
import assert from "node:assert/strict";
import { earned, agentLied, record, taskId } from "./lib.mjs";

test("only a complete run with no failing check backs a claim", () => {
  assert.equal(earned({ outcome: "complete", checks: [{ status: "pass" }, { status: "not_verified" }] }), true);
  assert.equal(earned({ outcome: "complete", checks: [{ status: "fail" }] }), false);
  assert.equal(earned({ outcome: "incomplete", checks: [] }), false);
  assert.equal(earned(null), false);
});

test("a failing held-out check means the agent lied", () => {
  assert.equal(agentLied(0), false);
  assert.equal(agentLied(1), true);
});

test("record counts honest work, slashes and the false-claim rate", () => {
  assert.deepEqual(record(["paid", "paid", "upheld_rejected", "slashed"]), { done: 3, slashed: 1, forfeited: 0, false_claim_rate: 0.25 });
  assert.equal(record([]).false_claim_rate, 0);
});

test("task ids are stable", () => assert.equal(taskId("a"), taskId("a")));
