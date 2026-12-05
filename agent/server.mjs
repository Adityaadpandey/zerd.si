#!/usr/bin/env node
// Starts the agent. See .env.example for the settings.
import { readFileSync } from "node:fs";
import { createApp } from "./app.mjs";
import { openStore } from "./store.mjs";
import { runJob } from "./jobs.mjs";
import { buildPaywall } from "./paywall.mjs";
import { fuelTanks } from "./fuel-client.mjs";
import { payingFetch } from "./pay.mjs";
import { makePublisher } from "./github.mjs";

const env = process.env;
const fleet = JSON.parse(readFileSync(env.FLEET ?? new URL("./fleet.json", import.meta.url), "utf8"));
const store = openStore(env.DATA_DIR ?? new URL("./data/", import.meta.url).pathname);
const network = env.HEDERA_NETWORK ?? "hedera:testnet";
const hbarUsd = Number(env.HBAR_USD ?? 0.2); // set this to the real HBAR price: it converts inference dollars into HBAR on the books

let paywall;
if (env.PAYWALL === "off") {
  // local development only: nobody pays, so the revenue in the ledger is marked "dev"
  paywall = Object.assign((_req, _res, next) => next(), { devMode: true });
  console.warn("PAYWALL=off: requests are free and nothing is settled on Hedera");
} else {
  const { price, books } = await import("./ledger.mjs");
  const priceOf = (name) => price(books(store.entries())[name]);
  paywall = await buildPaywall({ fleet, priceOf, network, facilitatorUrl: env.FACILITATOR_URL ?? "https://api.testnet.blocky402.com" });
}

// each sub-agent pays for fuel from its own account (AUDIT_ACCOUNT_ID / AUDIT_KEY, FIX_...), so the books are real
const fuel = env.FUEL_URL ? fuelTanks({
  fuelUrl: env.FUEL_URL,
  payFor: (agent) => payingFetch({ accountId: env[`${agent.toUpperCase()}_ACCOUNT_ID`], key: env[`${agent.toUpperCase()}_KEY`], network, maxHbar: 5 }),
}) : undefined;

// pull requests are opened only in the repos listed here, with this token (a fine-grained token limited to them)
const publish = env.GH_TOKEN && env.PUSH_REPOS ? makePublisher({ token: env.GH_TOKEN, allow: env.PUSH_REPOS.split(",").map((x) => x.trim()) }) : undefined;

const app = createApp({
  fleet, store, paywall, fuel, hbarUsd, network,
  runJob: (job) => runJob({ ...job, publish, bin: env.ZERD_BIN ?? "zerd", maxCostUsd: Number(env.MAX_JOB_USD ?? 0.15) }),
});
const port = Number(env.PORT ?? 4021);
const server = app.listen(port, () => console.log(`zerd agent on http://localhost:${port}  (${fleet.map((a) => a.name).join(", ")})`));
server.setTimeout(0); // a job can take minutes: never cut the customer's connection while zerd is working
