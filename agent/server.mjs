#!/usr/bin/env node
// Starts the agent. See .env.example for the settings.
import { slackNotifier } from "./notify.mjs";
import { readFileSync } from "node:fs";
import { createApp } from "./app.mjs";
import { openStore } from "./store.mjs";
import { runJob } from "./jobs.mjs";
import { buildPaywall } from "./paywall.mjs";
import { fuelTanks } from "./fuel-client.mjs";
import { payingFetch } from "./pay.mjs";
import { ledgerPublisher } from "./hcs.mjs";
import { ensClient, whoIs } from "./ens.mjs";
import { makePublisher, waitForPreview, comment, slugOf } from "./github.mjs";
import { Client, Hbar, PrivateKey, TransferTransaction } from "@hashgraph/sdk";

const env = process.env;
// Fail closed: a hired agent runs customers' repo code, so a public server must say which repos it accepts.
if (!env.ALLOWED_REPOS && env.ALLOW_ANY_REPO !== "1" && env.PAYWALL !== "off") {
  console.error("set ALLOWED_REPOS=owner/repo,owner/repo2 (the repos this server will work on). To accept any repo anyway, set ALLOW_ANY_REPO=1.");
  process.exit(1);
}
const fleet = JSON.parse(readFileSync(env.FLEET ?? new URL("./fleet.json", import.meta.url), "utf8"));
const network = env.HEDERA_NETWORK ?? "hedera:testnet";
// with LEDGER_TOPIC_ID set, every ledger line is also posted to that Hedera topic (the books anyone can audit)
const onAdd = env.LEDGER_TOPIC_ID ? ledgerPublisher({ topicId: env.LEDGER_TOPIC_ID, network, accountId: env.LEDGER_ACCOUNT_ID, key: env.LEDGER_KEY }) : undefined;
const store = openStore(env.DATA_DIR ?? new URL("./data/", import.meta.url).pathname, onAdd);
const ens = ensClient({ network: network.endsWith("mainnet") ? "mainnet" : "sepolia", rpcUrl: env.ENS_RPC_URL });
const hbarUsd = Number(env.HBAR_USD ?? 0.2); // set this to the real HBAR price: it converts inference dollars into HBAR on the books

let paywall;
if (env.PAYWALL === "off") {
  // local development only: nobody pays, so the revenue in the ledger is marked "dev"
  paywall = Object.assign((_req, _res, next) => next(), { devMode: true });
  console.warn("PAYWALL=off: requests are free and nothing is settled on Hedera");
} else {
  const { price, books, toTinybar } = await import("./ledger.mjs");
  const priceOf = (name) => price(books(store.entries())[name], env.FALLBACK_COST_HBAR ? { fallbackCost: toTinybar(Number(env.FALLBACK_COST_HBAR)) } : {});
  paywall = await buildPaywall({ fleet, priceOf, network, facilitatorUrl: env.FACILITATOR_URL ?? "https://api.testnet.blocky402.com" });
}

// each sub-agent pays for fuel from its own account (AUDIT_ACCOUNT_ID / AUDIT_KEY, FIX_...), so the books are real
const fuel = env.FUEL_URL ? fuelTanks({
  fuelUrl: env.FUEL_URL,
  payFor: (agent) => payingFetch({ accountId: env[`${agent.toUpperCase()}_ACCOUNT_ID`], key: env[`${agent.toUpperCase()}_KEY`], network, maxHbar: Number(env.FUEL_MAX_HBAR ?? 30) }),
}) : undefined;

// pull requests are opened only in the repos listed here, with this token (a fine-grained token limited to them)
const publish = env.GH_TOKEN && env.PUSH_REPOS ? makePublisher({ token: env.GH_TOKEN, allow: env.PUSH_REPOS.split(",").map((x) => x.trim()), base: env.PR_BASE, ...(env.COMMIT_EMAIL ? { author: { name: env.COMMIT_NAME ?? "zerd agent", email: env.COMMIT_EMAIL } } : {}) }) : undefined;

// private repos we run for ourselves: LOCAL_COPIES="https://github.com/me/app=/path/on/this/box,..."
const localCopies = Object.fromEntries((env.LOCAL_COPIES ?? "").split(",").filter(Boolean).map((p) => p.split("=")));

// A failed job is refunded from the agent's own account to whoever paid.
const refund = env.PAYWALL === "off" ? undefined : async ({ agent, to, tinybar }) => {
  const id = env[`${agent.toUpperCase()}_ACCOUNT_ID`], key = env[`${agent.toUpperCase()}_KEY`];
  const client = (network.endsWith("mainnet") ? Client.forMainnet() : Client.forTestnet()).setOperator(id, PrivateKey.fromStringECDSA(key));
  for (let i = 0; ; i++) {
    try {
      const sent = await new TransferTransaction().addHbarTransfer(id, Hbar.fromTinybars(-tinybar)).addHbarTransfer(to, Hbar.fromTinybars(tinybar)).execute(client);
      await sent.getReceipt(client);
      return sent.transactionId.toString();
    } catch (e) { if (i >= 5) throw e; await new Promise((r) => setTimeout(r, 3000)); } // the testnet nodes are sometimes BUSY
  }
};

const app = createApp({
  allowRepos: env.ALLOWED_REPOS?.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean), fleet, store, paywall, fuel, refund, whoIs: (name) => whoIs(ens, name), ledgerTopicId: env.LEDGER_TOPIC_ID, notify: slackNotifier(env.SLACK_WEBHOOK_URL),
  preview: env.GH_TOKEN ? async ({ branch, number, repo }) => { const url = await waitForPreview({ slug: slugOf(repo), branch, token: env.GH_TOKEN }); if (url) await comment(slugOf(repo), number, `Live preview of this change: ${url}`, env.GH_TOKEN); return url; } : undefined, hbarUsd, network, fallbackCost: env.FALLBACK_COST_HBAR ? Number(env.FALLBACK_COST_HBAR) * 1e8 : undefined,
  runJob: (job) => runJob({ ...job, publish, localCopies, ghToken: env.GH_TOKEN, model: env.ZERD_MODEL, maxMinutes: Number(env.MAX_MINUTES ?? 8), bin: env.ZERD_BIN ?? "zerd", maxCostUsd: Number(env.MAX_JOB_USD ?? 0.15) }),
});
const port = Number(env.PORT ?? 4021);
const server = app.listen(port, () => console.log(`zerd agent on http://localhost:${port}  (${fleet.map((a) => a.name).join(", ")})`));
server.setTimeout(0); // a job can take minutes: never cut the customer's connection while zerd is working
