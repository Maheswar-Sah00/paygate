import type { CmcClient } from "./cmc/client.js";
import type { HealthPolicy } from "./health.js";

/**
 * Market-wide stress from CoinMarketCap. Stablecoins break when the whole market is falling (USDC, March 2023;
 * UST, May 2022), so when CMC's global data shows a crash or extreme fear, PayGate tightens its limits on every coin.
 * Sources: /v1/global-metrics/quotes/latest (keyless) and /v3/fear-and-greed/latest (needs a free key).
 */
export interface MarketReading {
  at: string;
  totalMarketCapUsd: number | null;
  totalMarketCapChange24hPct: number | null;
  stablecoinMarketCapUsd: number | null;
  stablecoinVolume24hUsd: number | null;
  btcDominance: number | null;
  fearGreed: { value: number; label: string } | null;
  cmcTimestamp: string | null;
}

export interface StressVerdict {
  stressed: boolean;
  reasons: string[];
}

export const STRESS_RULES = {
  /** Whole-market 24h drop that counts as a crash. */
  marketDropPct: -7,
  /** CMC Fear & Greed at or below this counts as extreme fear. */
  fearAtOrBelow: 20,
  /** Stablecoin market cap shrinking this much between our own readings (24h window) means redemptions. */
  stablecoinShrinkPct: -1,
};

/** Tighter limits while the market is stressed. Everything else in the policy is unchanged. */
export const STRESS_OVERRIDES: Partial<HealthPolicy> = {
  pegWatchBps: 10,
  pegPauseBps: 30,
  stableMove1hPausePct: 0.5,
  dexRangeWatchBps: 30,
};

export function judgeStress(now: MarketReading, dayAgoStableCap: number | null): StressVerdict {
  const reasons: string[] = [];
  if (now.totalMarketCapChange24hPct !== null && now.totalMarketCapChange24hPct <= STRESS_RULES.marketDropPct) {
    reasons.push(`Crypto market down ${now.totalMarketCapChange24hPct.toFixed(1)}% in 24h`);
  }
  if (now.fearGreed && now.fearGreed.value <= STRESS_RULES.fearAtOrBelow) {
    reasons.push(`CMC Fear & Greed at ${now.fearGreed.value} (${now.fearGreed.label})`);
  }
  if (dayAgoStableCap && now.stablecoinMarketCapUsd) {
    const pct = ((now.stablecoinMarketCapUsd - dayAgoStableCap) / dayAgoStableCap) * 100;
    if (pct <= STRESS_RULES.stablecoinShrinkPct) reasons.push(`Stablecoin supply shrank ${pct.toFixed(2)}% in 24h`);
  }
  return { stressed: reasons.length > 0, reasons };
}

const num = (v: unknown): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

interface GlobalData {
  btc_dominance?: number;
  last_updated?: string;
  quote?: { USD?: Record<string, unknown> };
}

export async function readMarket(cmc: CmcClient, withFearGreed: boolean): Promise<MarketReading> {
  const g = await cmc.get<GlobalData>("/v1/global-metrics/quotes/latest", {});
  const q = g.data.quote?.USD ?? {};
  let fearGreed: MarketReading["fearGreed"] = null;
  if (withFearGreed) {
    try {
      const f = await cmc.get<{ value?: number; value_classification?: string }>("/v3/fear-and-greed/latest", {});
      const v = num(f.data.value);
      if (v !== null) fearGreed = { value: v, label: f.data.value_classification ?? "" };
    } catch {
      // Fear & Greed is a bonus signal; the global metrics still judge stress without it.
    }
  }
  return {
    at: new Date().toISOString(),
    totalMarketCapUsd: num(q.total_market_cap),
    totalMarketCapChange24hPct: num(q.total_market_cap_yesterday_percentage_change),
    stablecoinMarketCapUsd: num(q.stablecoin_market_cap),
    stablecoinVolume24hUsd: num(q.stablecoin_volume_24h),
    btcDominance: num(g.data.btc_dominance),
    fearGreed,
    cmcTimestamp: g.status.timestamp ?? null,
  };
}

/** Keeps recent readings so stablecoin supply can be compared with about 24 hours earlier. */
export class MarketWatch {
  readonly readings: MarketReading[] = [];
  verdict: StressVerdict = { stressed: false, reasons: [] };
  lastError: string | null = null;

  add(r: MarketReading): StressVerdict {
    this.readings.push(r);
    const cutoff = Date.parse(r.at) - 26 * 3600_000;
    while (this.readings.length && Date.parse(this.readings[0].at) < cutoff) this.readings.shift();
    const target = Date.parse(r.at) - 24 * 3600_000;
    const old = this.readings.find((x) => Math.abs(Date.parse(x.at) - target) <= 2 * 3600_000);
    this.verdict = judgeStress(r, old?.stablecoinMarketCapUsd ?? null);
    return this.verdict;
  }

  get latest(): MarketReading | null {
    return this.readings.at(-1) ?? null;
  }
}
