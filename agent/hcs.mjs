// Publishes every line of the books to a Hedera Consensus Service topic, so anyone can audit the agent's
// revenue and costs on HashScan without trusting our dashboard. Each ledger line becomes one topic message.
// Example: message {"t":"2026-12-06T10:00:00Z","agent":"fix","kind":"revenue","tinybar":1000000000,"tx":"0.0.5@1.2"}
//   shows up at https://hashscan.io/testnet/topic/<topicId>
import { Client, PrivateKey, TopicCreateTransaction, TopicMessageSubmitTransaction } from "@hashgraph/sdk";

const clientFor = ({ network, accountId, key }) =>
  (network.endsWith("mainnet") ? Client.forMainnet() : Client.forTestnet()).setOperator(accountId, PrivateKey.fromStringECDSA(key));

/// One-time setup: makes the topic and returns its id (put it in .env as LEDGER_TOPIC_ID).
export async function createLedgerTopic(opts) {
  const client = clientFor(opts);
  const sent = await new TopicCreateTransaction().setTopicMemo("zerd agent ledger: revenue and costs").execute(client);
  return (await sent.getReceipt(client)).topicId.toString();
}

/// Returns a function that posts one ledger line. It never throws: a slow testnet must not stop an agent from
/// recording a payment, so a failed post is logged and the local ledger stays the source of truth.
export function ledgerPublisher({ topicId, ...opts }) {
  const client = clientFor(opts);
  return async (line) => {
    try {
      const sent = await new TopicMessageSubmitTransaction({ topicId, message: JSON.stringify(line) }).execute(client);
      await sent.getReceipt(client);
    } catch (e) { console.warn(`could not post to HCS topic ${topicId}: ${e.message}`); }
  };
}
