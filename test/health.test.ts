import { test } from "node:test";
import assert from "node:assert/strict";
import { assess, DEFAULT_POLICY, HealthEngine, type Sample } from "../src/health.js";
import { quoteRail } from "../src/checkout.js";
import { candlesToPoints } from "../src/cmc/api.js";
import { DEMO_RAILS, type VerifiedRail } from "../src/rails.js";

const NOW = new Date("2026-12-07T20:00:00Z");
const usdc = DEMO_RAILS[0];
const eurc = DEMO_RAILS[1];

function sample(price: number | null, extra: Partial<Sample> = {}): Sample {
  return { at: NOW.toISOString(), price, volume24h: 2e10, marketCap: 7e10, pctChange1h: 0, lastUpdated: NOW.toISOString(), source: "live", ...extra };
}

test("a coin at $0.9999 with deep liquidity is healthy", () => {
  assert.equal(assess(usdc, sample(0.9999), DEFAULT_POLICY, NOW).level, "ok");
});

test("0.2% off peg is a watch, 0.5% pulls the rail", () => {
  assert.equal(assess(usdc, sample(0.9975), DEFAULT_POLICY, NOW).level, "watch");
  assert.equal(assess(usdc, sample(0.995), DEFAULT_POLICY, NOW).level, "pause");
  assert.equal(assess(usdc, sample(1.006), DEFAULT_POLICY, NOW).level, "pause");
});

test("a priced rail (EURC) is not judged against $1", () => {
  assert.equal(assess(eurc, sample(1.0863, { volume24h: 1.4e8, marketCap: 4.4e8 }), DEFAULT_POLICY, NOW).level, "ok");
});

test("missing price fails closed", () => {
  assert.equal(assess(usdc, sample(null), DEFAULT_POLICY, NOW).level, "pause");
  assert.equal(assess(usdc, null, DEFAULT_POLICY, NOW).level, "pause");
});

test("stale CMC data pulls the rail after 30 minutes", () => {
  const old = new Date(NOW.getTime() - 31 * 60_000).toISOString();
  assert.equal(assess(usdc, sample(1, { lastUpdated: old }), DEFAULT_POLICY, NOW).level, "pause");
  const mid = new Date(NOW.getTime() - 12 * 60_000).toISOString();
  assert.equal(assess(usdc, sample(1, { lastUpdated: mid }), DEFAULT_POLICY, NOW).level, "watch");
});

test("thin volume pulls a rail even at $1", () => {
  assert.equal(assess(usdc, sample(1, { volume24h: 200_000 }), DEFAULT_POLICY, NOW).level, "pause");
});

test("a fast 1h move pulls a stablecoin", () => {
  assert.equal(assess(usdc, sample(0.999, { pctChange1h: -1.2 }), DEFAULT_POLICY, NOW).level, "pause");
});

test("rails start closed and open on the first healthy sample", () => {
  const e = new HealthEngine([usdc]);
  assert.equal(e.isAccepting(usdc.id), false);
  e.ingest(usdc.id, sample(1), NOW);
  assert.equal(e.isAccepting(usdc.id), true);
});

test("one bad sample pulls; recovery needs 3 healthy samples and a person", () => {
  const e = new HealthEngine([usdc]);
  const events: string[] = [];
  e.on("event", (ev) => ev.type !== "rail_sample" && events.push(ev.type));
  e.ingest(usdc.id, sample(1), NOW);
  e.ingest(usdc.id, sample(0.91), NOW);
  assert.equal(e.state(usdc.id)!.status, "paused");
  e.ingest(usdc.id, sample(1), NOW);
  e.ingest(usdc.id, sample(1), NOW);
  assert.equal(e.state(usdc.id)!.status, "paused");
  e.ingest(usdc.id, sample(1), NOW);
  assert.equal(e.state(usdc.id)!.status, "awaiting-restore");
  assert.equal(e.isAccepting(usdc.id), false, "code never re-opens a pulled rail on its own");
  e.restore(usdc.id, "Priya");
  assert.equal(e.isAccepting(usdc.id), true);
  assert.deepEqual(events, ["rail_active", "rail_paused", "rail_awaiting_restore", "rail_restored"]);
});

test("a relapse while waiting for restore pulls the rail again", () => {
  const e = new HealthEngine([usdc]);
  e.ingest(usdc.id, sample(1), NOW);
  e.ingest(usdc.id, sample(0.9), NOW);
  for (let i = 0; i < 3; i++) e.ingest(usdc.id, sample(1), NOW);
  assert.equal(e.state(usdc.id)!.status, "awaiting-restore");
  e.ingest(usdc.id, sample(0.97), NOW);
  assert.equal(e.state(usdc.id)!.status, "paused");
  assert.throws(() => e.restore(usdc.id, "Priya"));
});

test("watch samples do not count towards recovery", () => {
  const e = new HealthEngine([usdc]);
  e.ingest(usdc.id, sample(1), NOW);
  e.ingest(usdc.id, sample(0.9), NOW);
  e.ingest(usdc.id, sample(1), NOW);
  e.ingest(usdc.id, sample(0.9975), NOW);
  e.ingest(usdc.id, sample(1), NOW);
  e.ingest(usdc.id, sample(1), NOW);
  assert.equal(e.state(usdc.id)!.status, "paused");
});

test("a coin on watch that a person pulled can come back; a coin PayGate pulled still needs healthy data", () => {
  const e = new HealthEngine([usdc]);
  e.ingest(usdc.id, sample(1), NOW);
  e.ingest(usdc.id, sample(0.9975), NOW);
  assert.equal(e.state(usdc.id)!.status, "watch");
  e.pause(usdc.id, "Priya", "drill");
  for (let i = 0; i < 3; i++) e.ingest(usdc.id, sample(0.9975), NOW);
  assert.equal(e.state(usdc.id)!.status, "awaiting-restore", "watch readings count after a hand pull");
  e.restore(usdc.id, "Priya");
  e.ingest(usdc.id, sample(0.9), NOW);
  for (let i = 0; i < 3; i++) e.ingest(usdc.id, sample(0.9975), NOW);
  assert.equal(e.state(usdc.id)!.status, "paused", "after a CMC pull, watch readings do not count");
});

const v = (r: (typeof DEMO_RAILS)[number]): VerifiedRail => ({ ...r, cmcId: 1, identity: null, verified: true, verifyReason: "", verifyCall: null });

test("a $0.01 price is 10000 atomic USDC", () => {
  assert.equal(quoteRail(v(usdc), 0.01, 0.9999), "10000");
});

test("EURC is converted at the live CMC price and rounded up for the seller", () => {
  // $0.01 / $1.0863 = 0.0092056... EURC -> 9206 atomic units
  assert.equal(quoteRail(v(eurc), 0.01, 1.0863), "9206");
  assert.equal(quoteRail(v(eurc), 0.01, null), null);
});

test("OHLCV candles become points ordered by when CMC saw them", () => {
  const pts = candlesToPoints([[1, 1.001, 0.877, 0.97, 4e10, 4e10, "2023-03-11T00:00:00Z", "2023-03-11T00:05:00Z", "2023-03-11T07:00:00Z", "2023-03-11T23:59:59Z"]]);
  assert.deepEqual(pts.map((p) => p.price), [1, 1.001, 0.877, 0.97]);
  const reversed = candlesToPoints([[1, 1.001, 0.9, 0.95, null, null, "2023-03-11T00:00:00Z", "2023-03-11T20:00:00Z", "2023-03-11T03:00:00Z", "2023-03-11T23:59:59Z"]]);
  assert.deepEqual(reversed.map((p) => p.price), [1, 0.9, 1.001, 0.95]);
});
