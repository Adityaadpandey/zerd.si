import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createFuel, callUsd, usageOf } from "./fuel.mjs";
import { fuelTanks } from "./fuel-client.mjs";

// a stand-in model provider that always answers with a fixed usage
const upstream = express().use(express.json()).post("/chat/completions", (_q, r) => r.json({ choices: [], usage: { prompt_tokens: 10_000, completion_tokens: 1_000 } })).listen(0);
const up = `http://127.0.0.1:${upstream.address().port}`;
const boot = (tankUsd = 0.1) => { const s = createFuel({ upstreamUrl: up, upstreamKey: "k", tankUsd }).listen(0); return { s, url: `http://127.0.0.1:${s.address().port}` }; };
const chat = (url, token) => fetch(url + "/v1/chat/completions", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "{}" });

test("cost is read from the provider's token counts, from JSON or from the last SSE chunk", () => {
  assert.equal(callUsd(10_000, 1_000), 0.0042);
  assert.deepEqual(usageOf('data: {"usage":{"prompt_tokens":5,"completion_tokens":1}}\n\ndata: {"usage":{"prompt_tokens":7,"completion_tokens":2}}'), { inTok: 7, outTok: 2 });
  assert.equal(usageOf("no numbers here"), null);
});

test("a tank is bought, drained call by call, and refuses once empty", async () => {
  const { s, url } = boot(0.005); // enough for exactly two $0.0042 calls
  const tank = await (await fetch(url + "/a/fuel", { method: "POST" })).json();
  assert.equal((await chat(url, tank.token)).status, 200);
  assert.equal((await chat(url, tank.token)).status, 200);
  assert.equal((await chat(url, tank.token)).status, 402);
  const bal = await (await fetch(url + "/balance", { headers: { authorization: `Bearer ${tank.token}` } })).json();
  assert.ok(Math.abs(bal.spent_usd - 0.0084) < 1e-9);
  s.close();
});

test("no token, no model", async () => {
  const { s, url } = boot();
  assert.equal((await chat(url, "fuel_nope")).status, 401);
  s.close();
});

test("the agent's tank client buys once, reuses the tank, and reports what each job burned", async () => {
  const { s, url } = boot(0.1);
  let buys = 0;
  // the real client pays x402; here the "payment" is a plain POST and the settlement header is faked
  const payFor = () => async (u, init) => { buys++; const r = await fetch(u, init); return new Response(await r.text(), { status: r.status, headers: { "payment-response": Buffer.from(JSON.stringify({ success: true, transaction: "0.0.9@1.2" })).toString("base64") } }); };
  const tanks = fuelTanks({ fuelUrl: url, payFor });
  const env = await tanks.start("audit");
  await chat(url, env.API_KEY);
  const used = await tanks.finish("audit");
  assert.ok(Math.abs(used.usd - 0.0042) < 1e-9);
  assert.equal(used.tx, "0.0.9@1.2");
  await tanks.start("audit");
  assert.equal(buys, 1); // still plenty in the tank
  s.close();
});

test.after(() => upstream.close());
