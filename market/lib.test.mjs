import test from "node:test";
import assert from "node:assert/strict";
import { Wallet, ZeroHash, verifyMessage, keccak256, AbiCoder, getBytes } from "ethers";
import { earned, signVerdict, taskId } from "./lib.mjs";

test("only a complete run with no failing check earns payment", () => {
  assert.equal(earned({ outcome: "complete", checks: [{ status: "pass" }, { status: "not_verified" }] }), true);
  assert.equal(earned({ outcome: "complete", checks: [{ status: "fail" }] }), false);
  assert.equal(earned({ outcome: "incomplete", checks: [] }), false);
  assert.equal(earned(null), false);
});

test("the signature recovers to the verifier over the same digest the contract builds", async () => {
  const key = Wallet.createRandom().privateKey;
  const escrow = "0x00000000000000000000000000000000000000aa";
  const id = taskId("gh:tunyt#42");
  const sig = await signVerdict({ key, escrow, chainId: 296n, id, hash: ZeroHash, verdict: true });
  const inner = keccak256(AbiCoder.defaultAbiCoder().encode(["address", "uint256", "bytes32", "bytes32", "bool"], [escrow, 296n, id, ZeroHash, true]));
  assert.equal(verifyMessage(getBytes(inner), sig), new Wallet(key).address);
});
