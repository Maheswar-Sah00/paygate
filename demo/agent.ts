import "dotenv/config";
import { privateKeyToAccount } from "viem/accounts";
import { wrapFetchWithPayment, x402Client, decodePaymentResponseHeader } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm";
import { DEMO_RAILS } from "../src/rails.js";

/**
 * A stock x402 buyer: the agent knows nothing about PayGate. It asks for a forecast every few seconds
 * and pays whatever healthy rail the seller offers. If a payment is refused, it asks again for a fresh offer.
 *
 *   npm run agent -- [count] [seconds-between-calls]
 */
const key = process.env.AGENT_PRIVATE_KEY as `0x${string}` | undefined;
if (!key) {
  console.error("Set AGENT_PRIVATE_KEY (run: npm run wallets) and fund it with Base Sepolia USDC and EURC at https://faucet.circle.com");
  process.exit(1);
}
const base = process.env.PAYGATE_URL ?? `http://localhost:${process.env.PORT ?? 4020}`;
const count = Number(process.argv[2] ?? 20);
const gapMs = Number(process.argv[3] ?? 4) * 1000;
const cities = ["Bengaluru", "Lisbon", "Nairobi", "Osaka", "Toronto", "Lima", "Oslo", "Hanoi"];

const account = privateKeyToAccount(key);
const client = new x402Client()
  .register("eip155:84532", new ExactEvmScheme(account))
  .setSpendControls({ maxAmountPerPayment: "$0.05", allowedAssets: true });
const pay = wrapFetchWithPayment(fetch, client);

console.log(`Agent ${account.address} buying ${count} forecasts from ${base}`);
for (let i = 0; i < count; i++) {
  const city = cities[i % cities.length];
  const url = `${base}/api/forecast?city=${encodeURIComponent(city)}`;
  try {
    // Look at the offer first, the way any x402 client does on a 402: which coins does the seller take?
    const offer = await fetch(url);
    const header = offer.headers.get("PAYMENT-REQUIRED");
    const accepts: Array<{ asset: string; amount: string }> = header ? JSON.parse(Buffer.from(header, "base64").toString("utf8")).accepts ?? [] : [];
    const sym = (asset: string) => DEMO_RAILS.find((r) => r.asset.toLowerCase() === asset.toLowerCase())?.symbol ?? asset.slice(0, 8);
    const listed = accepts.map((a) => `${sym(a.asset)} ${(Number(a.amount) / 1e6).toFixed(4)}`);
    console.log(`  ${city}: 402 offer: ${listed.length ? listed.join(", ") : `none (HTTP ${offer.status})`}`);
    let res = await pay(url);
    if (res.status === 402) {
      console.log(`  ${city}: payment refused, asking for a fresh offer`);
      res = await pay(url);
    }
    const receipt = res.headers.get("PAYMENT-RESPONSE");
    const tx = receipt ? decodePaymentResponseHeader(receipt).transaction : "";
    const paidIn = accepts.length ? sym(accepts[0].asset) : "";
    console.log(`  ${city}: HTTP ${res.status}${tx ? `  paid in ${paidIn}  tx ${tx}` : ""}`);
  } catch (err) {
    console.log(`  ${city}: ${(err as Error).message}`);
  }
  await new Promise((r) => setTimeout(r, gapMs));
}
