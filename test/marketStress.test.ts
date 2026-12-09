import { test } from "node:test";
import assert from "node:assert/strict";
import { judgeStress, MarketWatch, STRESS_OVERRIDES, type MarketReading } from "../src/marketStress.js";
import { DEFAULT_POLICY, HealthEngine, assess, type Sample } from "../src/health.js";
import type { Rail } from "../src/rails.js";

const calm: MarketReading = {
  at: "2026-12-09T00:00:00Z",
  totalMarketCapUsd: 1.7e12,
  totalMarketCapChange24hPct: -0.4,
  stablecoinMarketCapUsd: 2.64e11,
  stablecoinVolume24hUsd: 6e10,
  btcDominance: 55,
  fearGreed: { value: 45, label: "Neutral" },
  cmcTimestamp: null,
};

test("a calm market is not stress; a crash, extreme fear or shrinking stablecoin supply is", () => {
  assert.equal(judgeStress(calm, null).stressed, false);
  assert.match(judgeStress({ ...calm, totalMarketCapChange24hPct: -9.2 }, null).reasons[0], /down -9\.2%/);
  assert.match(judgeStress({ ...calm, fearGreed: { value: 12, label: "Extreme fear" } }, null).reasons[0], /Fear & Greed at 12/);
  assert.match(judgeStress(calm, 2.7e11).reasons[0], /Stablecoin supply shrank/);
});

test("MarketWatch compares stablecoin supply with the reading about 24h earlier", () => {
  const w = new MarketWatch();
  w.add({ ...calm, at: "2026-12-08T00:00:00Z", stablecoinMarketCapUsd: 2.7e11 });
  assert.equal(w.add({ ...calm, at: "2026-12-08T12:00:00Z" }).stressed, false, "12h apart is not a 24h comparison");
  assert.equal(w.add({ ...calm, at: "2026-12-09T00:30:00Z" }).stressed, true);
});

test("under stress a 0.4% depeg pulls a coin that would only be on watch normally", () => {
  const rail = { id: "usdc", symbol: "USDC", kind: "usd-stable" } as unknown as Rail;
  const at = "2026-12-09T00:00:00Z";
  const s: Sample = { at, price: 0.996, volume24h: 5e9, marketCap: 6e10, pctChange1h: 0, lastUpdated: at, source: "live" };
  assert.equal(assess(rail, s, DEFAULT_POLICY, new Date(at)).level, "watch");
  const e = new HealthEngine([rail], DEFAULT_POLICY);
  e.setOverrides(STRESS_OVERRIDES);
  assert.equal(e.tightened, true);
  assert.equal(assess(rail, s, e.policy, new Date(at)).level, "pause");
  e.setOverrides(null);
  assert.equal(e.policy.pegPauseBps, DEFAULT_POLICY.pegPauseBps);
});
