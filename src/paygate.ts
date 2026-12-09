import express, { type RequestHandler, type Response, type Router } from "express";
import path from "node:path";
import { existsSync } from "node:fs";
import { CmcClient, type CmcMode } from "./cmc/client.js";
import { createCheckout, quoteRail, type Product } from "./checkout.js";
import { DEFAULT_POLICY, HealthEngine, type HealthPolicy, type RailEvent } from "./health.js";
import { Ledger } from "./ledger.js";
import { Monitor } from "./monitor.js";
import { NETWORK_NAMES, verifyRail, type Rail, type VerifiedRail } from "./rails.js";
import { SCENARIOS } from "./scenarios.js";
import { loadScenario } from "./history.js";
import { scoreCmcOffer, type OfferReport } from "./cmcOffer.js";
import { persistRailStatus } from "./railStore.js";
import { Alerter, loadSecret, verifyRestoreToken } from "./alerts.js";
import { restorePage, type RestorePageOptions } from "./restorePage.js";
import { Receipts, type Receipt } from "./receipts.js";
import { STRESS_OVERRIDES } from "./marketStress.js";

export interface PayGateOptions {
  merchant: { name: string; tagline?: string };
  /** Base address that receives payments. */
  payTo: string;
  /** The paid routes and their USD prices. */
  products: Product[];
  /** The coins the seller is willing to be paid in. Each is checked against CoinMarketCap before it is offered. */
  rails: Rail[];
  cmcApiKey?: string;
  cmcMode?: CmcMode;
  pollSeconds?: number;
  policy?: HealthPolicy;
  /** Where the ledger, receipts, rail status and signing secret live. Default ./data */
  dataDir?: string;
  /** Public URL of this server, used in alert links. */
  publicUrl?: string;
  secret?: string;
  alerts?: { resendApiKey?: string; emailTo?: string; emailFrom?: string; webhookUrl?: string };
  facilitatorUrl?: string;
  /** If set, pulling, restoring and drills need this bearer token. */
  adminToken?: string;
  log?: (msg: string) => void;
}

export interface PayGate {
  /** Put before your paid routes: serves the x402 offer of healthy coins only, and refuses pulled ones. */
  middleware: RequestHandler;
  /** Dashboard API: /state, /events, restore links, receipts, /.well-known/paygate.json, /metrics, /healthz and more. */
  router: Router;
  engine: HealthEngine;
  ledger: Ledger;
  monitor: Monitor;
  receipts: Receipts;
  rails: VerifiedRail[];
  start(): void;
  stop(): void;
}

/**
 * PayGate as a drop-in for any Express x402 seller:
 *
 *   const pg = await createPayGate({ merchant, payTo, products, rails, cmcApiKey });
 *   app.use(express.json(), pg.middleware, pg.router);
 *   app.get("/api/thing", handler);   // paid, in coins CoinMarketCap says are holding their value
 *   pg.start();
 */
export async function createPayGate(opts: PayGateOptions): Promise<PayGate> {
  const log = opts.log ?? ((m: string) => console.warn(`[paygate] ${m}`));
  const dataDir = path.resolve(opts.dataDir ?? "data");
  const mode = opts.cmcMode ?? "live";
  const pollSeconds = opts.pollSeconds ?? 60;
  const { merchant, payTo, products } = opts;

  const ledger = new Ledger(path.join(dataDir, "ledger.jsonl"));
  const cmc = new CmcClient({ apiKey: opts.cmcApiKey, mode, evidenceFile: path.join(dataDir, "evidence/cmc-calls.jsonl") });
  const recorded = new CmcClient({ mode: "replay" });

  async function verifyWithFallback(rail: Rail): Promise<VerifiedRail> {
    try {
      return { ...(await verifyRail(cmc, rail)), verifySource: "live" };
    } catch (err) {
      try {
        const v = await verifyRail(recorded, rail);
        log(`live identity check failed for ${rail.id} (${(err as Error).message}); using recorded CMC response`);
        return { ...v, verifySource: "recorded" };
      } catch {
        return { ...rail, cmcId: null, identity: null, verified: false, verifyReason: `CMC unreachable, retrying: ${(err as Error).message}`, verifyCall: null };
      }
    }
  }

  const rails: VerifiedRail[] = [];
  for (const r of opts.rails) {
    const v = await verifyWithFallback(r);
    rails.push(v);
    ledger.add(v.verified ? "rail_verified" : "rail_rejected", `${r.label}: ${v.verifyReason}`, { railId: r.id });
  }

  const engine = new HealthEngine(rails, opts.policy ?? DEFAULT_POLICY);
  const { restored: keptPulled } = persistRailStatus(engine, path.join(dataDir, "rail-status.json"));
  for (const id of keptPulled) ledger.add("notice", `${id} was pulled before the restart and stays pulled until you restore it`, { railId: id });
  const checkout = createCheckout({ rails, engine, ledger, payTo, products, facilitatorUrl: opts.facilitatorUrl });
  const monitor = new Monitor(cmc, engine, rails, ledger, pollSeconds);

  const publicUrl = opts.publicUrl || "http://localhost:4020";
  const secret = loadSecret(path.join(dataDir, "secret"), opts.secret);
  const alerter = new Alerter({ publicUrl, merchantName: merchant.name, secret, ...(opts.alerts ?? {}) });
  const receipts = new Receipts(secret, path.join(dataDir, "receipts.jsonl"));
  receipts.follow(ledger, engine, rails);

  const clients = new Set<Response>();
  const broadcast = (event: string, data: unknown) => {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) c.write(msg);
  };

  engine.on("event", (e: RailEvent) => {
    const symbol = rails.find((r) => r.id === e.railId)?.symbol ?? e.railId;
    if (e.type !== "rail_sample") {
      const verb: Record<string, string> = {
        rail_paused: `${symbol} pulled from checkout`,
        rail_watch: `${symbol} on watch`,
        rail_active: `${symbol} accepted`,
        rail_awaiting_restore: `${symbol} healthy again, waiting for you to restore it`,
        rail_restored: `${symbol} restored`,
      };
      ledger.add(e.type, `${verb[e.type] ?? e.type}: ${e.reason}`, { railId: e.railId, at: e.at, data: { price: e.sample?.price ?? null, source: e.sample?.source ?? null } });
    }
    broadcast("rail", { railId: e.railId, type: e.type });
    if (e.type === "rail_paused" || e.type === "rail_awaiting_restore") {
      void alerter.handle(e, symbol).then((sent) => {
        for (const a of sent) {
          const what = a.kind === "pulled" ? "was pulled" : "is ready to restore";
          ledger.add("notice", a.ok ? `Told the seller by ${a.channel}: ${symbol} ${what}` : `Couldn't send the ${a.channel} alert: ${a.detail}`, { railId: e.railId, data: { alert: a } });
        }
      });
    }
  });
  ledger.on("entry", (entry) => broadcast("ledger", entry));
  cmc.onCall((call) => broadcast("cmc", call));
  recorded.onCall((call) => broadcast("cmc", call));

  const railView = (r: VerifiedRail) => {
    const st = engine.state(r.id)!;
    const quote = quoteRail(r, products[0]?.priceUsd ?? 0, st.sample?.price ?? null);
    return {
      id: r.id,
      label: r.label,
      symbol: r.symbol,
      kind: r.kind,
      network: r.network,
      networkName: NETWORK_NAMES[r.network] ?? r.network,
      asset: r.asset,
      decimals: r.decimals,
      marketTwin: r.marketTwin ?? null,
      verified: r.verified,
      verifyReason: r.verifyReason,
      verifySource: r.verifySource ?? null,
      cmcId: r.cmcId,
      cmcName: r.identity?.name ?? null,
      accepting: engine.isAccepting(r.id),
      status: st.status,
      since: st.since,
      reason: st.reason,
      okStreak: st.okStreak,
      sample: st.sample,
      assessment: st.assessment,
      history: st.history.slice(-120),
      priceTokens: quote === null ? null : Number(quote) / 10 ** r.decimals,
    };
  };

  const router = express.Router();
  router.use(express.json());

  router.get("/state", (_req, res) => {
    res.json({
      merchant: { ...merchant, payTo, products },
      cmc: {
        access: mode === "replay" ? "replay" : cmc.access,
        mode,
        pollSeconds,
        coolingSeconds: cmc.coolingSeconds,
        lastPollAt: monitor.lastPollAt,
        lastError: monitor.lastError,
        recentCalls: [...cmc.recent, ...recorded.recent].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 25),
      },
      policy: engine.policy,
      market: { latest: monitor.market.latest, stressed: monitor.market.verdict.stressed, reasons: monitor.market.verdict.reasons, tightened: engine.tightened, drill: monitor.stressDrill, error: monitor.market.lastError },
      alerts: { channels: alerter.channels, sent: alerter.sent.slice(0, 10) },
      receipts: { count: receipts.list.length, latest: receipts.list.slice(-5).reverse() },
      rails: rails.map(railView),
      totals: ledger.totals(),
      drills: monitor.drillState(),
      ledger: ledger.entries.filter((e) => e.type !== "cmc_call").slice(-100),
    });
  });

  router.get("/events", (req, res) => {
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    res.flushHeaders();
    res.write(`event: hello\ndata: {}\n\n`);
    clients.add(res);
    const ping = setInterval(() => res.write(`: ping\n\n`), 20_000);
    req.on("close", () => {
      clearInterval(ping);
      clients.delete(res);
    });
  });

  /**
   * With adminToken set, actions that change the checkout need `Authorization: Bearer <token>`.
   * Restore links in alerts carry their own signature and don't need it. The public judge demo leaves it unset.
   */
  const requireAdmin: RequestHandler = (req, res, next) => {
    if (!opts.adminToken) return next();
    const got = req.header("authorization")?.replace(/^Bearer\s+/i, "");
    if (got === opts.adminToken) return next();
    res.status(401).json({ error: "This PayGate needs the seller's admin token for that (Authorization: Bearer ...)." });
  };
  router.post("/rails/:id/restore", requireAdmin);
  router.post("/rails/:id/pause", requireAdmin);
  router.post("/market/drill", requireAdmin);
  router.post("/drills/:railId", requireAdmin);
  router.delete("/drills/:railId", requireAdmin);

  router.post("/rails/:id/restore", (req, res) => {
    try {
      engine.restore(req.params.id, String(req.body?.by ?? "merchant"));
      res.json({ ok: true });
    } catch (err) {
      res.status(409).json({ error: (err as Error).message });
    }
  });

  router.post("/rails/:id/pause", (req, res) => {
    try {
      engine.pause(req.params.id, String(req.body?.by ?? "merchant"), String(req.body?.reason ?? "paused by hand"));
      res.json({ ok: true });
    } catch (err) {
      res.status(404).json({ error: (err as Error).message });
    }
  });

  const restoreFor = (token: string): { page: RestorePageOptions; railId?: string; httpStatus: number } => {
    const base = { merchantName: merchant.name, symbol: "", status: "", reason: "", price: null, checks: [], canRestore: false };
    const v = verifyRestoreToken(secret, token);
    if ("error" in v) return { page: { ...base, error: v.error }, httpStatus: 403 };
    const rail = rails.find((r) => r.id === v.railId);
    const st = rail ? engine.state(rail.id) : undefined;
    if (!rail || !st) return { page: { ...base, error: "This coin is no longer one of your rails." }, httpStatus: 404 };
    return {
      railId: rail.id,
      httpStatus: 200,
      page: { ...base, symbol: rail.symbol, status: st.status, reason: st.reason, price: st.sample?.price ?? null, checks: st.assessment?.checks ?? [], canRestore: st.status === "awaiting-restore" },
    };
  };

  router.get("/restore/:token", (req, res) => {
    const r = restoreFor(req.params.token);
    res.status(r.httpStatus).send(restorePage(r.page));
  });

  router.post("/restore/:token", (req, res) => {
    const r = restoreFor(req.params.token);
    if (!r.railId) return void res.status(r.httpStatus).send(restorePage(r.page));
    try {
      engine.restore(r.railId, "the seller (restore link)");
      res.send(restorePage({ ...r.page, status: "active", checks: [], canRestore: false, done: true }));
    } catch (err) {
      res.status(409).send(restorePage({ ...r.page, canRestore: false, error: (err as Error).message }));
    }
  });

  router.get("/receipts", (_req, res) => res.json({ count: receipts.list.length, receipts: receipts.list.slice(-100).reverse() }));
  router.get("/receipts.csv", (_req, res) => res.type("text/csv").attachment("paygate-receipts.csv").send(receipts.csv()));
  router.get("/receipts/:id", (req, res) => {
    const r = receipts.get(req.params.id);
    if (!r) return void res.status(404).json({ error: "no such receipt" });
    res.json({ receipt: r, signatureValid: receipts.verify(r) });
  });
  /** Anyone holding a receipt can check it was issued by this PayGate and not altered. */
  router.post("/receipts/verify", (req, res) => {
    const r = req.body as Receipt;
    if (!r || typeof r.sig !== "string") return void res.status(400).json({ error: "send a receipt JSON body" });
    res.json({ valid: receipts.verify(r) });
  });

  /** Stress drill: apply the tightened limits by hand, to show what a market crash does to the checkout. Labelled as a drill everywhere. */
  router.post("/market/drill", (req, res) => {
    const on = Boolean(req.body?.on);
    monitor.stressDrill = on;
    engine.setOverrides(on || monitor.market.verdict.stressed ? STRESS_OVERRIDES : null);
    ledger.add("notice", on ? "Stress drill on: limits tightened as if CMC showed a market crash" : "Stress drill off: limits follow CMC global data again");
    void monitor.poll();
    res.json({ ok: true, drill: on, policy: engine.policy });
  });

  /** For agents: which coins this seller takes right now, and the CMC reading behind each, before they sign anything. */
  router.get("/.well-known/paygate.json", (_req, res) => {
    res.json({
      seller: merchant.name,
      payTo,
      resources: products.map((p) => ({ method: p.method, path: p.path, priceUsd: p.priceUsd, description: p.description })),
      accepting: rails
        .filter((r) => r.verified && engine.isAccepting(r.id))
        .map((r) => {
          const st = engine.state(r.id)!;
          return { symbol: r.symbol, network: r.network, asset: r.asset, status: st.status, cmcPrice: st.sample?.price ?? null, checkedAt: st.sample?.at ?? null };
        }),
      refusing: rails.filter((r) => !r.verified || !engine.isAccepting(r.id)).map((r) => ({ symbol: r.symbol, network: r.network, asset: r.asset, reason: engine.state(r.id)?.reason ?? r.verifyReason })),
      limitsTightened: engine.tightened,
      dataSource: "CoinMarketCap",
    });
  });

  router.get("/healthz", (_req, res) => {
    const accepting = rails.filter((r) => engine.isAccepting(r.id)).length;
    res.json({ ok: true, accepting, rails: rails.length, cmcAccess: mode === "replay" ? "replay" : cmc.access, lastPollAt: monitor.lastPollAt, lastError: monitor.lastError });
  });

  /** Prometheus metrics, so a seller can graph and page on PayGate like any other service. */
  router.get("/metrics", (_req, res) => {
    const t = ledger.totals();
    const lines: string[] = [
      "# HELP paygate_rail_accepting 1 if the coin is in the checkout offer now.",
      "# TYPE paygate_rail_accepting gauge",
      ...rails.map((r) => `paygate_rail_accepting{rail="${r.id}",symbol="${r.symbol}"} ${engine.isAccepting(r.id) ? 1 : 0}`),
      "# HELP paygate_rail_price_usd Latest CoinMarketCap price for the coin.",
      "# TYPE paygate_rail_price_usd gauge",
      ...rails.flatMap((r) => {
        const p = engine.state(r.id)?.sample?.price;
        return p == null ? [] : [`paygate_rail_price_usd{rail="${r.id}",symbol="${r.symbol}"} ${p}`];
      }),
      "# TYPE paygate_payments_settled_total counter",
      `paygate_payments_settled_total ${t.settled}`,
      "# TYPE paygate_payments_refused_total counter",
      `paygate_payments_refused_total ${t.refused}`,
      "# TYPE paygate_settled_usd_total counter",
      `paygate_settled_usd_total ${t.settledUsd}`,
      "# TYPE paygate_market_stressed gauge",
      `paygate_market_stressed ${engine.tightened ? 1 : 0}`,
    ];
    res.type("text/plain; version=0.0.4").send(lines.join("\n") + "\n");
  });

  router.get("/alerts", (_req, res) => res.json({ channels: alerter.channels, publicUrl, sent: alerter.sent }));

  router.get("/scenarios", (_req, res) => {
    res.json(SCENARIOS.map((s) => ({ ...s, recorded: existsSync(path.resolve("fixtures/cmc")) })));
  });

  router.post("/drills/:railId", async (req, res) => {
    const scenario = SCENARIOS.find((s) => s.id === req.body?.scenarioId && s.drillRail === req.params.railId);
    if (!scenario) return void res.status(404).json({ error: "no drill scenario for this rail" });
    try {
      const data = await loadScenario(scenario, { replay: recorded, live: opts.cmcApiKey ? cmc : undefined });
      monitor.startDrill(req.params.railId, `${scenario.title}: ${data.coin.name} from CMC history (${data.source})`, data.points, {
        stepMs: Number(req.body?.stepMs ?? 1500),
        volumeIs24h: scenario.interval === "1d",
      });
      res.json({ ok: true, points: data.points.length, coin: data.coin, source: data.source });
    } catch (err) {
      const msg = (err as Error).message;
      const friendly =
        !opts.cmcApiKey && msg.startsWith("No recorded")
          ? "This replay needs CoinMarketCap price history, which the keyless API doesn't serve. Set CMC_API_KEY (history from /v5/cryptocurrency/ohlcv/historical) and try again."
          : `CoinMarketCap couldn't serve this history: ${msg}`;
      log(`drill ${scenario.id} unavailable: ${msg}`);
      res.status(424).json({ error: friendly });
    }
  });

  router.delete("/drills/:railId", (req, res) => {
    monitor.stopDrill(req.params.railId);
    res.json({ ok: true });
  });

  let offerCache: { at: number; report: OfferReport } | null = null;
  router.get("/cmc-offer", async (_req, res) => {
    try {
      if (!offerCache || Date.now() - offerCache.at > 120_000) {
        let report: OfferReport;
        try {
          report = await scoreCmcOffer(cmc, engine.policy);
        } catch {
          report = await scoreCmcOffer(recorded, engine.policy);
        }
        offerCache = { at: Date.now(), report };
      }
      res.json(offerCache.report);
    } catch (err) {
      res.status(502).json({ error: (err as Error).message });
    }
  });

  let retryTimer: NodeJS.Timeout | null = null;
  return {
    middleware: checkout.middleware,
    router,
    engine,
    ledger,
    monitor,
    receipts,
    rails,
    start() {
      monitor.start();
      retryTimer = setInterval(async () => {
        for (const rail of rails.filter((r) => !r.verified)) {
          const v = await verifyWithFallback(rail);
          if (v.verified) {
            Object.assign(rail, v);
            ledger.add("rail_verified", `${rail.label}: ${v.verifyReason}`, { railId: rail.id });
            void monitor.poll();
          }
        }
      }, 60_000);
    },
    stop() {
      if (retryTimer) clearInterval(retryTimer);
      monitor.stop();
    },
  };
}
