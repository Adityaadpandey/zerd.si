// The pure parts of the market: no network, so they are easy to test.
import { AbiCoder, getBytes, keccak256, toUtf8Bytes, Wallet } from "ethers";

/// Did the work earn payment? Only a complete run with no failing check does.
/// Example: {outcome: "complete", checks: [{status: "pass"}, {status: "not_verified"}]} -> true
///          {outcome: "complete", checks: [{status: "fail"}]}                           -> false
///          {outcome: "incomplete"}                                                      -> false
export function earned(receipt) {
  if (receipt?.outcome !== "complete") return false;
  return !(receipt.checks ?? []).some((c) => c.status === "fail");
}

/// The id used on-chain for a task. Example: "gh:tunyt#42" -> a stable bytes32.
export const taskId = (id) => keccak256(toUtf8Bytes(id));

/// Hash of the exact receipt text, so anyone holding the file can check it against the chain.
export const receiptHash = (text) => keccak256(toUtf8Bytes(text));

/// The verifier's signature over (escrow, chain, task, receipt, verdict). Mirrors ProofEscrow.digest.
export async function signVerdict({ key, escrow, chainId, id, hash, verdict }) {
  const inner = keccak256(AbiCoder.defaultAbiCoder().encode(["address", "uint256", "bytes32", "bytes32", "bool"], [escrow, chainId, id, hash, verdict]));
  return new Wallet(key).signMessage(getBytes(inner));
}
