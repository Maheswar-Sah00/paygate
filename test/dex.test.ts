import { test } from "node:test";
import assert from "node:assert/strict";
import { assess, DEFAULT_POLICY, type Sample } from "../src/health.js";
import { toDexReading } from "../src/cmc/api.js";
import { DEMO_RAILS } from "../src/rails.js";

const NOW = new Date("2026-12-07T20:00:00Z");
const usdc = DEMO_RAILS[0];
const eurc = DEMO_RAILS[1];

// Field names and string-encoded numbers as CMC's /v1/dex/token returns them.
const dexUsdcBase = { sym: "USDC", p: "0.9997099311429684", ph24h: "1.0022124146885394", pl24h: "0.9991037126853984", liqUsd: "168352422.10", pt: "1796345300000" };

function sample(price: number, dex: Sample["dex"], extra: Partial<Sample> = {}): Sample {
  return { at: NOW.toISOString(), price, volume24h: 2e10, marketCap: 7e10, pctChange1h: 0, lastUpdated: NOW.toISOString(), source: "live", dex, ...extra };
}

test("CMC DEX token data parses from its string-encoded fields", () => {
  const d = toDexReading(dexUsdcBase, "base", "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913")!;
  assert.equal(d.price!.toFixed(4), "0.9997");
  assert.equal(d.liquidityUsd! > 1e8, true);
  assert.equal(d.pricedAt, new Date(1796345300000).toISOString());
});

test("healthy on-chain trading keeps the rail accepting", () => {
  const a = assess(usdc, sample(0.9999, toDexReading(dexUsdcBase, "base", "0x")), DEFAULT_POLICY, NOW);
  assert.equal(a.level, "ok");
  assert.deepEqual(a.checks.filter((c) => c.id.startsWith("dex")).map((c) => c.id), ["dexPeg", "dexRange", "dexLiquidity"]);
});

test("the market quote can look fine while the coin breaks on-chain: PayGate pulls it", () => {
  const dex = toDexReading({ ...dexUsdcBase, p: "0.9890", pl24h: "0.9850" }, "base", "0x");
  const a = assess(usdc, sample(0.9998, dex), DEFAULT_POLICY, NOW);
  assert.equal(a.level, "pause");
  assert.match(a.headline, /trades on-chain at \$0\.9890/);
});

test("a 24h on-chain spike far from $1 (U on BNB Chain, $1.4553) puts the coin on watch, not off", () => {
  const dex = toDexReading({ ...dexUsdcBase, sym: "U", ph24h: "1.4553", p: "1.0001" }, "bsc", "0x");
  const a = assess({ kind: "usd-stable", symbol: "U" }, sample(1.0001, dex), DEFAULT_POLICY, NOW);
  assert.equal(a.level, "watch");
  assert.match(a.headline, /traded on-chain at \$1\.4553/);
});

test("thin on-chain liquidity is flagged", () => {
  const dex = toDexReading({ ...dexUsdcBase, liqUsd: "800000" }, "base", "0x");
  assert.equal(assess(usdc, sample(1, dex), DEFAULT_POLICY, NOW).level, "watch");
});

test("a priced rail (EURC) is pulled when its on-chain price drifts 2% from CMC's market price", () => {
  const near = toDexReading({ sym: "EURC", p: "1.0870", liqUsd: "2.0e7" }, "base", "0x");
  const far = toDexReading({ sym: "EURC", p: "1.0600", liqUsd: "2.0e7" }, "base", "0x");
  const extra = { volume24h: 1.4e8, marketCap: 4.4e8 };
  assert.equal(assess(eurc, sample(1.0863, near, extra), DEFAULT_POLICY, NOW).level, "ok");
  assert.equal(assess(eurc, sample(1.0863, far, extra), DEFAULT_POLICY, NOW).level, "pause");
});
