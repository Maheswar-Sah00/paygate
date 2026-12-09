import { EventEmitter } from "node:events";
import type { Rail } from "./rails.js";
import type { DexReading } from "./cmc/api.js";

export type Level = "ok" | "watch" | "pause";
export type RailStatus = "active" | "watch" | "paused" | "awaiting-restore";

export interface HealthPolicy {
  /** Peg distance from $1 that pulls a USD stablecoin from checkout, in basis points. */
  pegPauseBps: number;
  pegWatchBps: number;
  /** One-hour price move (percent) that pulls a rail. Stablecoins and priced rails use different limits. */
  stableMove1hPausePct: number;
  pricedMove1hPausePct: number;
  /** Below this 24h volume (USD) a coin is too thin to trust as money. */
  minVolume24hUsd: number;
  /** Below this market cap (USD) the rail is flagged. */
  minMarketCapUsd: number;
  /** On-chain (CMC DEX) 24h low or high this far from $1 puts a USD stablecoin on watch, in basis points. */
  dexRangeWatchBps: number;
  /** On-chain price this far from CMC's market price flags, then pulls, a priced rail (percent). */
  dexGapWatchPct: number;
  dexGapPausePct: number;
  /** Below this on-chain pool liquidity (USD) the rail is flagged. */
  dexMinLiquidityUsd: number;
  /** Data age (minutes) that flags, then pulls, a rail. Fail closed on stale data. */
  staleWatchMinutes: number;
  stalePauseMinutes: number;
  /** Healthy samples in a row before a paused rail may come back. */
  recoverSamples: number;
  /** A paused rail returns only when a person confirms it. */
  humanRestore: boolean;
}

export const DEFAULT_POLICY: HealthPolicy = {
  pegPauseBps: 50,
  pegWatchBps: 20,
  stableMove1hPausePct: 1,
  pricedMove1hPausePct: 2,
  minVolume24hUsd: 1_000_000,
  minMarketCapUsd: 50_000_000,
  dexRangeWatchBps: 50,
  dexGapWatchPct: 1,
  dexGapPausePct: 2,
  dexMinLiquidityUsd: 5_000_000,
  staleWatchMinutes: 10,
  stalePauseMinutes: 30,
  recoverSamples: 3,
  humanRestore: true,
};

/** What the engine knows about a coin at one moment. Live samples come from CMC quotes, replays from CMC history. */
export interface Sample {
  at: string;
  price: number | null;
  volume24h: number | null;
  marketCap: number | null;
  pctChange1h: number | null;
  lastUpdated: string | null;
  source: "live" | "replay";
  /** CMC endpoint and response timestamp this sample came from. */
  evidence?: { endpoint: string; cmcTimestamp: string | null };
  /** How the coin trades on-chain, from CMC's DEX data. Absent in replays of history. */
  dex?: DexReading | null;
}

export interface Check {
  id: "missing" | "peg" | "move1h" | "liquidity" | "size" | "stale" | "dexPeg" | "dexRange" | "dexGap" | "dexLiquidity";
  level: Level;
  value: string;
  limit: string;
  message: string;
}

export interface Assessment {
  level: Level;
  checks: Check[];
  headline: string;
}

const rank: Record<Level, number> = { ok: 0, watch: 1, pause: 2 };

export function assess(rail: Pick<Rail, "kind" | "symbol">, s: Sample | null, policy: HealthPolicy, now: Date): Assessment {
  const checks: Check[] = [];
  if (!s || s.price === null || !Number.isFinite(s.price)) {
    checks.push({ id: "missing", level: "pause", value: "no price", limit: "price required", message: `CMC returned no price for ${rail.symbol}` });
    return finish(checks);
  }

  if (rail.kind === "usd-stable") {
    const bps = Math.abs(s.price - 1) * 10_000;
    const level: Level = bps >= policy.pegPauseBps ? "pause" : bps >= policy.pegWatchBps ? "watch" : "ok";
    checks.push({
      id: "peg",
      level,
      value: `$${s.price.toFixed(4)}`,
      limit: `±${(policy.pegPauseBps / 100).toFixed(2)}%`,
      message: level === "ok" ? `${rail.symbol} holds its peg at $${s.price.toFixed(4)}` : `${rail.symbol} is ${(bps / 100).toFixed(2)}% off $1 ($${s.price.toFixed(4)})`,
    });
  }

  if (s.pctChange1h !== null && Number.isFinite(s.pctChange1h)) {
    const limit = rail.kind === "usd-stable" ? policy.stableMove1hPausePct : policy.pricedMove1hPausePct;
    const move = Math.abs(s.pctChange1h);
    const level: Level = move >= limit ? "pause" : move >= limit / 2 ? "watch" : "ok";
    checks.push({
      id: "move1h",
      level,
      value: `${s.pctChange1h >= 0 ? "+" : ""}${s.pctChange1h.toFixed(2)}%`,
      limit: `±${limit}%`,
      message: level === "ok" ? `1h move ${s.pctChange1h.toFixed(2)}%` : `${rail.symbol} moved ${s.pctChange1h.toFixed(2)}% in the last hour`,
    });
  }

  if (s.volume24h !== null) {
    const level: Level = s.volume24h < policy.minVolume24hUsd ? "pause" : "ok";
    checks.push({
      id: "liquidity",
      level,
      value: usd(s.volume24h),
      limit: `≥ ${usd(policy.minVolume24hUsd)}`,
      message: level === "ok" ? `24h volume ${usd(s.volume24h)}` : `${rail.symbol} traded only ${usd(s.volume24h)} in 24h`,
    });
  }

  if (s.marketCap !== null) {
    const level: Level = s.marketCap < policy.minMarketCapUsd ? "watch" : "ok";
    checks.push({
      id: "size",
      level,
      value: usd(s.marketCap),
      limit: `≥ ${usd(policy.minMarketCapUsd)}`,
      message: level === "ok" ? `market cap ${usd(s.marketCap)}` : `${rail.symbol} market cap is only ${usd(s.marketCap)}`,
    });
  }

  if (s.lastUpdated) {
    const ageMin = (now.getTime() - Date.parse(s.lastUpdated)) / 60_000;
    const level: Level = ageMin >= policy.stalePauseMinutes ? "pause" : ageMin >= policy.staleWatchMinutes ? "watch" : "ok";
    checks.push({
      id: "stale",
      level,
      value: `${Math.max(0, ageMin).toFixed(1)} min old`,
      limit: `< ${policy.stalePauseMinutes} min`,
      message: level === "ok" ? "CMC data is fresh" : `CMC data for ${rail.symbol} is ${ageMin.toFixed(0)} min old`,
    });
  }

  if (s.dex) checks.push(...dexChecks(rail, s.price, s.dex, policy));

  return finish(checks);
}

/** Where the coin actually changes hands: CMC's on-chain price, 24h range and pool liquidity. */
function dexChecks(rail: Pick<Rail, "kind" | "symbol">, cmcPrice: number, d: DexReading, policy: HealthPolicy): Check[] {
  const out: Check[] = [];
  if (d.price !== null) {
    if (rail.kind === "usd-stable") {
      const bps = Math.abs(d.price - 1) * 10_000;
      const level: Level = bps >= policy.pegPauseBps ? "pause" : bps >= policy.pegWatchBps ? "watch" : "ok";
      out.push({
        id: "dexPeg",
        level,
        value: `$${d.price.toFixed(4)}`,
        limit: `±${(policy.pegPauseBps / 100).toFixed(2)}%`,
        message: level === "ok" ? `On-chain price $${d.price.toFixed(4)}` : `${rail.symbol} trades on-chain at $${d.price.toFixed(4)}, ${(bps / 100).toFixed(2)}% off $1`,
      });
    } else {
      const gap = (Math.abs(d.price - cmcPrice) / cmcPrice) * 100;
      const level: Level = gap >= policy.dexGapPausePct ? "pause" : gap >= policy.dexGapWatchPct ? "watch" : "ok";
      out.push({
        id: "dexGap",
        level,
        value: `${gap.toFixed(2)}%`,
        limit: `< ${policy.dexGapPausePct}%`,
        message: level === "ok" ? `On-chain price matches CMC (${gap.toFixed(2)}% apart)` : `${rail.symbol} trades on-chain at $${d.price.toFixed(4)}, ${gap.toFixed(2)}% from CMC's $${cmcPrice.toFixed(4)}`,
      });
    }
  }
  if (rail.kind === "usd-stable" && d.low24h !== null && d.high24h !== null) {
    const worst = Math.abs(d.low24h - 1) >= Math.abs(d.high24h - 1) ? d.low24h : d.high24h;
    const bps = Math.abs(worst - 1) * 10_000;
    const level: Level = bps >= policy.dexRangeWatchBps ? "watch" : "ok";
    out.push({
      id: "dexRange",
      level,
      value: `$${d.low24h.toFixed(4)} to $${d.high24h.toFixed(4)}`,
      limit: `within ±${(policy.dexRangeWatchBps / 100).toFixed(2)}%`,
      message: level === "ok" ? `On-chain 24h range $${d.low24h.toFixed(4)} to $${d.high24h.toFixed(4)}` : `${rail.symbol} traded on-chain at $${worst.toFixed(4)} in the last 24h`,
    });
  }
  if (d.liquidityUsd !== null) {
    const level: Level = d.liquidityUsd < policy.dexMinLiquidityUsd ? "watch" : "ok";
    out.push({
      id: "dexLiquidity",
      level,
      value: usd(d.liquidityUsd),
      limit: `≥ ${usd(policy.dexMinLiquidityUsd)}`,
      message: level === "ok" ? `On-chain liquidity ${usd(d.liquidityUsd)}` : `Only ${usd(d.liquidityUsd)} of ${rail.symbol} liquidity on-chain`,
    });
  }
  return out;
}

function finish(checks: Check[]): Assessment {
  const level = checks.reduce<Level>((acc, c) => (rank[c.level] > rank[acc] ? c.level : acc), "ok");
  const worst = checks.filter((c) => c.level === level && level !== "ok");
  return { level, checks, headline: worst.length ? worst.map((c) => c.message).join("; ") : "healthy" };
}

export function usd(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e9) return `$${(n / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${n.toFixed(2)}`;
}

export interface RailState {
  railId: string;
  status: RailStatus;
  since: string;
  reason: string;
  okStreak: number;
  sample: Sample | null;
  assessment: Assessment | null;
  history: Array<{ at: string; price: number | null; level: Level }>;
  restoredBy?: string;
  /** Set when a person pulled the coin by hand rather than PayGate pulling it on CMC data. */
  pulledBy?: string;
}

export interface RailEvent {
  type: "rail_paused" | "rail_watch" | "rail_active" | "rail_awaiting_restore" | "rail_restored" | "rail_sample";
  railId: string;
  at: string;
  status: RailStatus;
  reason: string;
  sample: Sample | null;
  assessment: Assessment | null;
  by?: string;
}

/**
 * Holds every rail's status. Code decides: one bad sample pulls a rail at once.
 * A person confirms: a pulled rail needs `recoverSamples` healthy samples and then a human restore.
 */
export class HealthEngine extends EventEmitter {
  private readonly states = new Map<string, RailState>();
  private overrides: Partial<HealthPolicy> | null = null;

  constructor(
    readonly rails: Rail[],
    readonly basePolicy: HealthPolicy = DEFAULT_POLICY,
  ) {
    super();
    const now = new Date().toISOString();
    for (const r of rails) {
      this.states.set(r.id, { railId: r.id, status: "paused", since: now, reason: "waiting for first CMC sample", okStreak: 0, sample: null, assessment: null, history: [] });
    }
  }

  /** Rails start closed until CMC has been checked once; a fresh engine never accepts blind. */
  ingest(railId: string, sample: Sample | null, now = new Date(sample?.at ?? Date.now())): RailState {
    const rail = this.rails.find((r) => r.id === railId);
    const st = this.states.get(railId);
    if (!rail || !st) throw new Error(`unknown rail ${railId}`);

    const a = assess(rail, sample, this.policy, now);
    st.sample = sample;
    st.assessment = a;
    st.history.push({ at: sample?.at ?? now.toISOString(), price: sample?.price ?? null, level: a.level });
    if (st.history.length > 500) st.history.shift();

    const at = sample?.at ?? now.toISOString();
    const firstSample = st.reason === "waiting for first CMC sample";

    if (a.level === "pause") {
      st.okStreak = 0;
      st.pulledBy = undefined;
      if (st.status !== "paused") this.move(st, "paused", a.headline, at, "rail_paused");
      else st.reason = a.headline;
    } else if (st.status === "paused" || st.status === "awaiting-restore") {
      if (firstSample && a.level === "ok") {
        this.move(st, "active", "healthy on first CMC check", at, "rail_active");
      } else if (a.level === "ok" || (st.pulledBy && a.level === "watch")) {
        // A coin PayGate pulled needs fully healthy readings. One a person pulled by hand only needs
        // readings that wouldn't pull it, or a coin on watch (accepted before the pull) could never return.
        st.okStreak += 1;
        if (st.status === "paused" && st.okStreak >= this.policy.recoverSamples) {
          if (this.policy.humanRestore) this.move(st, "awaiting-restore", `healthy for ${st.okStreak} samples; waiting for a person to restore`, at, "rail_awaiting_restore");
          else this.move(st, "active", `healthy for ${st.okStreak} samples`, at, "rail_active");
        }
      } else {
        st.okStreak = 0;
        if (firstSample) this.move(st, "watch", a.headline, at, "rail_watch");
      }
    } else if (a.level === "watch") {
      if (st.status !== "watch") this.move(st, "watch", a.headline, at, "rail_watch");
      else st.reason = a.headline;
    } else if (st.status !== "active") {
      this.move(st, "active", "healthy", at, "rail_active");
    }

    this.emitEvent({ type: "rail_sample", railId, at, status: st.status, reason: st.reason, sample, assessment: a });
    return st;
  }

  /** The limits in force now: the base policy, tightened while the market is stressed. */
  get policy(): HealthPolicy {
    return this.overrides ? { ...this.basePolicy, ...this.overrides } : this.basePolicy;
  }

  get tightened(): boolean {
    return this.overrides !== null;
  }

  /** Tighten (or, with null, relax) the limits. The next sample for each rail is judged on them. */
  setOverrides(o: Partial<HealthPolicy> | null): void {
    this.overrides = o;
  }

  /**
   * Carry a rail's status across a restart. A coin that was pulled stays pulled: it needs fresh healthy
   * samples and a person's restore again, so restarting the server can never quietly put it back on sale.
   */
  resume(railId: string, saved: { status: RailStatus; reason: string; since: string }): void {
    const st = this.mustGet(railId);
    if (saved.status !== "paused" && saved.status !== "awaiting-restore") return;
    st.status = "paused";
    st.since = saved.since;
    st.okStreak = 0;
    st.reason = `pulled before restart (${saved.reason}); needs healthy CMC data and your restore`;
  }

  restore(railId: string, by: string): RailState {
    const st = this.mustGet(railId);
    if (st.status !== "awaiting-restore") throw new Error(`${railId} is ${st.status}; only a rail waiting for restore can be restored`);
    st.restoredBy = by;
    st.pulledBy = undefined;
    this.move(st, "active", `restored by ${by}`, new Date().toISOString(), "rail_restored", by);
    return st;
  }

  pause(railId: string, by: string, reason: string): RailState {
    const st = this.mustGet(railId);
    st.okStreak = 0;
    st.pulledBy = by;
    this.move(st, "paused", `${reason} (paused by ${by})`, new Date().toISOString(), "rail_paused", by);
    return st;
  }

  isAccepting(railId: string): boolean {
    const s = this.states.get(railId)?.status;
    return s === "active" || s === "watch";
  }

  state(railId: string): RailState | undefined {
    return this.states.get(railId);
  }

  snapshot(): RailState[] {
    return this.rails.map((r) => this.states.get(r.id)!);
  }

  private mustGet(railId: string): RailState {
    const st = this.states.get(railId);
    if (!st) throw new Error(`unknown rail ${railId}`);
    return st;
  }

  private move(st: RailState, status: RailStatus, reason: string, at: string, type: RailEvent["type"], by?: string): void {
    st.status = status;
    st.since = at;
    st.reason = reason;
    if (status !== "paused") st.okStreak = status === "active" ? 0 : st.okStreak;
    this.emitEvent({ type, railId: st.railId, at, status, reason, sample: st.sample, assessment: st.assessment, by });
  }

  private emitEvent(e: RailEvent): void {
    this.emit("event", e);
  }
}
