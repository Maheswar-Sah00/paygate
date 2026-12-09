/**
 * The smallest PayGate seller: one paid route, priced in USD, paid over x402 in USDC or EURC on Base Sepolia,
 * and only in a coin CoinMarketCap says is holding its value right now.
 *
 *   CMC_API_KEY=... MERCHANT_PAY_TO=0x... PORT=4030 npx tsx examples/minimal-seller.ts
 *   curl -i localhost:4030/api/quote          # 402 with the healthy coins in PAYMENT-REQUIRED
 *   curl localhost:4030/.well-known/paygate.json
 */
import "dotenv/config";
import express from "express";
import { createPayGate, DEMO_RAILS } from "../src/index.js";

const pg = await createPayGate({
  merchant: { name: "Minimal Quote API" },
  payTo: process.env.MERCHANT_PAY_TO ?? "0x0000000000000000000000000000000000000001",
  products: [{ method: "GET", path: "/api/quote", priceUsd: 0.005, description: "One inspirational quote" }],
  rails: DEMO_RAILS,
  cmcApiKey: process.env.CMC_API_KEY,
  dataDir: "data/minimal-seller",
});

const app = express();
app.use(express.json(), pg.middleware, pg.router);
app.get("/api/quote", (_req, res) => res.json({ quote: "Get paid in money that holds its value." }));

const port = Number(process.env.PORT ?? 4030);
app.listen(port, () => {
  console.log(`Minimal seller on http://localhost:${port}`);
  pg.start();
});
