// The fuel gateway: sells inference for HBAR. It is our own service (the one third-party seller we could find on
// Hedera does not exist yet), so the README says so plainly. What it proves is the loop: the agent earns HBAR,
// then spends HBAR over x402 on the thing that powers it, and both sides are real transactions.
//
// 1. POST /a/fuel (x402, pays the tank price in HBAR)  ->  {token, credit_usd}
// 2. zerd points BASE_URL at /v1 and uses the token as its API_KEY; the gateway forwards to the real model
//    provider and subtracts what each call cost from the tank.
// 3. GET /balance tells the agent how much is left and how much it has burned.
import express from "express";
import { randomBytes } from "node:crypto";

/// Dollars for one call, from the token counts the provider reports.
/// Example: 10_000 in + 1_000 out at $0.30 / $1.20 per million = $0.0042.
export const callUsd = (inTok, outTok, { inPerM = 0.3, outPerM = 1.2 } = {}) => (inTok * inPerM + outTok * outPerM) / 1e6;

/// Last token counts in a response body, JSON or a stream of SSE lines. Providers repeat usage, so the last one wins.
export function usageOf(text) {
  const last = (re) => [...text.matchAll(re)].at(-1)?.[1];
  const i = last(/"prompt_tokens"\s*:\s*(\d+)/g), o = last(/"completion_tokens"\s*:\s*(\d+)/g);
  return i == null && o == null ? null : { inTok: Number(i ?? 0), outTok: Number(o ?? 0) };
}

export function createFuel({ upstreamUrl, upstreamKey, tankUsd, rates, paywall = (_q, _r, next) => next(), fetchImpl = fetch }) {
  const tanks = new Map(); // token -> {credit, spent}, in dollars
  const app = express();
  app.use(express.json({ limit: "20mb" }));
  app.use(paywall);

  // only reached after the x402 payment cleared (or in local tests)
  app.post("/a/fuel", (_req, res) => {
    const token = "fuel_" + randomBytes(16).toString("hex");
    tanks.set(token, { credit: tankUsd, spent: 0 });
    res.json({ token, credit_usd: tankUsd });
  });

  const tankOf = (req) => tanks.get((req.headers.authorization ?? "").replace(/^Bearer /, ""));

  app.get("/balance", (req, res) => {
    const t = tankOf(req);
    if (!t) return res.status(401).json({ error: "unknown fuel token" });
    res.json({ credit_usd: t.credit, spent_usd: t.spent });
  });

  app.all("/v1/*path", async (req, res) => {
    const t = tankOf(req);
    if (!t) return res.status(401).json({ error: "unknown fuel token" });
    if (t.credit <= 0) return res.status(402).json({ error: "the tank is empty: buy more fuel" });
    const body = { ...req.body };
    if (body.stream) body.stream_options = { ...body.stream_options, include_usage: true }; // so a stream reports its cost
    const path = req.path.replace(/^\/v1/, "");
    const up = await fetchImpl(upstreamUrl + path, {
      method: req.method,
      headers: { "content-type": "application/json", authorization: `Bearer ${upstreamKey}` },
      body: req.method === "GET" ? undefined : JSON.stringify(body),
    }).catch(() => null);
    if (!up) return res.status(502).json({ error: "the model provider did not answer" });
    res.status(up.status).set("content-type", up.headers.get("content-type") ?? "application/json");
    let text = "";
    for await (const chunk of up.body) { text += Buffer.from(chunk).toString("utf8"); res.write(chunk); }
    res.end();
    // a reply with no usage still costs something, so a tank can never be drained for free
    const u = usageOf(text);
    const usd = u ? callUsd(u.inTok, u.outTok, rates) : 0.001;
    t.credit -= usd; t.spent += usd;
  });

  return app;
}
