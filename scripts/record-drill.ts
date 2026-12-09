import "dotenv/config";
import { CmcClient } from "../src/cmc/client.js";
import { SCENARIOS } from "../src/scenarios.js";
import { loadScenario } from "../src/history.js";

/** Records the real CMC history behind each drill the free key can fetch (quotes history), so it replays without a key. */
const cmc = new CmcClient({ apiKey: process.env.CMC_API_KEY, mode: "record" });
const replay = new CmcClient({ mode: "replay" });
for (const s of SCENARIOS.filter((x) => x.history === "quotes")) {
  const d = await loadScenario(s, { replay, live: cmc });
  const p = d.points.map((x) => x.price);
  console.log(`${s.id}: ${d.coin.name}, ${d.points.length} points [${d.source}], low $${Math.min(...p).toFixed(4)}, ${d.points[0]?.at} to ${d.points.at(-1)?.at}`);
  const r = await loadScenario(s, { replay });
  console.log(`  replays without a key: ${r.points.length} points`);
}
