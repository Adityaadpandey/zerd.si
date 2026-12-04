#!/usr/bin/env node
// Runs the fuel gateway: UPSTREAM_URL / UPSTREAM_KEY are the real model provider it resells (same shape as BASE_URL / API_KEY).
import { createFuel } from "./fuel.mjs";
import { buildPaywall } from "./paywall.mjs";

const env = process.env;
const network = env.HEDERA_NETWORK ?? "hedera:testnet";
const tankHbar = Number(env.TANK_HBAR ?? 2);
const tankUsd = tankHbar * Number(env.HBAR_USD ?? 0.2); // a tank is sold at the market rate, no markup: say so in the README
const paywall = await buildPaywall({
  fleet: [{ name: "fuel", payTo: env.FUEL_ACCOUNT_ID, description: "Inference credit, billed per token" }],
  priceOf: () => Math.round(tankHbar * 1e8), network,
  facilitatorUrl: env.FACILITATOR_URL ?? "https://api.testnet.blocky402.com",
});
createFuel({ upstreamUrl: env.UPSTREAM_URL, upstreamKey: env.UPSTREAM_KEY, tankUsd, paywall }).listen(Number(env.FUEL_PORT ?? 4030), () => console.log(`fuel gateway on :${env.FUEL_PORT ?? 4030}`));
