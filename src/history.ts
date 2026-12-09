import { CmcClient } from "./cmc/client.js";
import { mapSymbol, ohlcvHistory, quotesHistory, type HistoryPoint, type MapEntry } from "./cmc/api.js";
import type { Scenario } from "./scenarios.js";

export interface ScenarioData {
  scenario: Scenario;
  coin: MapEntry;
  points: HistoryPoint[];
  source: "recorded" | "live";
}

/** Pick the coin CMC means by this symbol, using the name hint when several coins share it. */
export function pickCoin(entries: MapEntry[], nameHint: string): MapEntry | null {
  const hint = nameHint.toLowerCase();
  const named = entries.filter((e) => e.name.toLowerCase().includes(hint) || e.slug.toLowerCase().includes(hint));
  const pool = named.length ? named : entries;
  if (!pool.length) return null;
  return [...pool].sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9))[0];
}

/**
 * Load a scenario's real CMC history: recorded responses first (so anyone can replay without a key),
 * then the live API (quotes history on any key; OHLCV needs a Startup-tier key).
 */
export async function loadScenario(scenario: Scenario, clients: { replay: CmcClient; live?: CmcClient }): Promise<ScenarioData> {
  const attempt = async (cmc: CmcClient, source: ScenarioData["source"]): Promise<ScenarioData> => {
    const { entries } = await mapSymbol(cmc, scenario.symbol);
    const coin = pickCoin(entries, scenario.nameHint);
    if (!coin) throw new Error(`CMC has no coin for ${scenario.symbol} (${scenario.nameHint})`);
    const window = { interval: scenario.interval, timeStart: scenario.timeStart, timeEnd: scenario.timeEnd };
    // Quotes history works on the free Basic key; OHLCV (open/high/low/close times) needs a paid plan.
    const { points } = scenario.history === "quotes" ? await quotesHistory(cmc, coin.id, window) : await ohlcvHistory(cmc, coin.slug, window);
    return { scenario, coin, points, source };
  };
  try {
    return await attempt(clients.replay, "recorded");
  } catch (err) {
    if (!clients.live) throw err;
    return attempt(clients.live, "live");
  }
}
