import "dotenv/config";
import { mkdir, writeFile } from "node:fs/promises";
import { CmcClient } from "../src/cmc/client.js";
import { DEFAULT_POLICY, HealthEngine } from "../src/health.js";
import type { Rail } from "../src/rails.js";
import { SCENARIOS, type Scenario } from "../src/scenarios.js";
import { loadScenario } from "../src/history.js";

/**
 * Replays real stablecoin depegs from CoinMarketCap history through PayGate and through a stock x402
 * checkout (which accepts any coin it lists). A sale at each CMC reading is judged on what PayGate knew
 * from the reading before it, so PayGate's one-reading lag is counted, not hidden.
 *
 * Uses recorded CMC responses in fixtures/cmc when present; otherwise needs CMC_API_KEY (Startup tier).
 */
interface Row {
  id: string;
  title: string;
  coin: string;
  source: string;
  points: number;
  control: boolean;
  firstBreach: { at: string; price: number } | null;
  pulled: { at: string; price: number } | null;
  low: number;
  end: number;
  recovered: boolean;
  offPegPoints: number;
  stockAcceptedOffPeg: number;
  paygateAcceptedOffPeg: number;
  falsePulls: number;
}

const OFF_PEG = DEFAULT_POLICY.pegPauseBps / 10_000;
const replay = new CmcClient({ mode: "replay" });
const live = process.env.CMC_API_KEY ? new CmcClient({ apiKey: process.env.CMC_API_KEY, mode: "record" }) : undefined;

async function run(s: Scenario): Promise<Row> {
  const data = await loadScenario(s, { replay, live });
  const kind: Rail["kind"] = s.symbol === "EURC" ? "priced" : "usd-stable";
  const rail: Rail = { id: s.id, label: s.title, network: "history", asset: data.coin.slug, symbol: s.symbol, decimals: 6, kind, eip712: { name: "", version: "" } };
  const engine = new HealthEngine([rail], { ...DEFAULT_POLICY, humanRestore: true });

  let firstBreach: Row["firstBreach"] = null;
  let pulled: Row["pulled"] = null;
  let offPegPoints = 0;
  let stockAcceptedOffPeg = 0;
  let paygateAcceptedOffPeg = 0;
  let falsePulls = 0;

  engine.on("event", (e) => {
    if (e.type === "rail_paused" && e.sample?.price != null) {
      pulled ??= { at: e.at, price: e.sample.price };
      if (s.control) falsePulls++;
    }
  });

  data.points.forEach((p, i) => {
    const offPeg = kind === "usd-stable" && Math.abs(p.price - 1) >= OFF_PEG;
    if (offPeg) {
      offPegPoints++;
      firstBreach ??= { at: p.at, price: p.price };
      stockAcceptedOffPeg++;
      if (i > 0 && engine.isAccepting(rail.id)) paygateAcceptedOffPeg++;
    }
    engine.ingest(rail.id, { at: p.at, price: p.price, volume24h: s.interval === "1d" ? p.volume : null, marketCap: p.marketCap, pctChange1h: null, lastUpdated: p.at, source: "replay" }, new Date(p.at));
  });

  const prices = data.points.map((p) => p.price);
  const end = prices.at(-1) ?? NaN;
  return {
    id: s.id,
    title: s.title,
    coin: `${data.coin.name} (${data.coin.slug})`,
    source: data.source,
    points: data.points.length,
    control: Boolean(s.control),
    firstBreach,
    pulled,
    low: Math.min(...prices),
    end,
    recovered: kind === "priced" || Math.abs(end - 1) < OFF_PEG,
    offPegPoints,
    stockAcceptedOffPeg,
    paygateAcceptedOffPeg,
    falsePulls,
  };
}

const rows: Row[] = [];
const failures: Array<{ id: string; error: string }> = [];
for (const s of SCENARIOS) {
  try {
    rows.push(await run(s));
  } catch (err) {
    failures.push({ id: s.id, error: (err as Error).message });
  }
}

const events = rows.filter((r) => !r.control && r.firstBreach);
const controls = rows.filter((r) => r.control);
const summary = {
  generatedAt: new Date().toISOString(),
  policy: { pegPauseBps: DEFAULT_POLICY.pegPauseBps, minVolume24hUsd: DEFAULT_POLICY.minVolume24hUsd },
  depegs: events.length,
  stockAcceptedOffPeg: events.reduce((a, r) => a + r.stockAcceptedOffPeg, 0),
  paygateAcceptedOffPeg: events.reduce((a, r) => a + r.paygateAcceptedOffPeg, 0),
  neverRecovered: events.filter((r) => !r.recovered).map((r) => ({ id: r.id, end: r.end })),
  controlPoints: controls.reduce((a, r) => a + r.points, 0),
  controlFalsePulls: controls.reduce((a, r) => a + r.falsePulls, 0),
};

await mkdir("results", { recursive: true });
await writeFile("results/backtest.json", JSON.stringify({ summary, rows, failures }, null, 2));

const fmt = (n: number | undefined) => (n === undefined || !Number.isFinite(n) ? "–" : `$${n.toFixed(4)}`);
const lines = [
  "| Event | CMC readings | First reading past 0.5% | PayGate pulled it at | Low | End of window | Stock checkout took off-peg | PayGate took off-peg |",
  "|---|---|---|---|---|---|---|---|",
  ...rows.map((r) =>
    r.control
      ? `| ${r.title} | ${r.points} | – | ${r.falsePulls ? `${r.falsePulls} false pull(s)` : "never pulled"} | ${fmt(r.low)} | ${fmt(r.end)} | – | – |`
      : `| ${r.title} | ${r.points} | ${r.firstBreach ? `${fmt(r.firstBreach.price)} on ${r.firstBreach.at.slice(0, 10)}` : "none"} | ${r.pulled ? `${fmt(r.pulled.price)} on ${r.pulled.at.slice(0, 10)}` : "–"} | ${fmt(r.low)} | ${fmt(r.end)}${r.recovered ? "" : " (never recovered)"} | ${r.stockAcceptedOffPeg} | ${r.paygateAcceptedOffPeg} |`,
  ),
];
const md = [
  "# Backtest: real stablecoin depegs from CoinMarketCap history",
  "",
  `Generated ${summary.generatedAt}. Every price comes from \`/v5/cryptocurrency/ohlcv/historical\`; each daily candle is replayed as its open, high, low and close, in the order CMC timestamped them.`,
  "",
  `**${summary.depegs} depegs.** A stock x402 checkout accepted the coin at ${summary.stockAcceptedOffPeg} off-peg readings. PayGate accepted it at ${summary.paygateAcceptedOffPeg} (a sale is judged on the reading before it). ${summary.neverRecovered.length} of these coins never came back to $1 inside the window.`,
  "",
  `**False alarms:** ${summary.controlFalsePulls} pulls across ${summary.controlPoints} readings of healthy coins.`,
  "",
  ...lines,
  "",
  failures.length ? `Not run: ${failures.map((f) => `${f.id} (${f.error})`).join("; ")}` : "",
].join("\n");
await writeFile("results/backtest.md", md);
console.log(md);
