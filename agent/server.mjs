#!/usr/bin/env node
// Starts the agent. See .env.example for the settings.
import { readFileSync } from "node:fs";
import { createApp } from "./app.mjs";
import { openStore } from "./store.mjs";
import { runJob } from "./jobs.mjs";
import { buildPaywall } from "./paywall.mjs";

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

const app = createApp({
  fleet, store, paywall, hbarUsd, network,
  runJob: (job) => runJob({ ...job, bin: env.ZERD_BIN ?? "zerd" }),
});
const port = Number(env.PORT ?? 4021);
const server = app.listen(port, () => console.log(`zerd agent on http://localhost:${port}  (${fleet.map((a) => a.name).join(", ")})`));
server.setTimeout(0); // a job can take minutes: never cut the customer's connection while zerd is working
