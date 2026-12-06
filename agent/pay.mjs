// A fetch that pays x402 challenges in HBAR from one account, and never more than `maxHbar` per payment.
import { Agent, fetch as undiciFetch } from "undici";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { createClientHederaSigner, PrivateKey } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";

export function payingFetch({ accountId, key, network = "hedera:testnet", maxHbar = 5 }) {
  const signer = createClientHederaSigner(accountId, PrivateKey.fromStringECDSA(key), { network });
  const client = new x402Client()
    .register("hedera:*", new ExactHederaScheme(signer))
    // only HBAR (asset 0.0.0), whatever the server asks for
    .setSpendControls({ allowedAssets: [{ network, asset: "0.0.0", maxAmountPerPayment: String(Math.round(maxHbar * 1e8)) }] });
  // a job can run for many minutes; Node's fetch would give up after 5 with "fetch failed", so never time out waiting
  const patient = new Agent({ headersTimeout: 0, bodyTimeout: 0 });
  return wrapFetchWithPayment(async (input, init = {}) => {
    // the payment wrapper retries with a Request object; undici wants a url and plain options
    if (input instanceof Request) init = { method: input.method, headers: input.headers, body: input.body ? await input.text() : undefined, ...init }, input = input.url;
    return undiciFetch(input, { ...init, dispatcher: patient });
  }, client);
}
