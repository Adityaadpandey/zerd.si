#!/usr/bin/env node
// Hire the agent from the command line. Pays in HBAR over x402, then prints the findings.
//
//   HEDERA_ACCOUNT_ID=0.0.123 HEDERA_KEY=0x... node buy.mjs http://localhost:4021/a/audit https://github.com/you/your-repo
//
// The key only signs one transfer of at most MAX_HBAR (default 5) and never leaves this process.
import { payingFetch } from "./pay.mjs";

const [url, repo] = process.argv.slice(2);
const { HEDERA_ACCOUNT_ID, HEDERA_KEY, HEDERA_NETWORK = "hedera:testnet", MAX_HBAR = "5" } = process.env;
if (!url || !repo || !HEDERA_ACCOUNT_ID || !HEDERA_KEY) {
  console.error("usage: HEDERA_ACCOUNT_ID=0.0.x HEDERA_KEY=0x... node buy.mjs <agent url> <github repo url>");
  process.exit(1);
}

const pay = payingFetch({ accountId: HEDERA_ACCOUNT_ID, key: HEDERA_KEY, network: HEDERA_NETWORK, maxHbar: Number(MAX_HBAR) });

const res = await pay(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ repo }) });
const accepted = await res.json().catch(() => ({}));
if (!res.ok) { console.error(`${res.status}: ${accepted.error ?? "request failed"}`); process.exit(1); }
console.log(`paid ${accepted.price_hbar} HBAR to ${accepted.ens}; job ${accepted.job_id} started`);
// the job runs in the background; follow it until it ends
const base = new URL(url).origin;
for (;;) {
  await new Promise((r) => setTimeout(r, 5000));
  const s = await fetch(base + accepted.status_url).then((r) => r.json()).catch(() => null);
  if (!s || s.status === "running") continue;
  console.log(s.status === "done" ? `\n${s.findings || "(no findings text)"}\n\nreceipt outcome: ${s.receipt?.outcome}${s.pr_url ? `\npull request: ${s.pr_url}` : ""}` : `\nthe job failed: ${s.error}\nrefunded: ${s.refund_tx ?? "no"}`);
  process.exit(s.status === "done" ? 0 : 1);
}
