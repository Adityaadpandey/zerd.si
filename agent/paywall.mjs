// The x402 paywall: a customer's request gets a 402 with a price in HBAR, pays on Hedera through a facilitator,
// and only then reaches the job. Prices are functions, so the agent can re-price every request without a restart.
//
// Example: POST /a/audit with no payment -> 402 {price: "83333333" tinybars of asset 0.0.0, payTo: "0.0.1234"}.
// The customer's x402 client signs a transfer, retries, and the facilitator settles it on Hedera.
export async function buildPaywall({ fleet, priceOf, facilitatorUrl, network }) {
  const { paymentMiddleware, x402ResourceServer } = await import("@x402/express");
  const { HTTPFacilitatorClient } = await import("@x402/core/server");
  const { ExactHederaScheme } = await import("@x402/hedera/exact/server");
  const server = new x402ResourceServer(new HTTPFacilitatorClient({ url: facilitatorUrl })).register(network, new ExactHederaScheme());
  const routes = {};
  for (const a of fleet) {
    routes[`POST /a/${a.name}`] = {
      accepts: { scheme: "exact", network, payTo: a.payTo, price: () => ({ amount: String(priceOf(a.name)), asset: "0.0.0" }) },
      description: a.description,
      mimeType: "application/json",
    };
  }
  return paymentMiddleware(routes, server);
}

/// The transaction id from the settlement header the paywall adds to a paid response.
/// Example: header base64 of {"success":true,"transaction":"0.0.9000@1755500000.000000000"} -> that transaction string.
export function settlementTx(headerValue) {
  try {
    const s = JSON.parse(Buffer.from(String(headerValue), "base64").toString("utf8"));
    return s.success ? (s.transaction ?? null) : null;
  } catch {
    return null;
  }
}

/// Who paid, from the same settlement header: where a refund goes if the job fails.
export function payerOf(headerValue) {
  try {
    const s = JSON.parse(Buffer.from(String(headerValue), "base64").toString("utf8"));
    return s.success ? (s.payer ?? null) : null;
  } catch {
    return null;
  }
}
