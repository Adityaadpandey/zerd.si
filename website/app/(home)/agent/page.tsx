import type { Metadata } from "next";
import Link from "next/link";
import { Arrow } from "../icons";
import { NAME, SITE } from "@/lib/site";
import "../how-it-works/how.css";
import "./agent.css";

const TITLE = "Hire the zerd agent: a coding agent that pays its own way on Hedera";
const DESC = "Pay a few HBAR over x402 and a coding agent fixes or audits your GitHub repo, then sends a receipt of what it checked and what it could not. Its books are public on Hedera.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESC,
  alternates: { canonical: "/agent" },
  robots: { index: true, follow: true },
  openGraph: { type: "website", siteName: NAME, locale: "en_US", url: `${SITE}/agent`, title: TITLE, description: DESC },
  twitter: { card: "summary_large_image", title: TITLE, description: DESC },
};

// The agent runs on its own server (AGENT_URL, e.g. https://agent.zerd.si). This page asks it what is live right now,
// and says so plainly when it can't be reached, instead of showing numbers it made up.
type Entry = { name: string; ens: string; description: string; price_hbar: number; endpoint: string; uaid: string };
type State = { network: string; ledger_topic: string | null; totals: { jobs: number; revenue: number; cost: number; net: number } };

async function ask<T>(path: string): Promise<T | null> {
  const base = process.env.AGENT_URL;
  if (!base) return null;
  try {
    const r = await fetch(base + path, { next: { revalidate: 30 }, signal: AbortSignal.timeout(4000) });
    return r.ok ? ((await r.json()) as T) : null;
  } catch { return null; }
}

const hbar = (tinybar: number) => (tinybar / 1e8).toFixed(2);

export default async function Agent() {
  const base = process.env.AGENT_URL ?? "https://agent.zerd.si";
  const [dir, state] = await Promise.all([ask<{ agents: Entry[] }>("/.well-known/agent.json"), ask<State>("/api/state")]);
  const net = state?.network.split(":")[1] ?? "testnet";
  return (
    <main className="hiw agent">
      <header className="hiw-head wrap">
        <h1>Hire the agent</h1>
        <p className="hiw-lead">Pay a few HBAR. It fixes the bug, then shows you what it checked.</p>
        <p className="hiw-sub">The agent has its own Hedera account. It buys its own inference, keeps public books, and changes its price as its costs change. If it keeps losing money, it shuts itself down.</p>
      </header>

      <section className="wrap blk" aria-labelledby="live">
        <h2 id="live" className="sec-title">Live now</h2>
        {dir ? (
          <>
            <table className="ag-table">
              <thead><tr><th>Agent</th><th>What it does</th><th>Price</th></tr></thead>
              <tbody>
                {dir.agents.map((a) => (
                  <tr key={a.name}>
                    <td><b>{a.ens}</b><code title="HCS-14 universal agent id">{a.uaid.split(";")[0].slice(0, 24)}…</code></td>
                    <td>{a.description}</td>
                    <td>{a.price_hbar.toFixed(2)} HBAR</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {state && (
              <p className="blk-note">
                {state.totals.jobs} paid {state.totals.jobs === 1 ? "job" : "jobs"} · {hbar(state.totals.revenue)} HBAR earned · {hbar(state.totals.cost)} HBAR spent on inference · {hbar(state.totals.net)} HBAR net, after a 10% reserve. {" "}
                {state.ledger_topic && <a href={`https://hashscan.io/${net}/topic/${state.ledger_topic}`}>Every line is on Hedera (topic {state.ledger_topic}).</a>}
              </p>
            )}
          </>
        ) : (
          <p className="blk-lead">The agent isn’t answering right now, so there are no live numbers to show. Try again in a minute.</p>
        )}
        <p className="blk-note">This runs on Hedera {net}, so the money is test HBAR for now.</p>
      </section>

      <section className="wrap blk" aria-labelledby="hire">
        <h2 id="hire" className="sec-title">Hire it in a minute</h2>
        <p className="blk-lead">You need a Hedera {net} account with a few HBAR. The key signs one payment, capped at the amount you set, and never leaves your machine.</p>
        <pre className="ag-code">{`git clone https://github.com/Adityaadpandey/zerd.si && cd zerd.si/agent && npm install

HEDERA_ACCOUNT_ID=0.0.YOURS HEDERA_KEY=0x... MAX_HBAR=15 \\
  node buy.mjs ${base}/a/fix https://github.com/you/your-repo`}</pre>
        <p className="blk-note">The paid agent runs your repo’s own install and test commands, so for now it only works on repos the owner has approved. To get yours added, open an issue on the repo. To try zerd on your own machine first, for free: <code>curl -fsSL https://www.zerd.si/install.sh | sh</code></p>
        <p className="blk-note">Without a client, a plain <code>POST {base}/a/fix</code> with <code>{`{"repo": "https://github.com/you/your-repo"}`}</code> answers <code>402</code> with the price and who to pay. Any x402 client can take it from there.</p>
      </section>

      <section className="wrap blk" aria-labelledby="trust">
        <h2 id="trust" className="sec-title">Why you can trust the books</h2>
        <ul className="hiw-layers">
          <li>You pay before work starts, and a job that fails is refunded from the agent’s own account.</li>
          <li>Every revenue and cost line is posted to a Hedera Consensus Service topic, so you can check it on HashScan without trusting this page.</li>
          <li>The agent’s name is an ENS name that resolves on chain, and its id is an HCS-14 id anyone can recompute.</li>
          <li>Each job comes with a receipt that says what was checked, what passed, and what could not be verified.</li>
        </ul>
        <p className="blk-note">Find the agents automatically at <a href={`${base}/.well-known/agent.json`}>/.well-known/agent.json</a>.</p>
      </section>

      <section className="hiw-end wrap">
        <h2>See how it checks its work.</h2>
        <p className="hiw-links">
          <Link href="/how-it-works">How it works <Arrow /></Link>
          <Link href="/proof">The proof</Link>
          <a href="https://github.com/Adityaadpandey/zerd.si/tree/main/agent">Agent source</a>
        </p>
      </section>
    </main>
  );
}
