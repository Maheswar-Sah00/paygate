import "dotenv/config";
import { mkdir, writeFile } from "node:fs/promises";
import { CmcClient } from "../src/cmc/client.js";
import { scoreCmcOffer } from "../src/cmcOffer.js";
import { DEFAULT_POLICY } from "../src/health.js";

/**
 * Score CoinMarketCap's own x402 checkout: fetch the free 402 challenge (nothing is paid), identify every
 * coin it offers with CMC, and run each through PayGate's health checks. Writes results/cmc-offer.{json,md}.
 */
const cmc = new CmcClient({ apiKey: process.env.CMC_API_KEY, mode: process.env.CMC_MODE === "replay" ? "replay" : "record" });
const report = await scoreCmcOffer(cmc, DEFAULT_POLICY);

await mkdir("results", { recursive: true });
await writeFile("results/cmc-offer.json", JSON.stringify(report, null, 2));

const word = (r: (typeof report.rows)[number]) => (!r.verified ? "unverified" : r.assessment?.level === "ok" ? "healthy" : r.assessment?.level ?? "unknown");
const md = [
  "# CoinMarketCap's x402 offer, scored by PayGate",
  "",
  `Fetched ${report.fetchedAt} from \`${report.url}\` (HTTP ${report.httpStatus}, a free 402 challenge; nothing was paid).`,
  "",
  "| Chain | Token the server names | Transfer | CMC identity | Price | On-chain now | On-chain 24h range | Cost of one call | PayGate |",
  "|---|---|---|---|---|---|---|---|---|",
  ...report.rows.map((r) =>
    `| ${r.networkName} | ${r.tokenName} | ${r.transferMethod} | ${r.identity ? `#${r.identity.id} ${r.identity.name} (${r.identity.symbol})` : r.verifyReason} | ${r.price == null ? "–" : `$${r.price.toFixed(4)}`} | ${r.dex?.price == null ? "–" : `$${r.dex.price.toFixed(4)}`} | ${r.dex?.low24h == null || r.dex.high24h == null ? "–" : `$${r.dex.low24h.toFixed(4)} to $${r.dex.high24h.toFixed(4)}`} | ${r.costUsd == null ? "–" : `$${r.costUsd.toFixed(4)}`} | ${word(r)}${r === report.best ? ", best rail" : ""}${r.assessment && r.assessment.level !== "ok" ? `: ${r.assessment.headline}` : ""} |`,
  ),
  "",
  `Pay-to address in the live offer: \`${report.rows[0]?.payTo ?? "–"}\`.`,
].join("\n");
await writeFile("results/cmc-offer.md", md);
console.log(md);
