import type { CmcClient } from "./cmc/client.js";
import { DEX_PLATFORMS, dexToken, quotesLatest, type DexReading, type HistoryPoint } from "./cmc/api.js";
import type { HealthEngine, Sample } from "./health.js";
import { MarketWatch, readMarket, STRESS_OVERRIDES } from "./marketStress.js";
import type { Ledger } from "./ledger.js";
import type { VerifiedRail } from "./rails.js";

/**
 * Polls CMC once per interval. One /v3/cryptocurrency/quotes/latest call (1 credit) scores every rail.
 * If CMC cannot be reached, rails are re-judged on their last sample, so stale data pulls them (fail closed).
 */
export class Monitor {
  private timer: NodeJS.Timeout | null = null;
  private drills = new Map<string, Drill>();
  lastError: string | null = null;
  lastPollAt: string | null = null;
  dexError: string | null = null;
  private dex = new Map<string, { reading: DexReading; fetchedAt: number }>();

  constructor(
    private readonly cmc: CmcClient,
    private readonly engine: HealthEngine,
    private readonly rails: VerifiedRail[],
    private readonly ledger: Ledger,
    private readonly pollSeconds: number,
    private readonly dexSeconds = 600,
    private readonly marketSeconds = 900,
  ) {}

  readonly market = new MarketWatch();
  /** Set by the stress drill: keep the tightened limits on whatever CMC's global data says. */
  stressDrill = false;

  start(): void {
    void this.poll();
    this.timer = setInterval(() => void this.poll(), this.pollSeconds * 1000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    for (const d of this.drills.values()) d.stop();
  }

  async poll(): Promise<void> {
    const live = this.rails.filter((r) => r.verified && r.cmcId !== null && !this.drills.has(r.id));
    if (live.length === 0) return;
    const now = new Date();
    try {
      const { quotes, call } = await quotesLatest(this.cmc, live.map((r) => r.cmcId!));
      this.lastError = null;
      this.lastPollAt = now.toISOString();
      await this.refreshMarket(now);
      await this.refreshDex(live, now);
      for (const rail of live) {
        const q = quotes.get(rail.cmcId!);
        const sample: Sample | null = q
          ? {
              at: now.toISOString(),
              price: q.price,
              volume24h: q.volume24h,
              marketCap: q.marketCap,
              pctChange1h: q.pctChange1h,
              lastUpdated: q.lastUpdated,
              source: "live",
              evidence: { endpoint: call.endpoint, cmcTimestamp: call.cmcTimestamp },
              dex: this.freshDex(rail.id, now),
            }
          : null;
        this.engine.ingest(rail.id, sample, now);
      }
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.ledger.add("notice", `CMC poll failed (${this.lastError}); judging rails on their last sample`);
      for (const rail of live) this.engine.ingest(rail.id, this.engine.state(rail.id)?.sample ?? null, now);
    }
  }

  /**
   * On-chain view from CMC's DEX data (/v1/dex/token), refreshed every dexSeconds per rail. A failed refresh keeps
   * the last reading until it is too old to use; the CMC market quote still judges the rail on its own.
   */
  private async refreshDex(rails: VerifiedRail[], now: Date): Promise<void> {
    for (const rail of rails) {
      const target = rail.marketTwin ?? { network: rail.network, asset: rail.asset };
      if (!DEX_PLATFORMS[target.network]) continue;
      const prev = this.dex.get(rail.id);
      if (prev && now.getTime() - prev.fetchedAt < this.dexSeconds * 1000) continue;
      try {
        const { dex } = await dexToken(this.cmc, target.network, target.asset);
        if (dex) this.dex.set(rail.id, { reading: dex, fetchedAt: now.getTime() });
        this.dexError = null;
      } catch (err) {
        this.dexError = err instanceof Error ? err.message : String(err);
      }
    }
  }

  /**
   * Whole-market reading from CMC every marketSeconds. Stress tightens the limits on every rail; calm relaxes them.
   * A failed read keeps the current setting: it never relaxes limits on missing data.
   */
  private async refreshMarket(now: Date): Promise<void> {
    const last = this.market.latest;
    if (last && now.getTime() - Date.parse(last.at) < this.marketSeconds * 1000) return;
    try {
      const reading = await readMarket(this.cmc, this.cmc.access === "keyed");
      const before = this.market.verdict.stressed;
      const v = this.market.add(reading);
      this.market.lastError = null;
      if (v.stressed !== before) {
        this.engine.setOverrides(v.stressed || this.stressDrill ? STRESS_OVERRIDES : null);
        this.ledger.add(
          "notice",
          v.stressed
            ? `Market stress (${v.reasons.join("; ")}): tightened limits to ±${(STRESS_OVERRIDES.pegPauseBps! / 100).toFixed(2)}% peg, ${STRESS_OVERRIDES.stableMove1hPausePct}% 1h move`
            : "Market calm again on CMC global data: back to normal limits",
          { data: { market: reading } },
        );
      }
    } catch (err) {
      this.market.lastError = err instanceof Error ? err.message : String(err);
    }
  }

  private freshDex(railId: string, now: Date): DexReading | null {
    const d = this.dex.get(railId);
    return d && now.getTime() - d.fetchedAt < 30 * 60_000 ? d.reading : null;
  }

  /** Replay real CMC history through one rail at `speed`x, as a fire drill. Live polling for that rail pauses meanwhile. */
  startDrill(railId: string, label: string, points: HistoryPoint[], opts: { stepMs?: number; volumeIs24h?: boolean } = {}): Drill {
    this.drills.get(railId)?.stop();
    const usable = opts.volumeIs24h ? points : points.map((p) => ({ ...p, volume: null }));
    const drill = new Drill(railId, label, usable, this.engine, this.ledger, opts.stepMs ?? 1200, () => {
      this.drills.delete(railId);
      this.ledger.add("notice", `Drill finished for ${railId}; back to live CMC data`, { railId });
      void this.poll();
    });
    this.drills.set(railId, drill);
    drill.start();
    return drill;
  }

  stopDrill(railId: string): void {
    this.drills.get(railId)?.stop();
  }

  drillState(): Array<{ railId: string; label: string; index: number; total: number; at: string | null }> {
    return [...this.drills.values()].map((d) => d.state());
  }
}

export class Drill {
  private i = 0;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(
    readonly railId: string,
    readonly label: string,
    private readonly points: HistoryPoint[],
    private readonly engine: HealthEngine,
    private readonly ledger: Ledger,
    private readonly stepMs: number,
    private readonly onDone: () => void,
  ) {}

  start(): void {
    this.ledger.add("notice", `Drill started: ${this.label} (${this.points.length} real CMC data points)`, { railId: this.railId });
    this.timer = setInterval(() => this.step(), this.stepMs);
    this.step();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.onDone();
  }

  state() {
    return { railId: this.railId, label: this.label, index: this.i, total: this.points.length, at: this.points[Math.min(this.i, this.points.length - 1)]?.at ?? null };
  }

  private step(): void {
    if (this.i >= this.points.length) return this.stop();
    const p = this.points[this.i];
    const prev = this.points.slice(0, this.i).reverse().find((x) => Date.parse(p.at) - Date.parse(x.at) >= 50 * 60_000);
    const pct1h = prev && Date.parse(p.at) - Date.parse(prev.at) <= 90 * 60_000 ? ((p.price - prev.price) / prev.price) * 100 : null;
    this.engine.ingest(
      this.railId,
      { at: p.at, price: p.price, volume24h: p.volume, marketCap: p.marketCap, pctChange1h: pct1h, lastUpdated: p.at, source: "replay", evidence: { endpoint: "/v5/cryptocurrency/ohlcv/historical", cmcTimestamp: p.at } },
      new Date(p.at),
    );
    this.i++;
  }
}
