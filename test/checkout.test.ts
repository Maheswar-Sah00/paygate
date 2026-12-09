import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { x402ResourceServer } from "@x402/express";
import { decodePaymentRequiredHeader } from "@x402/core/http";
import { wrapFetchWithPayment, x402Client, x402HTTPClient } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm";
import { createCheckout } from "../src/checkout.js";
import { HealthEngine, type Sample } from "../src/health.js";
import { Ledger } from "../src/ledger.js";
import { BASE_SEPOLIA, DEMO_RAILS, type VerifiedRail } from "../src/rails.js";

// A stand-in facilitator: accepts every well-formed payment, so the test exercises PayGate, not the chain.
const settled: string[] = [];
const fakeFacilitator = {
  getSupported: async () => ({ kinds: [{ x402Version: 2, scheme: "exact", network: BASE_SEPOLIA }], extensions: [], signers: {} }),
  verify: async (p: { payload: Record<string, unknown> }) => ({ isValid: true, payer: String((p.payload as { authorization?: { from?: string } }).authorization?.from ?? "0x0") }),
  settle: async (_p: unknown, req: { asset: string; network: string }) => {
    settled.push(req.asset);
    return { success: true, transaction: `0xtest${settled.length}`, network: req.network, payer: "0xbuyer" };
  },
};

const rails: VerifiedRail[] = DEMO_RAILS.map((r, i) => ({ ...r, cmcId: [3408, 20641][i], identity: null, verified: true, verifyReason: "test", verifyCall: null }));
const [usdc, eurc] = rails;
const engine = new HealthEngine(rails);
const ledger = new Ledger();
const now = () => new Date().toISOString();
const sample = (price: number, extra: Partial<Sample> = {}): Sample => ({ at: now(), price, volume24h: 1e9, marketCap: 1e10, pctChange1h: 0, lastUpdated: now(), source: "live", ...extra });

let server: Server;
let url: string;
const account = privateKeyToAccount(generatePrivateKey());
const client = new x402Client().register("eip155:*", new ExactEvmScheme(account)).setSpendControls({ allowedAssets: true });
const paidFetch = wrapFetchWithPayment(fetch, client);

before(async () => {
  engine.ingest(usdc.id, sample(1.0));
  engine.ingest(eurc.id, sample(1.0863));
  const { middleware } = createCheckout({
    rails,
    engine,
    ledger,
    payTo: "0x1111111111111111111111111111111111111111",
    products: [{ method: "GET", path: "/api/forecast", priceUsd: 0.01, description: "test" }],
    resourceServer: new x402ResourceServer(fakeFacilitator as never),
  });
  const app = express();
  app.use(middleware);
  app.get("/api/forecast", (_req, res) => void res.json({ ok: true }));
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/forecast`;
});
after(() => server.close());

async function offer() {
  const res = await fetch(url);
  assert.equal(res.status, 402);
  return decodePaymentRequiredHeader(res.headers.get("payment-required")!);
}

test("a healthy checkout offers both rails, EURC priced from CMC", async () => {
  const pr = await offer();
  const byAsset = Object.fromEntries(pr.accepts.map((a) => [a.asset, a.amount]));
  assert.equal(byAsset[usdc.asset], "10000");
  assert.equal(byAsset[eurc.asset], "9206");
});

test("a stock x402 client pays and gets the forecast", async () => {
  const res = await paidFetch(url);
  assert.equal(res.status, 200);
  assert.ok(ledger.entries.some((e) => e.type === "payment_settled"));
});

test("pulling USDC removes it from the very next offer", async () => {
  engine.ingest(usdc.id, sample(0.91));
  const pr = await offer();
  assert.deepEqual(pr.accepts.map((a) => a.asset), [eurc.asset]);
  const res = await paidFetch(url);
  assert.equal(res.status, 200, "the buyer still completes the sale, in EURC");
  assert.equal(settled.at(-1), eurc.asset);
});

test("a USDC payment signed before the pull is refused, not settled", async () => {
  engine.pause(usdc.id, "test", "reset");
  for (let i = 0; i < 3; i++) engine.ingest(usdc.id, sample(1.0));
  engine.restore(usdc.id, "Priya");

  const first = await fetch(url);
  const http = new x402HTTPClient(client);
  const pr = http.getPaymentRequiredResponse((n) => first.headers.get(n), undefined);
  const usdcOnly = { ...pr, accepts: pr.accepts.filter((a) => a.asset === usdc.asset) };
  const payload = await client.createPaymentPayload(usdcOnly);
  const headers = http.encodePaymentSignatureHeader(payload);

  engine.ingest(usdc.id, sample(0.93));
  const before = settled.length;
  const res = await fetch(url, { headers });
  assert.equal(res.status, 402, "buyer is sent a fresh offer");
  assert.equal(settled.length, before, "nothing settled in the broken coin");
  assert.ok(ledger.entries.some((e) => e.type === "payment_refused" && e.railId === usdc.id));
});

test("with every rail pulled the seller declines the sale", async () => {
  engine.ingest(eurc.id, sample(1.0863, { volume24h: 10 }));
  const res = await fetch(url);
  assert.equal(res.status, 503);
});
