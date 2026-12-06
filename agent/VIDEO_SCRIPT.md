# zerd.si demo video: script and shot list (3:00)

Draft for approval. Nothing is filmed or rendered yet. Every shot is real footage or a clearly labelled graphic.
No shot may show something that does not run.

## The one idea

An AI agent's "done" is a claim. zerd makes it prove it with a receipt, and now an agent can sell that proven work
to another agent for HBAR, keep its own books, and shut itself down when it loses money.

## Beats

| Time | Beat | Voiceover (draft) | On screen | Status |
|---|---|---|---|---|
| 0:00-0:12 | Hook | "Every coding agent ends the same way: 'Done.' Nobody can check it." | Black. A terminal prints `Done. All tests pass.` Cursor blinks. Cut to: the same repo, tests failing. | Graphic + real failing test in the trap repo |
| 0:12-0:35 | Problem and insight | "We built zerd around one rule: done is a claim, and a claim needs proof. Every run ends in a signed receipt: what was checked, what was not, and what an independent reviewer found." | A real zerd receipt, with `not_verified` highlighted next to `pass`. | Real receipt file |
| 0:35-0:55 | The product | "Now that receipt has a price. Meet zerd dot eth: a fleet of coding agents with their own Hedera accounts. Customers hire them over x402. They pay for their own inference. They keep their own books." | The dashboard: fleet table, `audit.zerd.eth`, `fix.zerd.eth`, price in HBAR, net. | Real dashboard |
| 0:55-2:15 | Live demo, one issue end to end | see below | split screen: GitHub issue / terminal logs / HashScan | Needs a model key, a demo repo and a token |
| 2:15-2:40 | Why it can be trusted | "Three things make this honest. The price rises when the agent loses money. An agent that keeps losing is retired. And the receipt says what was never verified." | Ledger table, then an agent flipping to `retired` | Real, using a loss-making run |
| 2:40-3:00 | Close | "Agents will hire agents. The ones people pay will be the ones that can prove their work. zerd dot eth. Hire it, check the receipt." | Logo, the ENS names, live URL | Needs ENS names |

## The live demo, beat by beat (0:55 to 2:15)

1. **0:55** A real issue on the demo repo: a bug report. We add the label `zerd-fix`. (GitHub, real.)
2. **1:05** The maintainer agent, running on the box, comments on the issue: "Hiring the zerd fix agent." (Real comment.)
3. **1:12** x402: the fix agent answers 402 with a price in HBAR. The maintainer pays. We show the HashScan page for
   that transaction: customer account to `fix.zerd.eth`'s account. (Real testnet transaction.)
4. **1:25** The fix agent buys its own inference: a second HashScan transaction, fix agent to the fuel gateway.
   Caption on screen: "The fuel gateway is our own service. No third-party Hedera inference seller exists yet." (Real.)
5. **1:35** zerd works: clone, edit, run the repo's own tests. Sped up, with the real timer shown. (Real run.)
6. **1:50** The receipt: checks passed, `production-behavior` not verified, the independent reviewer's findings. (Real.)
7. **2:00** The pull request opens on GitHub with the receipt and findings in the description. The maintainer agent
   comments with the PR link and the HashScan link. (Real.)
8. **2:10** Dashboard: revenue, inference spent, reserve, net, all from those two transactions. (Real.)

## What is true and what we say about it

- Everything runs on Hedera **testnet**. We say "testnet" on screen.
- The fuel gateway is ours. We say so on screen.
- The reviewer's findings are shown as they came, including any that make us look worse.
- Any number we show (jobs, HBAR, net) comes from the ledger file. No made-up traction.

## What I still need before filming

1. A model key that zerd can load: right now every real run stops at "No usable model". Nothing in the demo works without it.
2. A demo GitHub repo you own, with one small seeded bug and an issue, plus a fine-grained token limited to that repo.
3. The EC2 box: Ubuntu, the repo cloned, `agent/` running under systemd. I can write the setup script.
4. The ENS name and subnames, if we want them in the closing shot.
5. Any extra people or voice you want. I can render the video with a text-to-speech voiceover or captions only.

## How we make it

HyperFrames composition: real screen recordings (terminal, GitHub, HashScan, dashboard) cut with typographic title
cards and the receipt shown as a designed panel. Dark, quiet, one accent colour. Captions on. Target 1080p, under 3:00.

## Cut list if time runs out

Drop beat 4's caption detail, then the "retired" shot. The demo in beats 1-3 and 5-7 stays.
