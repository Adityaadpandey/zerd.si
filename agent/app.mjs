// The agent as a web service. A customer pays in HBAR over x402, zerd does the work, and every payment in or out
// lands in the ledger. Everything the dashboard shows is worked out from that ledger.
import express from "express";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { uaidFor } from "./uaid.mjs";
import { books, hbar, price, toRetire, totals, usdToTinybar, runCostUsd } from "./ledger.mjs";
import { randomUUID } from "node:crypto";
import { payerOf, settlementTx } from "./paywall.mjs";
import { validRepo, validScope } from "./jobs.mjs";

/// `paywall` is the x402 middleware (or a pass-through in local dev), `runJob` does the work. Both are injected so
/// the whole paid flow can be tested without Hedera or a model.
export function createApp({ allowRepos, fleet, store, runJob, paywall, fuel, refund, whoIs, ledgerTopicId, notify = async () => {}, preview, fallbackCost, hbarUsd, network = "hedera:testnet", maxJobs = 2, reserveRate = 0.1 }) {
  const app = express();
  app.use(express.json({ limit: "20kb" }));
  let running = 0;

  const view = () => books(store.entries(), { reserveRate });
  const priceOf = (name) => price(view()[name], { reserveRate, ...(fallbackCost ? { fallbackCost } : {}) });
  const agentOf = (name) => fleet.find((a) => a.name === name);

  // Checked BEFORE the paywall, so a customer is never asked to pay for a request that could not run anyway.
  app.post("/a/:name", (req, res, next) => {
    const a = agentOf(req.params.name);
    if (!a) return res.status(404).json({ error: "no such agent" });
    if (store.isRetired(a.name)) return res.status(410).json({ error: `${a.name} was retired because it was losing money`, retired: true });
    if (!validRepo(req.body?.repo)) return res.status(400).json({ error: "send {\"repo\": \"https://github.com/<owner>/<repo>\"}" });
    // A hired agent runs the repo's own install and test commands, which is code the customer chose. So on a shared
    // server only repos on the approved list are accepted (before any payment). Example: ALLOWED_REPOS=a/b,c/d
    if (allowRepos && !allowRepos.includes(req.body.repo.replace(/^https:\/\/github\.com\//, "").replace(/(\.git)?\/?$/, "").toLowerCase()))
      return res.status(403).json({ error: "this server only works on approved repos. Ask the owner to add yours, or try zerd on your own machine: curl -fsSL https://www.zerd.si/install.sh | sh" });
    if (req.body.scope != null && !validScope(req.body.scope)) return res.status(400).json({ error: "\"scope\" is a folder inside the repo, like src/auth" });
    const n = req.body.issue;
    if (n != null && !(a.kind === "fix" && Number.isInteger(n) && n > 0)) return res.status(400).json({ error: "\"issue\" is a GitHub issue number, and only the fix agent takes one" });
    if (running >= maxJobs) return res.status(503).json({ error: "busy, try again in a minute" });
    next();
  });

  app.use((req, res, next) => paywall(req, res, next));

  // A job can take many minutes, but Hedera lets a signed payment live for about three. So the customer pays at the
  // start (the response below is released only once the payment has settled), the work runs in the background, and
  // a job that fails is refunded. The customer follows it at GET /jobs/<id>.
  const jobs = new Map();
  const jobView = (j) => ({
    job_id: j.id, status: j.status, agent: j.agent, ens: j.ens, repo: j.repo, issue: j.issue, paid_hbar: hbar(j.quoted), paid_tx: j.paid_tx ?? null,
    ...(j.status === "running" ? {} : { attack: j.attack ?? null, preview_url: j.preview_url ?? null, findings: j.findings, pr_url: j.pr_url, error: j.error, receipt: j.receipt, refund_tx: j.refund_tx ?? null, refunded_hbar: j.refund_tx || j.refunded ? hbar(j.quoted) : 0 }),
  });

  app.post("/a/:name", (req, res) => {
    const a = agentOf(req.params.name);
    const job = { id: randomUUID().slice(0, 8), agent: a.name, ens: a.ens, kind: a.kind, repo: req.body.repo, scope: req.body.scope, issue: req.body.issue, quoted: priceOf(a.name), status: "running" };
    running += 1; // held from now until the job ends, so the busy check counts paid work
    jobs.set(job.id, job);
    res.on("finish", () => {
      const header = res.getHeader("payment-response");
      const tx = settlementTx(header) ?? (paywall.devMode ? "dev" : null);
      if (!tx) { running -= 1; jobs.delete(job.id); return; } // the payment never settled: nothing runs
      job.paid_tx = tx;
      job.payer = payerOf(header);
      store.add({ agent: a.name, kind: "revenue", tinybar: job.quoted, tx, note: job.repo });
      notify(`:money_with_wings: *${a.ens}* was hired for ${job.repo}${job.issue ? ` #${job.issue}` : ""} and paid ${hbar(job.quoted)} HBAR (tx ${tx})`);
      work(a, job).catch((e) => { job.status = "failed"; job.error = String(e.message ?? e); }).finally(() => { running -= 1; });
    });
    res.status(202).json({ job_id: job.id, status_url: `/jobs/${job.id}`, agent: a.name, ens: a.ens, price_hbar: hbar(job.quoted) });
  });

  app.get("/jobs/:id", (req, res) => {
    const j = jobs.get(req.params.id);
    return j ? res.json(jobView(j)) : res.status(404).json({ error: "no such job" });
  });

  async function work(a, job) {
    const t0 = Date.now();
    let r;
    try {
      // with a fuel gateway the agent buys its own inference first, paying from its own Hedera account
      const env = fuel ? await fuel.start(a.name) : undefined;
      r = await runJob({ kind: a.kind, repo: job.repo, scope: job.scope, issue: job.issue, fuel: env });
    } catch (e) {
      r = { ok: false, reason: String(e.message ?? e) };
    }
    // keep every job's receipt and outcome on disk: it is the audit trail, and it is how a failed PR gets diagnosed
    try {
      mkdirSync(`${store.dir}/receipts`, { recursive: true });
      writeFileSync(`${store.dir}/receipts/${a.name}-${job.id}.json`, JSON.stringify({ repo: job.repo, issue: job.issue, paid_tx: job.paid_tx, ok: r.ok, reason: r.reason, pr_url: r.pr_url, pr_error: r.pr_error, receipt: r.receipt }, null, 2));
    } catch {}
    console.log(`job ${a.name} ${job.repo}${job.issue ? " #" + job.issue : ""}: ${r.ok ? "ok" : "failed (" + r.reason + ")"}${r.pr_url ? " -> " + r.pr_url : ""}${r.pr_error ? " [pr error: " + r.pr_error + "]" : ""} in ${Math.round((Date.now() - t0) / 1000)}s`);

    const failed = !r.ok ? r.reason : job.issue != null && !r.pr_url ? (r.pr_error ?? "zerd made no change that fixes the issue") : null;
    const burned = fuel ? await fuel.finish(a.name).catch(() => null) : null; // metered by the gateway, not guessed from the receipt
    const usd = burned ? burned.usd : failed ? 0 : runCostUsd(r.receipt);
    if (usd > 0 || !failed) {
      store.add({ agent: a.name, kind: "cost", tinybar: usdToTinybar(usd, hbarUsd), usd, ...(burned?.tx ? { tx: burned.tx } : {}), note: failed ? "inference on a job that failed" : burned ? "inference from the fuel tank" : "inference (estimate)" });
    }
    if (failed) {
      // the customer paid up front, so a failed job is refunded in full from the agent's own account
      job.error = failed;
      if (job.paid_tx === "dev") { store.add({ agent: a.name, kind: "refund", tinybar: job.quoted, tx: "dev", note: failed }); job.refunded = true; }
      else if (refund && job.payer) {
        const tx = await refund({ agent: a.name, to: job.payer, tinybar: job.quoted }).catch((e) => { job.error = `${failed} (refund failed: ${e.message})`; return null; });
        if (tx) { store.add({ agent: a.name, kind: "refund", tinybar: job.quoted, tx, note: failed }); job.refund_tx = tx; }
      }
    } else {
      job.findings = r.summary; job.pr_url = r.pr_url; job.receipt = r.receipt; job.attack = r.attack ?? null;
    }
    job.status = failed ? "failed" : "done";
    notify(failed
      ? `:x: *${a.ens}* could not finish ${job.repo}${job.issue ? ` #${job.issue}` : ""}: ${failed}. ${job.refund_tx || job.refunded ? `Refunded ${hbar(job.quoted)} HBAR.` : ""}`
      : `:white_check_mark: *${a.ens}* finished ${job.repo}${job.issue ? ` #${job.issue}` : ""}${r.pr_url ? `: ${r.pr_url}` : ""}${r.attack?.ran ? `\nAdversarial reviewer: ${r.attack.verdict === "holds" ? "the fix holds" : "the fix does NOT hold"}. ${r.attack.conclusion}` : ""}`);
    // the preview takes a few minutes to build, so it is announced when ready instead of holding the job open
    if (!failed && r.pr_url && preview) preview({ branch: r.pr_branch, number: r.pr_number, repo: job.repo }).then((url) => { if (url) { job.preview_url = url; notify(`:eyes: Live preview of the change: ${url}`); } }).catch(() => {});
    for (const name of toRetire(view())) store.retire(name, "net loss over its recent jobs");
  }

  app.get("/api/state", (_req, res) => {
    const all = view();
    res.json({
      network,
      hbar_usd: hbarUsd,
      paywall: paywall.devMode ? "off (local dev)" : "x402",
      ledger_topic: ledgerTopicId ?? null,
      fleet: fleet.map((a) => ({ ...a, retired: store.isRetired(a.name), price_hbar: hbar(priceOf(a.name)), books: all[a.name] ?? null })),
      totals: totals(all),
      recent: store.entries().slice(-40).reverse(),
    });
  });

  // Each agent's identity read live from ENS, so the name on screen is the one the chain resolves.
  // Example: GET /api/ens -> [{agent: "fix", name: "fix.zerdsi.eth", address: "0xAb..", context: "...", endpoint: "..."}]
  app.get("/api/ens", async (_req, res) => {
    if (!whoIs) return res.status(501).json({ error: "ENS lookup is not set up" });
    res.json(await Promise.all(fleet.map(async (a) => ({ agent: a.name, ...(await whoIs(a.ens).catch((e) => ({ name: a.ens, address: null, error: e.message }))) }))));
  });

  // How other agents find and hire these two: id, ENS name, what each does and what it costs right now.
  // Example: GET /.well-known/agent.json -> {agents: [{name: "fix", uaid: "uaid:aid:...", ens: "fix.zerdsi.eth", price_hbar: 6.2, endpoint: "/a/fix"}]}
  const SKILLS = { fix: [4], audit: [4, 13] }; // HCS-14 skill numbers: 4 code generation, 13 security monitoring
  app.get("/.well-known/agent.json", (_req, res) => res.json({
    network, payment: "x402",
    agents: fleet.filter((a) => !store.isRetired(a.name)).map((a) => ({
      name: a.name, ens: a.ens, description: a.description, price_hbar: hbar(priceOf(a.name)), endpoint: `/a/${a.name}`, pay_to: a.payTo,
      uaid: uaidFor({ name: a.name, network, account: a.payTo, skills: SKILLS[a.kind] ?? [] }),
    })),
  }));

  const page = readFileSync(new URL("./public/index.html", import.meta.url), "utf8");
  app.get("/", (_req, res) => res.type("html").send(page));
  return app;
}
