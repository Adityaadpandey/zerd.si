// A fetch that pays x402 challenges in HBAR from one account, and never more than `maxHbar` per payment.
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { createClientHederaSigner, PrivateKey } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";

export function payingFetch({ accountId, key, network = "hedera:testnet", maxHbar = 5 }) {
  const signer = createClientHederaSigner(accountId, PrivateKey.fromStringECDSA(key), { network });
  const client = new x402Client()
    .register("hedera:*", new ExactHederaScheme(signer))
    // only HBAR (asset 0.0.0), whatever the server asks for
    .setSpendControls({ allowedAssets: [{ network, asset: "0.0.0", maxAmountPerPayment: String(Math.round(maxHbar * 1e8)) }] });
  return wrapFetchWithPayment(fetch, client);
}
