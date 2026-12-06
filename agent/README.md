# zerd agent: a coding agent that pays its own way on Hedera

A customer pays HBAR over x402, the agent fixes (or audits) their GitHub repo and sends back a receipt saying what it
checked and what it could not. The agent has its own Hedera account, buys its own inference, keeps a ledger, and adapts
its price to its costs. If it keeps losing money it retires itself.

- Fix agent: `fix.zerdsi.eth`. Audit agent: `audit.zerdsi.eth`.
- Network: Hedera testnet (`HEDERA_NETWORK=hedera:mainnet` switches it).
- Live books: the dashboard at `/`, the raw ledger on a Hedera topic (see "Ledger on HCS").

## What existed before this hackathon, and what is new

The coding agent itself (`../src`, the Rust harness that runs, checks and reviews the work) and the paid service
(x402 paywall, jobs, ledger, retirement, dashboard) were built before the event. You can see the split in git:

| | Where | Commits |
|---|---|---|
| Before | `agent/paywall.mjs`, `jobs.mjs`, `ledger.mjs`, `fuel*.mjs`, `pay.mjs`, `app.mjs`, `public/index.html` | up to `cfa0862` |
| New | `agent/ens.mjs`, `agent/hcs.mjs`, `agent/uaid.mjs`, `agent/make-topic.mjs`, store hook, `/.well-known/agent.json`, `/api/ens`, dashboard ✓ and topic link | `1ab55cc`, `cc50d82`, `aea26b5`, `8364133` and the dashboard commit after them |

Run `git log --stat -- agent` to see exactly what each commit touched.

## How it works

```
customer ──POST /a/fix {repo, issue}──▶ 402 + price (HBAR)
        ◀── pays on Hedera via x402 facilitator ──
agent starts the job ──▶ buys inference from its own account (fuel gateway) ──▶ runs zerd on the repo
        ──▶ opens a PR + posts the receipt ──▶ writes revenue / cost lines to the ledger
failed job ──▶ refunded from the agent's own account
```

Each agent (`fleet.json`) has its own Hedera account (`payTo`). The paywall is checked before a job is accepted, so a
customer is never charged for a request that could not run.

## Economic model

Every payment is one line in `data/ledger.jsonl` (revenue, cost, refund, retired). Everything else is computed from it
(`ledger.mjs`):

- **Reserve:** 10% of each sale is held back for refunds and disputes and not counted as profit.
- **Net:** revenue − inference cost − refunds − reserve.
- **Price:** `avg job cost × (1 + margin) / (1 − reserve)`, 50% margin by default, +25% when the agent is losing money,
  bounded by a floor (0.5 HBAR) and a cap (50 HBAR). Example: 0.3 HBAR average cost → 0.5 HBAR.
- **Retirement:** an agent with at least 3 jobs and negative net is shut down.
  This rule has only been exercised with test jobs so far, not with outside customers.

## Ledger on HCS

With `LEDGER_TOPIC_ID` set, every ledger line is also posted as one message to a Hedera Consensus Service topic
(`hcs.mjs`), so the books can be audited on HashScan without trusting the dashboard. The local file stays the source of
truth: a failed post is logged and never blocks recording a payment.

## ENS identity

`/api/ens` resolves each agent's ENS name live from Sepolia (`ens.mjs`) and returns its address, `agent-context` and
`agent-endpoint[x402]` text records (ENSIP-26). The dashboard shows a ✓ only when the name resolves right now. Nothing
is read from `fleet.json` for this check.

## Agent identity and discovery

- **HCS-14 id:** `uaid.mjs` computes each agent's universal id from the spec's six fields (registry, name, version,
  protocol, nativeId, skills) with SHA-384 and base58, so anyone can recompute it from the public fields.
- **Directory:** `GET /.well-known/agent.json` lists every live agent with its id, ENS name, current price and endpoint.
  A retired agent drops off the list. This is our own directory, not an entry in a shared registry.

## Setup

```bash
cd agent
npm install
cp fleet.example.json fleet.json       # put each agent's own Hedera account in payTo
cp .env.example .env                   # set the keys listed there
node make-topic.mjs                    # optional: create the HCS ledger topic, add LEDGER_TOPIC_ID to .env
npm test
npm start                              # http://localhost:4021
```

For local development `PAYWALL=off` skips payment; revenue lines are then marked `dev` and do not count as real.

## Deploy (one Ubuntu box, https at agent.zerd.si)

```bash
# 1. on the box: build zerd, install the agent, start both services (they restart on reboot)
curl -fsSL https://raw.githubusercontent.com/Adityaadpandey/zerd.si/main/agent/bootstrap.sh \
  | ENV_FILE=./agent.env REPO=https://github.com/Adityaadpandey/zerd.si bash

# 2. https in front of port 4021 (Caddy gets the certificate itself once the DNS record points at the box)
sudo apt-get install -y caddy
echo 'agent.zerd.si { reverse_proxy 127.0.0.1:4021 }' | sudo tee /etc/caddy/Caddyfile && sudo systemctl reload caddy
```

`agent.env` is `.env.example` filled in. In Vercel set `AGENT_URL=https://agent.zerd.si` on the website project so the
Hire the agent page shows live numbers. Check it worked: `curl https://agent.zerd.si/.well-known/agent.json`.

## Safety: who can hire it

Hiring the agent means running a repo's own install and test commands, which is code the customer chose. So:

- The server only accepts repos listed in `ALLOWED_REPOS`, and refuses everything else before any payment. It will not
  start without the list (or an explicit `ALLOW_ANY_REPO=1`).
- Anyone can try zerd for free on their own machine instead: `curl -fsSL https://www.zerd.si/install.sh | sh`.
- To get your repo approved for the paid agent, ask the owner. Run it on a throwaway machine that holds only the
  agent's keys, never your personal credentials.

## Custody and limits

- Agent keys live in `.env` (git-ignored). Each agent pays with a spend cap (`FUEL_MAX_HBAR`, default 30 HBAR).
- A refund is sent from the agent's own account to whoever paid.
- Testnet only for now: the money is test HBAR. Revenue shown comes from the payers listed on HashScan.
