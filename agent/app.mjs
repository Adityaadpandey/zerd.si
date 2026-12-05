// The agent as a web service. A customer pays in HBAR over x402, zerd does the work, and every payment in or out
// lands in the ledger. Everything the dashboard shows is worked out from that ledger.
import express from "express";
import { readFileSync } from "node:fs";
import { books, hbar, price, toRetire, totals, usdToTinybar, runCostUsd } from "./ledger.mjs";
import { settlementTx } from "./paywall.mjs";
import { validRepo } from "./jobs.mjs";

/// `paywall` is the x402 middleware (or a pass-through in local dev), `runJob` does the work. Both are injected so
/// the whole paid flow can be tested without Hedera or a model.
export function createApp({ fleet, store, runJob, paywall, fuel, hbarUsd, network = "hedera:testnet", maxJobs = 2, reserveRate = 0.1 }) {
  const app = express();
  app.use(express.json({ limit: "20kb" }));
  let running = 0;

  const view = () => books(store.entries(), { reserveRate });
  const priceOf = (name) => price(view()[name], { reserveRate });
  const agentOf = (name) => fleet.find((a) => a.name === name);

  // Checked BEFORE the paywall, so a customer is never asked to pay for a request that could not run anyway.
  app.post("/a/:name", (req, res, next) => {
    const a = agentOf(req.params.name);
    if (!a) return res.status(404).json({ error: "no such agent" });
    if (store.isRetired(a.name)) return res.status(410).json({ error: `${a.name} was retired because it was losing money`, retired: true });
    if (!validRepo(req.body?.repo)) return res.status(400).json({ error: "send {\"repo\": \"https://github.com/<owner>/<repo>\"}" });
    const n = req.body.issue;
    if (n != null && !(a.kind === "fix" && Number.isInteger(n) && n > 0)) return res.status(400).json({ error: "\"issue\" is a GitHub issue number, and only the fix agent takes one" });
    if (running >= maxJobs) return res.status(503).json({ error: "busy, try again in a minute" });
    next();
  });

  app.use((req, res, next) => paywall(req, res, next));

  app.post("/a/:name", async (req, res) => {
    const a = agentOf(req.params.name);
    const quoted = priceOf(a.name); // what the customer was quoted a moment ago
    running += 1;
    let job;
    try {
      // with a fuel gateway the agent buys its own inference first, paying from its own Hedera account
      const env = fuel ? await fuel.start(a.name) : undefined;
      job = await runJob({ kind: a.kind, repo: req.body.repo, issue: req.body.issue, fuel: env });
    } catch (e) {
      job = { ok: false, reason: String(e.message ?? e) };
    } finally {
      running -= 1;
    }
    // A failed run is a 5xx, and the paywall only settles a payment when the response is a success:
    // the customer does not pay for work zerd could not do.
    if (!job.ok) return res.status(502).json({ error: job.reason });
    // an issue fix is only worth paying for if it ended as a pull request
    if (req.body.issue != null && !job.pr_url) return res.status(502).json({ error: job.pr_error ?? "zerd made no change that fixes the issue" });
    const burned = fuel ? await fuel.finish(a.name) : null; // metered by the gateway, not guessed from the receipt

    res.on("finish", () => {
      const tx = settlementTx(res.getHeader("payment-response")) ?? (paywall.devMode ? "dev" : null);
      if (!tx) return; // no settled payment, no revenue
      store.add({ agent: a.name, kind: "revenue", tinybar: quoted, tx, note: req.body.repo });
      const usd = burned ? burned.usd : runCostUsd(job.receipt);
      store.add({ agent: a.name, kind: "cost", tinybar: usdToTinybar(usd, hbarUsd), usd, ...(burned?.tx ? { tx: burned.tx } : {}), note: burned ? "inference from the fuel tank" : "inference (estimate)" });
      for (const name of toRetire(view())) store.retire(name, "net loss over its recent jobs");
    });
    res.json({ agent: a.name, ens: a.ens, findings: job.summary, receipt: job.receipt, pr_url: job.pr_url, pr_error: job.pr_error, paid_hbar: hbar(quoted) });
  });

  app.get("/api/state", (_req, res) => {
    const all = view();
    res.json({
      network,
      hbar_usd: hbarUsd,
      paywall: paywall.devMode ? "off (local dev)" : "x402",
      fleet: fleet.map((a) => ({ ...a, retired: store.isRetired(a.name), price_hbar: hbar(priceOf(a.name)), books: all[a.name] ?? null })),
      totals: totals(all),
      recent: store.entries().slice(-40).reverse(),
    });
  });

  const page = readFileSync(new URL("./public/index.html", import.meta.url), "utf8");
  app.get("/", (_req, res) => res.type("html").send(page));
  return app;
}
