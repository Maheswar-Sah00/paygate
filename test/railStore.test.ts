import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DEFAULT_POLICY, HealthEngine, type Sample } from "../src/health.js";
import { persistRailStatus } from "../src/railStore.js";
import type { Rail } from "../src/rails.js";

const rail = { id: "usdc", symbol: "USDC", kind: "usd-stable" } as unknown as Rail;
const ok = (at: string): Sample => ({ at, price: 1.0, volume24h: 5e9, marketCap: 6e10, pctChange1h: 0.01, lastUpdated: at, source: "live" });
const bad = (at: string): Sample => ({ ...ok(at), price: 0.95 });

test("a coin pulled before a restart stays pulled until a person restores it", () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "paygate-")), "rails.json");
  const first = new HealthEngine([rail], DEFAULT_POLICY);
  persistRailStatus(first, file);
  first.ingest("usdc", ok("2026-12-09T00:00:00Z"), new Date("2026-12-09T00:00:00Z"));
  first.ingest("usdc", bad("2026-12-09T00:01:00Z"), new Date("2026-12-09T00:01:00Z"));
  assert.equal(first.state("usdc")!.status, "paused");

  const second = new HealthEngine([rail], DEFAULT_POLICY);
  const { restored } = persistRailStatus(second, file);
  assert.deepEqual(restored, ["usdc"]);
  let t = Date.parse("2026-12-09T01:00:00Z");
  for (let i = 0; i < DEFAULT_POLICY.recoverSamples + 1; i++) {
    const at = new Date((t += 60_000)).toISOString();
    second.ingest("usdc", ok(at), new Date(at));
    assert.equal(second.isAccepting("usdc"), false, "healthy data alone must not put it back on sale");
  }
  assert.equal(second.state("usdc")!.status, "awaiting-restore");
  second.restore("usdc", "Priya");
  assert.equal(second.isAccepting("usdc"), true);
});

test("a fresh install with no saved file still opens on the first healthy check", () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "paygate-")), "rails.json");
  const e = new HealthEngine([rail], DEFAULT_POLICY);
  persistRailStatus(e, file);
  e.ingest("usdc", ok("2026-12-09T00:00:00Z"), new Date("2026-12-09T00:00:00Z"));
  assert.equal(e.isAccepting("usdc"), true);
});
