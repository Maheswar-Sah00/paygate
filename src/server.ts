import "dotenv/config";
import express, { type Response } from "express";
import path from "node:path";
import { existsSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { CmcClient, type CmcMode } from "./cmc/client.js";
import { createCheckout, quoteRail, type Product } from "./checkout.js";
import { DEFAULT_POLICY, HealthEngine, type RailEvent } from "./health.js";
import { Ledger } from "./ledger.js";
import { Monitor } from "./monitor.js";
import { DEMO_RAILS, NETWORK_NAMES, verifyRail, type VerifiedRail } from "./rails.js";
import { SCENARIOS } from "./scenarios.js";
import { loadScenario } from "./history.js";
import { scoreCmcOffer, type OfferReport } from "./cmcOffer.js";
import { persistRailStatus } from "./railStore.js";
import { Alerter, loadSecret, verifyRestoreToken } from "./alerts.js";
import { restorePage, type RestorePageOptions } from "./restorePage.js";
import { Receipts, type Receipt } from "./receipts.js";
import { STRESS_OVERRIDES } from "./marketStress.js";

const env = process.env;
const PORT = Number(env.PORT ?? 4020);
const POLL_SECONDS = Number(env.PAYGATE_POLL_SECONDS ?? 60);
const MODE = (env.CMC_MODE ?? "live") as CmcMode;

const MERCHANT = { name: "Priya's Pinpoint Weather", tagline: "Hyperlocal forecasts for AI agents, $0.01 a call" };
const PRODUCTS: Product[] = [{ method: "GET", path: "/api/forecast", priceUsd: 0.01, description: "Hyperlocal 6-hour forecast for one city" }];

let payTo = env.MERCHANT_PAY_TO ?? "";
if (!/^0x[0-9a-fA-F]{40}$/.test(payTo)) {
  payTo = privateKeyToAccount(generatePrivateKey()).address;
  console.warn(`[paygate] MERCHANT_PAY_TO not set; using throwaway address ${payTo}`);
}

const ledger = new Ledger(path.resolve("data/ledger.jsonl"));
const cmc = new CmcClient({ apiKey: env.CMC_API_KEY, mode: MODE, evidenceFile: path.resolve("data/evidence/cmc-calls.jsonl") });
const recorded = new CmcClient({ mode: "replay" });

async function verifyWithFallback(rail: (typeof DEMO_RAILS)[number]): Promise<VerifiedRail> {
  try {
    return { ...(await verifyRail(cmc, rail)), verifySource: "live" };
  } catch (err) {
    try {
      const v = await verifyRail(recorded, rail);
      console.warn(`[paygate] live identity check failed for ${rail.id} (${(err as Error).message}); using recorded CMC response`);
      return { ...v, verifySource: "recorded" };
    } catch {
      return { ...rail, cmcId: null, identity: null, verified: false, verifyReason: `CMC unreachable, retrying: ${(err as Error).message}`, verifyCall: null };
    }
  }
}

const rails: VerifiedRail[] = [];
for (const r of DEMO_RAILS) {
  const v = await verifyWithFallback(r);
  rails.push(v);
  ledger.add(v.verified ? "rail_verified" : "rail_rejected", `${r.label}: ${v.verifyReason}`, { railId: r.id });
}

const retryTimer = setInterval(async () => {
  for (const rail of rails.filter((r) => !r.verified)) {
    const v = await verifyWithFallback(rail);
    if (v.verified) {
      Object.assign(rail, v);
      ledger.add("rail_verified", `${rail.label}: ${v.verifyReason}`, { railId: rail.id });
      void monitor.poll();
    }
  }
}, 60_000);

const engine = new HealthEngine(rails, DEFAULT_POLICY);
const { restored: keptPulled } = persistRailStatus(engine, path.resolve("data/rail-status.json"));
for (const id of keptPulled) ledger.add("notice", `${id} was pulled before the restart and stays pulled until you restore it`, { railId: id });
const checkout = createCheckout({ rails, engine, ledger, payTo, products: PRODUCTS });
const monitor = new Monitor(cmc, engine, rails, ledger, POLL_SECONDS);

const PUBLIC_URL = env.PUBLIC_URL || `http://localhost:${PORT}`;
const SECRET = loadSecret(path.resolve("data/secret"), env.PAYGATE_SECRET);
const alerter = new Alerter({
  publicUrl: PUBLIC_URL,
  merchantName: MERCHANT.name,
  resendApiKey: env.RESEND_API_KEY,
  emailTo: env.ALERT_EMAIL_TO,
  emailFrom: env.ALERT_EMAIL_FROM || undefined,
  webhookUrl: env.ALERT_WEBHOOK_URL || undefined,
  secret: SECRET,
});

const receipts = new Receipts(SECRET, path.resolve("data/receipts.jsonl"));
receipts.follow(ledger, engine, rails);

const clients = new Set<Response>();
function broadcast(event: string, data: unknown): void {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) c.write(msg);
}

engine.on("event", (e: RailEvent) => {
  if (e.type !== "rail_sample") {
    const label = rails.find((r) => r.id === e.railId)?.symbol ?? e.railId;
    const verb: Record<string, string> = {
      rail_paused: `${label} pulled from checkout`,
      rail_watch: `${label} on watch`,
      rail_active: `${label} accepted`,
      rail_awaiting_restore: `${label} healthy again, waiting for you to restore it`,
      rail_restored: `${label} restored`,
    };
    ledger.add(e.type, `${verb[e.type] ?? e.type}: ${e.reason}`, { railId: e.railId, at: e.at, data: { price: e.sample?.price ?? null, source: e.sample?.source ?? null } });
  }
  broadcast("rail", { railId: e.railId, type: e.type });
  if (e.type === "rail_paused" || e.type === "rail_awaiting_restore") {
    const symbol = rails.find((r) => r.id === e.railId)?.symbol ?? e.railId;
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

const app = express();
app.use(express.json());
app.use(checkout.middleware);

app.get("/api/forecast", (req, res) => {
  const city = String(req.query.city ?? "Bengaluru");
  const seed = [...city].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  const hours = Array.from({ length: 6 }, (_, i) => {
    const h = (seed >> (i * 3)) & 7;
    return { inHours: i + 1, tempC: 18 + ((seed >> i) % 12), rainChance: h * 12, wind: `${4 + h} km/h` };
  });
  res.json({ city, seller: MERCHANT.name, note: "Demo product content; the payment that unlocked it is real.", hours });
});

function railView(r: VerifiedRail) {
  const st = engine.state(r.id)!;
  const quote = quoteRail(r, PRODUCTS[0].priceUsd, st.sample?.price ?? null);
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
}

app.get("/state", (_req, res) => {
  res.json({
    merchant: { ...MERCHANT, payTo, products: PRODUCTS },
    cmc: { access: MODE === "replay" ? "replay" : cmc.access, mode: MODE, pollSeconds: POLL_SECONDS, lastPollAt: monitor.lastPollAt, lastError: monitor.lastError, recentCalls: [...cmc.recent, ...recorded.recent].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 25) },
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

app.get("/events", (req, res) => {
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

app.post("/rails/:id/restore", (req, res) => {
  try {
    engine.restore(req.params.id, String(req.body?.by ?? "merchant"));
    res.json({ ok: true });
  } catch (err) {
    res.status(409).json({ error: (err as Error).message });
  }
});

app.post("/rails/:id/pause", (req, res) => {
  try {
    engine.pause(req.params.id, String(req.body?.by ?? "merchant"), String(req.body?.reason ?? "paused by hand"));
    res.json({ ok: true });
  } catch (err) {
    res.status(404).json({ error: (err as Error).message });
  }
});

function restoreFor(token: string): { page: RestorePageOptions; railId?: string; httpStatus: number } {
  const base = { merchantName: MERCHANT.name, symbol: "", status: "", reason: "", price: null, checks: [], canRestore: false };
  const v = verifyRestoreToken(SECRET, token);
  if ("error" in v) return { page: { ...base, error: v.error }, httpStatus: 403 };
  const rail = rails.find((r) => r.id === v.railId);
  const st = rail ? engine.state(rail.id) : undefined;
  if (!rail || !st) return { page: { ...base, error: "This coin is no longer one of your rails." }, httpStatus: 404 };
  return {
    railId: rail.id,
    httpStatus: 200,
    page: { ...base, symbol: rail.symbol, status: st.status, reason: st.reason, price: st.sample?.price ?? null, checks: st.assessment?.checks ?? [], canRestore: st.status === "awaiting-restore" },
  };
}

app.get("/restore/:token", (req, res) => {
  const r = restoreFor(req.params.token);
  res.status(r.httpStatus).send(restorePage(r.page));
});

app.post("/restore/:token", (req, res) => {
  const r = restoreFor(req.params.token);
  if (!r.railId) return void res.status(r.httpStatus).send(restorePage(r.page));
  try {
    engine.restore(r.railId, "the seller (restore link)");
    res.send(restorePage({ ...r.page, status: "active", checks: [], canRestore: false, done: true }));
  } catch (err) {
    res.status(409).send(restorePage({ ...r.page, canRestore: false, error: (err as Error).message }));
  }
});

app.get("/receipts", (_req, res) => res.json({ count: receipts.list.length, receipts: receipts.list.slice(-100).reverse() }));
app.get("/receipts.csv", (_req, res) => res.type("text/csv").attachment("paygate-receipts.csv").send(receipts.csv()));
app.get("/receipts/:id", (req, res) => {
  const r = receipts.get(req.params.id);
  if (!r) return void res.status(404).json({ error: "no such receipt" });
  res.json({ receipt: r, signatureValid: receipts.verify(r) });
});
/** Anyone holding a receipt can check it was issued by this PayGate and not altered. */
app.post("/receipts/verify", (req, res) => {
  const r = req.body as Receipt;
  if (!r || typeof r.sig !== "string") return void res.status(400).json({ error: "send a receipt JSON body" });
  res.json({ valid: receipts.verify(r) });
});

/** Stress drill: apply the tightened limits by hand, to show what a market crash does to the checkout. Labelled as a drill everywhere. */
app.post("/market/drill", (req, res) => {
  const marketDrill = Boolean(req.body?.on);
  monitor.stressDrill = marketDrill;
  engine.setOverrides(marketDrill || monitor.market.verdict.stressed ? STRESS_OVERRIDES : null);
  ledger.add("notice", marketDrill ? "Stress drill on: limits tightened as if CMC showed a market crash" : "Stress drill off: limits follow CMC global data again");
  void monitor.poll();
  res.json({ ok: true, drill: marketDrill, policy: engine.policy });
});

/** For agents: which coins this seller takes right now, and the CMC reading behind each, before they sign anything. */
app.get("/.well-known/paygate.json", (_req, res) => {
  res.json({
    seller: MERCHANT.name,
    payTo,
    resources: PRODUCTS.map((p) => ({ method: p.method, path: p.path, priceUsd: p.priceUsd, description: p.description })),
    accepting: rails.filter((r) => r.verified && engine.isAccepting(r.id)).map((r) => {
      const st = engine.state(r.id)!;
      return { symbol: r.symbol, network: r.network, asset: r.asset, status: st.status, cmcPrice: st.sample?.price ?? null, checkedAt: st.sample?.at ?? null };
    }),
    refusing: rails.filter((r) => !r.verified || !engine.isAccepting(r.id)).map((r) => ({ symbol: r.symbol, network: r.network, asset: r.asset, reason: engine.state(r.id)?.reason ?? r.verifyReason })),
    limitsTightened: engine.tightened,
    dataSource: "CoinMarketCap",
  });
});

app.get("/healthz", (_req, res) => {
  const accepting = rails.filter((r) => engine.isAccepting(r.id)).length;
  res.status(200).json({ ok: true, accepting, rails: rails.length, cmcAccess: MODE === "replay" ? "replay" : cmc.access, lastPollAt: monitor.lastPollAt, lastError: monitor.lastError });
});

/** Prometheus metrics, so a seller can graph and page on PayGate like any other service. */
app.get("/metrics", (_req, res) => {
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
    "# TYPE paygate_cmc_calls_recent gauge",
    `paygate_cmc_calls_recent ${cmc.recent.length}`,
  ];
  res.type("text/plain; version=0.0.4").send(lines.join("\n") + "\n");
});

app.get("/alerts", (_req, res) => res.json({ channels: alerter.channels, publicUrl: PUBLIC_URL, sent: alerter.sent }));

app.get("/scenarios", (_req, res) => {
  res.json(SCENARIOS.map((s) => ({ ...s, recorded: existsSync(path.resolve("fixtures/cmc")) })));
});

app.post("/drills/:railId", async (req, res) => {
  const scenario = SCENARIOS.find((s) => s.id === req.body?.scenarioId && s.drillRail === req.params.railId);
  if (!scenario) return void res.status(404).json({ error: "no drill scenario for this rail" });
  try {
    const data = await loadScenario(scenario, { replay: recorded, live: env.CMC_API_KEY ? cmc : undefined });
    monitor.startDrill(req.params.railId, `${scenario.title}: ${data.coin.name} from CMC history (${data.source})`, data.points, { stepMs: Number(req.body?.stepMs ?? 1500), volumeIs24h: scenario.interval === "1d" });
    res.json({ ok: true, points: data.points.length, coin: data.coin, source: data.source });
  } catch (err) {
    const msg = (err as Error).message;
    const friendly = !env.CMC_API_KEY && msg.startsWith("No recorded")
      ? "This replay needs CoinMarketCap price history, which the keyless API doesn't serve. Set CMC_API_KEY (history from /v5/cryptocurrency/ohlcv/historical) and try again."
      : `CoinMarketCap couldn't serve this history: ${msg}`;
    console.warn(`[paygate] drill ${scenario.id} unavailable: ${msg}`);
    res.status(424).json({ error: friendly });
  }
});

app.delete("/drills/:railId", (req, res) => {
  monitor.stopDrill(req.params.railId);
  res.json({ ok: true });
});

let offerCache: { at: number; report: OfferReport } | null = null;
app.get("/cmc-offer", async (_req, res) => {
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

app.get("/judge", (_req, res) => res.sendFile(path.resolve("public/judge.html")));
app.use("/", express.static(path.resolve("public")));

const server = app.listen(PORT, () => {
  console.log(`[paygate] ${MERCHANT.name} on http://localhost:${PORT}  (dashboard: /, paid API: /api/forecast)`);
  console.log(`[paygate] CMC access: ${MODE === "replay" ? "recorded responses" : cmc.access}; polling every ${POLL_SECONDS}s`);
  monitor.start();
});

const shutdown = () => {
  clearInterval(retryTimer);
  monitor.stop();
  server.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
