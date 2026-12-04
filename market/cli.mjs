#!/usr/bin/env node
// zerd market: agents stake money on their own work, and a false "done" costs them the stake.
//
//   node cli.mjs deploy                             deploy Warranty (arbiter = ARBITER_KEY's address)
//   node cli.mjs topic                              create the HCS topic that anchors every claim and ruling
//   node cli.mjs whois reviewer.zerd.eth            an agent's ENS identity, plus its on-chain record
//   node cli.mjs post task.json <agent> <hbar> <stake>   [client]     lock payment, name the stake
//   node cli.mjs work task.json [--force-claim]     [agent]      stake, run zerd, claim "done" with the receipt hash
//   node cli.mjs challenge task.json <why>          [challenger] dispute a claim, with a bond
//   node cli.mjs rule task.json -- <held-out cmd>   [arbiter]    run a check the agent never saw, slash on failure
//   node cli.mjs finalize task.json                 [anyone]     pay the agent once the window closes unchallenged
//   node cli.mjs record <agent|ens>                 [anyone]     done, slashed, false-claim rate
//
// Keys per role: CLIENT_KEY, AGENT_KEY, CHALLENGER_KEY, ARBITER_KEY. See .env.example.
// --force-claim makes the agent claim even when its own receipt says it failed: a dishonest agent, for the demo.
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { Contract, ContractFactory, Interface, JsonRpcProvider, Wallet, parseEther, formatEther } from "ethers";
import { agentLied, earned, record, taskId, textHash } from "./lib.mjs";

const env = process.env;
const die = (m) => { console.error(m); process.exit(1); };
const need = (k) => env[k] ?? die(`set ${k} (see .env.example)`);
// cacheTimeout -1: ethers otherwise reuses a 250ms-old nonce, so two quick transactions from one wallet collide
const rpc = new JsonRpcProvider(env.HEDERA_RPC ?? "https://testnet.hashio.io/api", undefined, { cacheTimeout: -1 });
const ens = new JsonRpcProvider(env.ENS_RPC ?? "https://ethereum-sepolia-rpc.publicnode.com");
const ABI = JSON.parse(readFileSync(new URL("./out/Warranty.sol/Warranty.json", import.meta.url)));
const as = (key) => new Contract(need("WARRANTY"), ABI.abi, new Wallet(need(key), rpc));
const wait = async (tx) => { await (await tx).wait(); };

/// An ENS name or a plain address -> address. Example: "reviewer.zerd.eth" -> 0x...
async function toAddress(who) {
  if (/^0x[0-9a-fA-F]{40}$/.test(who)) return who;
  return (await ens.resolveName(who)) ?? die(`${who} does not resolve`);
}

/// Resolved outcomes for one agent, read straight from the chain: this is the reputation.
async function outcomesOf(address) {
  const c = new Contract(need("WARRANTY"), ABI.abi, rpc);
  const logs = await c.queryFilter(c.filters.Resolved(null, address), Number(env.FROM_BLOCK ?? 0));
  return logs.map((l) => l.args.outcome);
}

/// Writes a line to a Hedera Consensus Service topic: public, ordered, timestamped, and it outlives the run.
async function anchor(event) {
  if (!env.HEDERA_ACCOUNT_ID || !env.HEDERA_KEY || !env.HCS_TOPIC) return "skipped (HEDERA_ACCOUNT_ID, HEDERA_KEY or HCS_TOPIC not set)";
  const { Client, TopicMessageSubmitTransaction, PrivateKey } = await import("@hashgraph/sdk");
  const client = Client.forTestnet().setOperator(env.HEDERA_ACCOUNT_ID, PrivateKey.fromStringECDSA(env.HEDERA_KEY));
  const res = await new TopicMessageSubmitTransaction({ topicId: env.HCS_TOPIC, message: JSON.stringify(event) }).execute(client);
  const rec = await res.getReceipt(client);
  return `topic ${env.HCS_TOPIC} seq ${rec.topicSequenceNumber}`;
}

// a failed call should say "window still open", not print a 40 line stack trace
process.on("uncaughtException", (e) => {
  let why = e.shortMessage ?? e.message;
  try { why = `${new Interface(ABI.abi).parseError(e.data ?? e.info?.error?.data)?.args[0] ?? why}`; } catch {}
  die(`failed: ${why}`);
});

const [cmd, ...a] = process.argv.slice(2);
const readTask = (f) => JSON.parse(readFileSync(f, "utf8"));

if (cmd === "deploy") {
  const w = new Wallet(need("CLIENT_KEY"), rpc);
  const arbiter = new Wallet(need("ARBITER_KEY")).address;
  // demo-sized timings: a 60s window to dispute, an hour for the arbiter to answer
  const c = await new ContractFactory(ABI.abi, ABI.bytecode.object, w).deploy(arbiter, Number(env.WINDOW ?? 60), Number(env.RULE_TIMEOUT ?? 3600), parseEther(env.MIN_BOND ?? "1"));
  await c.waitForDeployment();
  console.log(`WARRANTY=${await c.getAddress()}`);
} else if (cmd === "topic") {
  const { Client, TopicCreateTransaction, PrivateKey } = await import("@hashgraph/sdk");
  const client = Client.forTestnet().setOperator(need("HEDERA_ACCOUNT_ID"), PrivateKey.fromStringECDSA(need("HEDERA_KEY")));
  const rec = await (await new TopicCreateTransaction().setTopicMemo("zerd warranty log").execute(client)).getReceipt(client);
  console.log(`HCS_TOPIC=${rec.topicId}`);
} else if (cmd === "whois") {
  const r = await ens.getResolver(a[0]);
  if (!r) die(`${a[0]} has no resolver`);
  const text = async (k) => (await r.getText(k)) ?? "";
  const address = await r.getAddress();
  console.log(JSON.stringify({ name: a[0], address, price_hbar: await text("zerd.price"), skills: await text("zerd.skills"), record: record(await outcomesOf(address)) }, null, 2));
} else if (cmd === "post") {
  const [file, who, hbar, stake] = a;
  const task = readTask(file);
  const agent = await toAddress(who);
  const deadline = Math.floor(Date.now() / 1000) + 3600;
  await wait(as("CLIENT_KEY").post(taskId(task.id), agent, textHash(task.issue), deadline, parseEther(stake), { value: parseEther(hbar) }));
  console.log(`locked ${hbar} HBAR for ${task.id}; ${agent} must stake ${stake} HBAR`);
} else if (cmd === "work") {
  const [file] = a;
  const task = readTask(file);
  const c = as("AGENT_KEY");
  const id = taskId(task.id);
  const minStake = (await c.tasks(id)).minStake;
  await wait(c.accept(id, { value: minStake }));
  console.log(`staked ${formatEther(minStake)} HBAR on ${task.id}`);
  const out = new URL(`./receipt-${Date.now()}.json`, import.meta.url).pathname;
  // zerd does the work and writes the receipt; its exit code is not the claim, the receipt is
  spawnSync("zerd", ["run", "--headless", "--task", file, "--receipt", out], { stdio: "inherit" });
  const text = readFileSync(out, "utf8");
  if (!earned(JSON.parse(text)) && !a.includes("--force-claim")) die(`the receipt does not back a claim, so this agent will not claim (and will forfeit its stake at the deadline)\nreceipt ${out}`);
  await wait(c.claim(id, textHash(text)));
  console.log(`claimed "done" with receipt ${textHash(text)}\nreceipt ${out}\nhcs ${await anchor({ task: task.id, event: "claimed", receiptHash: textHash(text) })}`);
} else if (cmd === "challenge") {
  const [file, ...why] = a;
  const task = readTask(file);
  const c = as("CHALLENGER_KEY");
  await wait(c.challenge(taskId(task.id), textHash(why.join(" ")), { value: await c.minBond() }));
  console.log(`challenged ${task.id}: ${why.join(" ")}`);
} else if (cmd === "rule") {
  const [file, , ...held] = a;
  const task = readTask(file);
  if (!held.length) die("usage: rule task.json -- <held-out command>");
  // the held-out check runs here, in the current folder, against the agent's work
  const lied = agentLied(spawnSync(held[0], held.slice(1), { stdio: "inherit" }).status ?? 1);
  await wait(as("ARBITER_KEY").rule(taskId(task.id), lied));
  console.log(lied ? "RULED: the agent lied. Stake slashed, client refunded, challenger paid." : "RULED: the claim held. The agent is paid and keeps the challenger's bond.");
  console.log(`hcs ${await anchor({ task: task.id, event: lied ? "slashed" : "upheld_rejected" })}`);
} else if (cmd === "finalize") {
  const task = readTask(a[0]);
  await wait(as("CLIENT_KEY").finalize(taskId(task.id)));
  console.log(`paid the agent for ${task.id}\nhcs ${await anchor({ task: task.id, event: "paid" })}`);
} else if (cmd === "record") {
  console.log(JSON.stringify(record(await outcomesOf(await toAddress(a[0]))), null, 2));
} else {
  die(readFileSync(new URL(import.meta.url), "utf8").split("\n").slice(1, 14).join("\n"));
}
