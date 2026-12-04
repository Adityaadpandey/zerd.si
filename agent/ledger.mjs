// The agent's books. Every payment in or out is one line, and everything else (price, margin, who gets retired)
// is worked out from those lines, so the numbers on the dashboard can always be traced back to transactions.
//
// Amounts are tinybars (1 HBAR = 100,000,000 tinybars), the unit Hedera and x402 use.
//   {t, agent: "audit", kind: "revenue", tinybar: 200000000, tx: "0.0.123@169..."}   a customer paid 2 HBAR
//   {t, agent: "audit", kind: "cost",    tinybar:  30000000, usd: 0.06, tx: "..."}  the agent bought inference
//   {t, agent: "audit", kind: "refund",  tinybar: 200000000, tx: "..."}              a customer got money back

export const HBAR = 100_000_000;
export const hbar = (tinybar) => tinybar / HBAR;
export const toTinybar = (h) => Math.round(h * HBAR);

/// Dollars to tinybars at a given HBAR price. Example: $0.06 at $0.20/HBAR -> 0.3 HBAR -> 30,000,000.
export const usdToTinybar = (usd, hbarUsd) => Math.round((usd / hbarUsd) * HBAR);

/// What zerd's run cost, in dollars. Prefers the receipt's own figure; otherwise prices the tokens it reports.
/// Example: 100k prompt + 10k completion tokens at $0.30 / $1.20 per million -> $0.042.
export function runCostUsd(receipt, price = { input: 0.3, output: 1.2 }) {
  if (typeof receipt?.cost_usd === "number") return receipt.cost_usd;
  const t = receipt?.tokens ?? {};
  return ((t.prompt ?? 0) * price.input + (t.completion ?? 0) * price.output) / 1e6;
}

/// Totals per agent, from the raw lines. `reserveRate` is the share of every sale held back for refunds and disputes.
/// Example: 3 sales of 2 HBAR and 0.9 HBAR of inference -> revenue 6, cost 0.9, reserve 0.6, net 4.5.
export function books(entries, { reserveRate = 0.1 } = {}) {
  const out = {};
  for (const e of entries) {
    const a = (out[e.agent] ??= { agent: e.agent, jobs: 0, revenue: 0, cost: 0, refunds: 0 });
    if (e.kind === "revenue") { a.revenue += e.tinybar; a.jobs += 1; }
    else if (e.kind === "cost") a.cost += e.tinybar;
    else if (e.kind === "refund") a.refunds += e.tinybar;
  }
  for (const a of Object.values(out)) {
    // the reserve is money we do not count as profit yet; refunds are paid out of it first
    a.reserve = Math.max(0, Math.round(a.revenue * reserveRate) - a.refunds);
    a.net = a.revenue - a.cost - a.refunds - a.reserve;
  }
  return out;
}

/// The price to quote next. Covers the average cost of a job plus the reserve plus a margin, and charges more
/// when the agent is losing money. Always stays between `floor` and `cap`.
/// Example: avg cost 0.3 HBAR, reserve 10%, margin 50% -> 0.3 * 1.5 / 0.9 = 0.5 HBAR.
export function price(b, { reserveRate = 0.1, margin = 0.5, floor = toTinybar(0.5), cap = toTinybar(50), fallbackCost = toTinybar(0.5) } = {}) {
  const avgCost = b && b.jobs > 0 && b.cost > 0 ? b.cost / b.jobs : fallbackCost;
  const m = margin + (b && b.net < 0 ? 0.25 : 0);
  const p = Math.round((avgCost * (1 + m)) / (1 - reserveRate));
  return Math.min(cap, Math.max(floor, p));
}

/// Which agents should be shut down. A sub-agent that has lost money over at least `minJobs` jobs is retired:
/// better a smaller fleet that pays its way than a bigger one that does not.
/// Example: audit has 5 jobs and net -0.4 HBAR -> ["audit"]; fix has 1 job and net -0.2 -> kept, too early to judge.
export function toRetire(allBooks, { minJobs = 3 } = {}) {
  return Object.values(allBooks).filter((b) => b.jobs >= minJobs && b.net < 0).map((b) => b.agent);
}

/// The whole fleet in one number set, for the dashboard.
export function totals(allBooks) {
  const sum = (k) => Object.values(allBooks).reduce((s, b) => s + b[k], 0);
  return { jobs: sum("jobs"), revenue: sum("revenue"), cost: sum("cost"), refunds: sum("refunds"), reserve: sum("reserve"), net: sum("net") };
}
