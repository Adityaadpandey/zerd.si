// The agent's side of the fuel loop: keep one tank per sub-agent, buy a new one over x402 when it runs low,
// and say how much inference a job burned so the books can show it.
import { settlementTx } from "./paywall.mjs";

/// `payFor(agent)` returns a paying fetch for that agent's own account, so the agent pays from what it earned.
export function fuelTanks({ fuelUrl, payFor, minUsd = 0.05 }) {
  const tanks = new Map(); // agent -> {token, tx, seen}
  const call = (path, token) => fetch(fuelUrl + path, { headers: { authorization: `Bearer ${token}` } }).then((r) => (r.ok ? r.json() : null)).catch(() => null);

  async function buy(agent) {
    const res = await payFor(agent)(`${fuelUrl}/a/fuel`, { method: "POST" });
    if (!res.ok) throw new Error(`could not buy fuel (${res.status})`);
    const t = { token: (await res.json()).token, tx: settlementTx(res.headers.get("payment-response")), seen: 0 };
    tanks.set(agent, t);
    return t;
  }

  return {
    /// env for zerd: its API_KEY is the tank token and its BASE_URL is the gateway
    async start(agent) {
      let t = tanks.get(agent);
      const bal = t && (await call("/balance", t.token));
      if (!bal || bal.credit_usd < minUsd) t = await buy(agent);
      return { API_KEY: t.token, BASE_URL: `${fuelUrl}/v1` };
    },
    /// dollars burned since the last call, and the transaction that bought the tank they came from
    async finish(agent) {
      const t = tanks.get(agent);
      const bal = t && (await call("/balance", t.token));
      if (!bal) return null;
      const usd = bal.spent_usd - t.seen;
      t.seen = bal.spent_usd;
      return { usd, tx: t.tx };
    },
  };
}
