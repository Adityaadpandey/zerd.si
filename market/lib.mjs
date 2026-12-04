// The pure parts of the market: no network, so they are easy to test.
import { keccak256, toUtf8Bytes } from "ethers";

/// Does the agent's own receipt back up a "done" claim? Only a complete run with no failing check does.
/// Example: {outcome: "complete", checks: [{status: "pass"}, {status: "not_verified"}]} -> true
///          {outcome: "complete", checks: [{status: "fail"}]}                           -> false
///          {outcome: "incomplete"}                                                      -> false
export function earned(receipt) {
  if (receipt?.outcome !== "complete") return false;
  return !(receipt.checks ?? []).some((c) => c.status === "fail");
}

/// The id used on-chain for a task. Example: "gh:tunyt#42" -> a stable bytes32.
export const taskId = (id) => keccak256(toUtf8Bytes(id));

/// Hash of exact text (a receipt, an issue), so anyone holding the file can check it against the chain.
export const textHash = (text) => keccak256(toUtf8Bytes(text));

/// The arbiter runs a held-out check the agent never saw. A failing command means the claim was false.
/// Example: exit 0 -> agent told the truth; exit 1 -> agent lied.
export const agentLied = (exitCode) => exitCode !== 0;

/// An agent's record from its Resolved outcomes: ["paid", "slashed", ...].
/// false_claim_rate is slashed / (all claims that were settled by a ruling or by silence), so 1 slash in 4 tasks = 0.25.
/// Example: 3 paid + 1 slashed -> {done: 3, slashed: 1, false_claim_rate: 0.25}
export function record(outcomes) {
  const count = (o) => outcomes.filter((x) => x === o).length;
  const done = count("paid") + count("upheld_rejected");
  const slashed = count("slashed");
  const total = done + slashed;
  return { done, slashed, forfeited: count("forfeited"), false_claim_rate: total ? Number((slashed / total).toFixed(3)) : 0 };
}
