#!/usr/bin/env node
// zerd market: lock HBAR for a task, let zerd do it, pay only if the verified receipt says so.
//
//   node cli.mjs deploy                          deploy ProofEscrow (verifier = VERIFIER_KEY's address)
//   node cli.mjs topic                           create the HCS topic that anchors receipts
//   node cli.mjs whois reviewer.zerd.eth         read an agent's ENS identity (address, price, skills)
//   node cli.mjs post task.json <agent> <hbar>   lock payment; <agent> is an address or an ENS name
//   node cli.mjs run task.json                   run zerd, sign the verdict, settle on-chain, anchor on HCS
//
// Env: HEDERA_RPC, CLIENT_KEY, VERIFIER_KEY, ESCROW, ENS_RPC (see .env.example). Hedera HCS also needs
// HEDERA_ACCOUNT_ID and HEDERA_KEY (ECDSA hex); without them the HCS step is skipped and says so.
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { Contract, ContractFactory, JsonRpcProvider, Wallet, parseEther, formatEther, Signature } from "ethers";
import { earned, receiptHash, signVerdict, taskId } from "./lib.mjs";

const env = process.env;
const rpc = new JsonRpcProvider(env.HEDERA_RPC ?? "https://testnet.hashio.io/api");
const ABI = JSON.parse(readFileSync(new URL("./out/ProofEscrow.sol/ProofEscrow.json", import.meta.url)));
const need = (k) => env[k] ?? die(`set ${k} (see .env.example)`);
const die = (m) => { console.error(m); process.exit(1); };
const escrow = (key) => new Contract(need("ESCROW"), ABI.abi, new Wallet(key, rpc));

/// An ENS name or a plain address -> address. Example: "reviewer.zerd.eth" -> 0x...
async function toAddress(who) {
  if (/^0x[0-9a-fA-F]{40}$/.test(who)) return who;
  const ens = new JsonRpcProvider(env.ENS_RPC ?? "https://ethereum-sepolia-rpc.publicnode.com");
  return (await ens.resolveName(who)) ?? die(`${who} does not resolve`);
}

async function whois(name) {
  const ens = new JsonRpcProvider(env.ENS_RPC ?? "https://ethereum-sepolia-rpc.publicnode.com");
  const r = await ens.getResolver(name);
  if (!r) die(`${name} has no resolver`);
  const text = async (k) => (await r.getText(k)) ?? "";
  return { name, address: await r.getAddress(), price_hbar: await text("zerd.price"), skills: await text("zerd.skills"), description: await text("description") };
}

/// Writes the receipt hash to a Hedera Consensus Service topic: a public, ordered, timestamped record that outlives the run.
async function anchor(message) {
  if (!env.HEDERA_ACCOUNT_ID || !env.HEDERA_KEY || !env.HCS_TOPIC) return "skipped (HEDERA_ACCOUNT_ID, HEDERA_KEY or HCS_TOPIC not set)";
  const { Client, TopicMessageSubmitTransaction, PrivateKey } = await import("@hashgraph/sdk");
  const client = Client.forTestnet().setOperator(env.HEDERA_ACCOUNT_ID, PrivateKey.fromStringECDSA(env.HEDERA_KEY));
  const res = await new TopicMessageSubmitTransaction({ topicId: env.HCS_TOPIC, message }).execute(client);
  const rec = await res.getReceipt(client);
  return `topic ${env.HCS_TOPIC} seq ${rec.topicSequenceNumber}`;
}

const [cmd, ...a] = process.argv.slice(2);

if (cmd === "deploy") {
  const w = new Wallet(need("CLIENT_KEY"), rpc);
  const verifier = new Wallet(need("VERIFIER_KEY")).address;
  const c = await new ContractFactory(ABI.abi, ABI.bytecode.object, w).deploy(verifier);
  await c.waitForDeployment();
  console.log(`ESCROW=${await c.getAddress()}`);
} else if (cmd === "topic") {
  const { Client, TopicCreateTransaction, PrivateKey } = await import("@hashgraph/sdk");
  const client = Client.forTestnet().setOperator(need("HEDERA_ACCOUNT_ID"), PrivateKey.fromStringECDSA(need("HEDERA_KEY")));
  const rec = await (await new TopicCreateTransaction().setTopicMemo("zerd receipts").execute(client)).getReceipt(client);
  console.log(`HCS_TOPIC=${rec.topicId}`);
} else if (cmd === "whois") {
  console.log(JSON.stringify(await whois(a[0]), null, 2));
} else if (cmd === "post") {
  const [file, who, hbar] = a;
  const task = JSON.parse(readFileSync(file, "utf8"));
  const agent = await toAddress(who);
  const deadline = Math.floor(Date.now() / 1000) + 3600;
  const tx = await escrow(need("CLIENT_KEY")).post(taskId(task.id), agent, receiptHash(task.issue), deadline, { value: parseEther(hbar) });
  await tx.wait();
  console.log(`locked ${hbar} HBAR for ${task.id}, payable to ${agent}\ntx ${tx.hash}`);
} else if (cmd === "run") {
  const [file] = a;
  const task = JSON.parse(readFileSync(file, "utf8"));
  const out = new URL(`./receipt-${Date.now()}.json`, import.meta.url).pathname;
  // zerd does the work and writes the receipt; its exit code is not the verdict, the receipt is
  spawnSync("zerd", ["run", "--headless", "--task", file, "--receipt", out], { stdio: "inherit" });
  const text = readFileSync(out, "utf8");
  const verdict = earned(JSON.parse(text));
  const hash = receiptHash(text);
  const c = escrow(need("CLIENT_KEY"));
  const chainId = (await rpc.getNetwork()).chainId;
  const sig = Signature.from(await signVerdict({ key: need("VERIFIER_KEY"), escrow: need("ESCROW"), chainId, id: taskId(task.id), hash, verdict }));
  const tx = await c.settle(taskId(task.id), hash, verdict, sig.v, sig.r, sig.s);
  await tx.wait();
  console.log(`${verdict ? "PAID the agent" : "REFUNDED the client"}\nsettle tx ${tx.hash}\nreceipt ${out}\nreceipt hash ${hash}`);
  console.log(`hcs ${await anchor(JSON.stringify({ task: task.id, receiptHash: hash, verdict, tx: tx.hash }))}`);
} else {
  die(readFileSync(new URL(import.meta.url), "utf8").split("\n").slice(1, 9).join("\n"));
}
