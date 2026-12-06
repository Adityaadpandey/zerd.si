// A universal agent id (HCS-14): one stable identifier for an agent, computed from six fields, so anyone can
// recompute it and check it. Example: uaidFor({name: "fix", version: "1.0.0", network: "hedera:testnet", account: "0.0.11724983", skills: [4]})
//   -> "uaid:aid:<base58 of the SHA-384 hash>;uid=0;registry=hedera;proto=rest;nativeId=hedera:testnet:0.0.11724983"
// Only the six fields are hashed, so changing an endpoint or description never changes the id.
import { createHash } from "node:crypto";

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function base58(bytes) {
  let n = BigInt("0x" + Buffer.from(bytes).toString("hex")), out = "";
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  const zeros = bytes.findIndex((b) => b !== 0); // each leading zero byte is written as a "1"
  return "1".repeat(zeros === -1 ? bytes.length : zeros) + out;
}

/// Skills are numbers from the HCS-14 list: 4 = code generation, 13 = security monitoring.
export function uaidFor({ name, version = "1.0.0", network, account, skills = [], protocol = "rest", registry = "hedera" }) {
  if (!name || !network || !account) throw new Error("name, network and account are required");
  const canonical = {
    registry: registry.toLowerCase().trim(), name: name.trim(), version: version.trim(),
    protocol: protocol.toLowerCase().trim(), nativeId: `${network}:${account}`.trim(),
    skills: [...skills].sort((a, b) => a - b),
  };
  const hash = createHash("sha384").update(JSON.stringify(canonical, Object.keys(canonical).sort()), "utf8").digest();
  // the spec orders the parameters uid, registry, proto, nativeId
  return `uaid:aid:${base58(hash)};uid=0;registry=${canonical.registry};proto=${canonical.protocol};nativeId=${canonical.nativeId}`;
}
