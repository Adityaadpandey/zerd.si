#!/usr/bin/env node
// The customer's autonomous side: a maintainer agent that watches a repo for issues labelled `zerd-fix`, hires the
// fix agent over x402 (paying in HBAR, within a hard cap), and tells the issue what it paid and where the PR is.
//
//   MAINTAINER_REPO=me/demo FIX_URL=http://host:4021/a/fix HEDERA_ACCOUNT_ID=0.0.x HEDERA_KEY=0x... GH_TOKEN=... node maintainer.mjs
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { comment, labelled } from "./github.mjs";
import { settlementTx } from "./paywall.mjs";

/// One pass over the open issues. Each issue is handled once: the seen set is saved so a restart never pays twice.
/// Dependencies are passed in so the pass can be tested without a network.
export async function tick({ slug, label, seen, save, list, hire, say, network = "testnet" }) {
  for (const issue of await list()) {
    if (seen.has(issue.number)) continue;
    seen.add(issue.number); save(); // marked before paying: a crash mid-job must not mean a second payment
    await say(issue.number, `Hiring the zerd fix agent for this issue (spend cap applies). I'll post the pull request here.`);
    const r = await hire(issue.number);
    if (r.ok) {
      const tx = r.tx ? ` Paid ${r.paid_hbar} HBAR on Hedera: https://hashscan.io/${network}/transaction/${encodeURIComponent(r.tx)}.` : "";
      await say(issue.number, `Fixed by an agent that was hired and paid for this.${tx}\n\nPull request: ${r.pr_url}`);
    } else {
      const back = r.refund_tx ? ` The ${r.paid_hbar} HBAR I paid was refunded: https://hashscan.io/${network}/transaction/${encodeURIComponent(r.refund_tx)}.` : "";
      await say(issue.number, `The agent could not fix this: ${r.error}.${back}`);
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { MAINTAINER_REPO: slug, FIX_URL, HEDERA_ACCOUNT_ID, HEDERA_KEY, GH_TOKEN, LABEL = "zerd-fix", MAX_HBAR = "5", POLL_SECONDS = "30", HEDERA_NETWORK = "hedera:testnet", SEEN_FILE = "./seen.json" } = process.env;
  if (!slug || !FIX_URL || !HEDERA_ACCOUNT_ID || !HEDERA_KEY || !GH_TOKEN) { console.error("set MAINTAINER_REPO, FIX_URL, HEDERA_ACCOUNT_ID, HEDERA_KEY, GH_TOKEN"); process.exit(1); }
  const { payingFetch } = await import("./pay.mjs");
  const pay = payingFetch({ accountId: HEDERA_ACCOUNT_ID, key: HEDERA_KEY, network: HEDERA_NETWORK, maxHbar: Number(MAX_HBAR) });
  const seen = new Set(existsSync(SEEN_FILE) ? JSON.parse(readFileSync(SEEN_FILE, "utf8")) : []);
  const repo = `https://github.com/${slug}`;
  const deps = {
    slug, label: LABEL, seen, network: HEDERA_NETWORK.split(":")[1],
    save: () => writeFileSync(SEEN_FILE, JSON.stringify([...seen])),
    list: () => labelled(slug, LABEL, GH_TOKEN),
    say: (n, body) => comment(slug, n, body, GH_TOKEN).catch(() => {}),
    hire: async (n) => {
      // paying returns a job straight away (the payment settles first); then we follow the job until it ends
      const res = await pay(FIX_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ repo, issue: n }) }).catch((e) => ({ ok: false, status: 0, json: async () => ({ error: String(e.message) }), headers: new Headers() }));
      const j = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, error: j.error ?? `status ${res.status}` };
      const tx = settlementTx(res.headers.get("payment-response"));
      const base = new URL(FIX_URL).origin;
      for (let i = 0; i < 360; i++) { // up to an hour
        await new Promise((r) => setTimeout(r, 10_000));
        const s = await fetch(base + j.status_url).then((r) => r.json()).catch(() => null);
        if (!s || s.status === "running") continue;
        return s.status === "done" ? { ok: true, pr_url: s.pr_url, paid_hbar: s.paid_hbar, tx } : { ok: false, error: s.error ?? "the job failed", paid_hbar: s.paid_hbar, refund_tx: s.refund_tx };
      }
      return { ok: false, error: "the job did not finish in an hour" };
    },
  };
  console.log(`maintainer agent watching ${slug} for "${LABEL}" issues`);
  for (;;) { await tick(deps).catch((e) => console.error("pass failed:", e.message)); await new Promise((r) => setTimeout(r, Number(POLL_SECONDS) * 1000)); }
}
