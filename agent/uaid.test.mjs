import test from "node:test";
import assert from "node:assert/strict";
import { uaidFor, base58 } from "./uaid.mjs";

test("base58 matches known values", () => {
  assert.equal(base58(Buffer.from("hello world")), "StV1DL6CwTryKyV");
  assert.equal(base58(Buffer.from([0, 0, 1])), "112");
});

const fix = { name: "fix", network: "hedera:testnet", account: "0.0.11724983", skills: [13, 4] };

test("the id is stable, ordered as the spec says, and changes with any hashed field", () => {
  const id = uaidFor(fix);
  assert.match(id, /^uaid:aid:[1-9A-HJ-NP-Za-km-z]+;uid=0;registry=hedera;proto=rest;nativeId=hedera:testnet:0\.0\.11724983$/);
  assert.equal(id, uaidFor({ ...fix, skills: [4, 13] }), "skill order does not matter");
  assert.notEqual(id, uaidFor({ ...fix, account: "0.0.1" }));
  assert.notEqual(id, uaidFor({ ...fix, version: "1.0.1" }));
});

test("missing fields are refused", () => assert.throws(() => uaidFor({ name: "fix" })));
