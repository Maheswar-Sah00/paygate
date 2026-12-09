import "dotenv/config";
import { CmcClient } from "../src/cmc/client.js";
import { quotesLatest } from "../src/cmc/api.js";
import { DEMO_RAILS, verifyRail } from "../src/rails.js";
import { scoreCmcOffer } from "../src/cmcOffer.js";
import { DEFAULT_POLICY } from "../src/health.js";
import { SCENARIOS } from "../src/scenarios.js";
import { loadScenario } from "../src/history.js";

/**
 * Records real CMC responses into fixtures/cmc so the demo, tests and backtest replay without a key.
 *   npm run record -- rails      rail identities + one quotes call (keyless OK)
 *   npm run record -- offer      CoinMarketCap's own x402 offer, scored (keyless OK)
 *   npm run record -- history    every scenario's OHLCV history (needs a Startup-tier key)
 */
const what = process.argv.slice(2);
const want = (k: string) => what.length === 0 || what.includes(k);
const cmc = new CmcClient({ apiKey: process.env.CMC_API_KEY, mode: "record" });
const replay = new CmcClient({ mode: "replay" });
console.log(`CMC access: ${cmc.access}`);

if (want("rails")) {
  const verified = [];
  for (const r of DEMO_RAILS) {
    const v = await verifyRail(cmc, r);
    verified.push(v);
    console.log(`${v.verified ? "OK " : "NO "} ${r.label.padEnd(24)} ${v.verifyReason}`);
  }
  const ids = verified.map((v) => v.cmcId).filter((x): x is number => x !== null);
  const { quotes, call } = await quotesLatest(cmc, ids);
  for (const q of quotes.values()) console.log(`    ${q.symbol.padEnd(5)} $${q.price?.toFixed(5)}  vol ${q.volume24h?.toFixed(0)}  (${call.endpoint} @ ${call.cmcTimestamp})`);
}

if (want("offer")) {
  const report = await scoreCmcOffer(cmc, DEFAULT_POLICY);
  console.log(`\nCoinMarketCap x402 offer (${report.rows.length} rails):`);
  for (const r of report.rows) {
    console.log(
      `  ${r.networkName.padEnd(10)} ${r.tokenName.padEnd(28)} ${String(r.amountTokens ?? "?").padEnd(6)} ${r.identity ? `CMC ${r.identity.symbol}` : "unknown"}  $${r.price?.toFixed(4) ?? "?"}  ${r.assessment?.level ?? "-"}`,
    );
  }
}

if (want("history")) {
  if (!process.env.CMC_API_KEY) {
    console.log("\nSkipping history: /v5/cryptocurrency/ohlcv/historical needs CMC_API_KEY (Startup tier or above).");
  } else {
    for (const s of SCENARIOS) {
      try {
        const data = await loadScenario(s, { replay, live: cmc });
        console.log(`  ${s.id.padEnd(20)} ${data.coin.name} (${data.coin.slug}) ${data.points.length} points [${data.source}]`);
      } catch (err) {
        console.log(`  ${s.id.padEnd(20)} FAILED ${(err as Error).message}`);
      }
    }
  }
}
