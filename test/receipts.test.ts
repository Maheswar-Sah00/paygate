import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_POLICY, HealthEngine } from "../src/health.js";
import { Ledger } from "../src/ledger.js";
import { Receipts } from "../src/receipts.js";
import type { VerifiedRail } from "../src/rails.js";

const rail = { id: "usdc", symbol: "USDC", kind: "usd-stable", network: "eip155:84532", asset: "0xabc", cmcId: 3408, decimals: 6 } as unknown as VerifiedRail;

test("every settled payment gets a signed receipt carrying the CMC evidence", () => {
  const engine = new HealthEngine([rail], DEFAULT_POLICY);
  const at = "2026-12-09T00:00:00Z";
  engine.ingest(
    "usdc",
    {
      at,
      price: 1.0001,
      volume24h: 5e9,
      marketCap: 6e10,
      pctChange1h: 0.01,
      lastUpdated: at,
      source: "live",
      evidence: { endpoint: "/v3/cryptocurrency/quotes/latest", cmcTimestamp: at },
      dex: { price: 1.0, high24h: 1.001, low24h: 0.999, liquidityUsd: 1.5e8, pricedAt: at, platform: "base", address: "0xabc" },
    },
    new Date(at),
  );
  const ledger = new Ledger();
  const receipts = new Receipts("k");
  receipts.follow(ledger, engine, [rail]);
  ledger.add("payment_settled", "Paid 0.01 USDC", { railId: "usdc", data: { tx: "0xtx", payer: "0xbuyer", network: "eip155:84532", amount: 0.01, usd: 0.01 } });

  assert.equal(receipts.list.length, 1);
  const r = receipts.list[0];
  assert.equal(r.cmc.price, 1.0001);
  assert.equal(r.cmc.endpoint, "/v3/cryptocurrency/quotes/latest");
  assert.equal(r.cmc.onChain?.liquidityUsd, 1.5e8);
  assert.equal(r.verdict.status, "active");
  assert.ok(receipts.verify(r));
  assert.equal(receipts.verify({ ...r, amount: 100 }), false, "an edited receipt fails verification");
  assert.equal(new Receipts("other").verify(r), false);
  assert.match(receipts.csv(), /USDC,0\.01,0\.01,1\.0001/);
});
