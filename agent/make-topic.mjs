#!/usr/bin/env node
// One-time: creates the Hedera topic the ledger is published to, and prints its id for .env.
// Example: LEDGER_ACCOUNT_ID=0.0.1234 LEDGER_KEY=302e... node make-topic.mjs  ->  LEDGER_TOPIC_ID=0.0.5678
import { createLedgerTopic } from "./hcs.mjs";
const env = process.env;
const id = await createLedgerTopic({ network: env.HEDERA_NETWORK ?? "hedera:testnet", accountId: env.LEDGER_ACCOUNT_ID, key: env.LEDGER_KEY });
console.log(`LEDGER_TOPIC_ID=${id}\nhttps://hashscan.io/${(env.HEDERA_NETWORK ?? "hedera:testnet").split(":")[1]}/topic/${id}`);
