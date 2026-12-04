#!/usr/bin/env node
// Hire the agent from the command line. Pays in HBAR over x402, then prints the findings.
//
//   HEDERA_ACCOUNT_ID=0.0.123 HEDERA_KEY=0x... node buy.mjs http://localhost:4021/a/audit https://github.com/you/your-repo
//
// The key only signs one transfer of at most MAX_HBAR (default 5) and never leaves this process.
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { createClientHederaSigner, PrivateKey } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";

const [url, repo] = process.argv.slice(2);
const { HEDERA_ACCOUNT_ID, HEDERA_KEY, HEDERA_NETWORK = "hedera:testnet", MAX_HBAR = "5" } = process.env;
if (!url || !repo || !HEDERA_ACCOUNT_ID || !HEDERA_KEY) {
  console.error("usage: HEDERA_ACCOUNT_ID=0.0.x HEDERA_KEY=0x... node buy.mjs <agent url> <github repo url>");
  process.exit(1);
}

const signer = createClientHederaSigner(HEDERA_ACCOUNT_ID, PrivateKey.fromStringECDSA(HEDERA_KEY), { network: HEDERA_NETWORK });
const client = new x402Client()
  .register("hedera:*", new ExactHederaScheme(signer))
  // never pay more than the cap, and only in HBAR (asset 0.0.0), whatever the server asks for
  .setSpendControls({ allowedAssets: [{ network: HEDERA_NETWORK, asset: "0.0.0", maxAmountPerPayment: String(Math.round(Number(MAX_HBAR) * 1e8)) }] });

const res = await wrapFetchWithPayment(fetch, client)(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ repo }) });
const body = await res.json().catch(() => ({}));
if (!res.ok) { console.error(`${res.status}: ${body.error ?? "request failed"}`); process.exit(1); }
console.log(`paid ${body.paid_hbar} HBAR to ${body.ens}\n\n${body.findings || "(no findings text)"}\n\nreceipt outcome: ${body.receipt?.outcome}`);
