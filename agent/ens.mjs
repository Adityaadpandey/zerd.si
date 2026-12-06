// Looks an agent up by its ENS name, live from the chain, so nothing about its identity is hard-coded.
// Example: whoIs("fix.zerdsi.eth") ->
//   { name: "fix.zerdsi.eth", address: "0xAb...", context: "Fixes a GitHub bug, sends a receipt", endpoint: "https://.../a/fix" }
// The two text records are the ones ENSIP-26 defines for agents: `agent-context` and `agent-endpoint[<protocol>]`.
import { createPublicClient, http } from "viem";
import { sepolia, mainnet } from "viem/chains";
import { normalize } from "viem/ens";

export function ensClient({ network = "sepolia", rpcUrl } = {}) {
  return createPublicClient({ chain: network === "mainnet" ? mainnet : sepolia, transport: http(rpcUrl) });
}

/// What an ENS name says about an agent. A name that does not resolve gives {name, address: null}.
export async function whoIs(client, name, protocol = "x402") {
  const n = normalize(name);
  const [address, context, endpoint] = await Promise.all([
    client.getEnsAddress({ name: n }),
    client.getEnsText({ name: n, key: "agent-context" }),
    client.getEnsText({ name: n, key: `agent-endpoint[${protocol}]` }),
  ]);
  return { name: n, address, context, endpoint };
}
