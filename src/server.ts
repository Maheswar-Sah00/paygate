import "dotenv/config";
import express from "express";
import path from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { CmcMode } from "./cmc/client.js";
import type { Product } from "./checkout.js";
import { DEMO_RAILS } from "./rails.js";
import { createPayGate } from "./paygate.js";

/** The demo seller: Priya's weather API, paid by AI agents over x402, guarded by PayGate. */
const env = process.env;
const PORT = Number(env.PORT ?? 4020);
const MODE = (env.CMC_MODE ?? "live") as CmcMode;
const POLL_SECONDS = Number(env.PAYGATE_POLL_SECONDS ?? 60);

const MERCHANT = { name: "Priya's Pinpoint Weather", tagline: "Hyperlocal forecasts for AI agents, $0.01 a call" };
const PRODUCTS: Product[] = [{ method: "GET", path: "/api/forecast", priceUsd: 0.01, description: "Hyperlocal 6-hour forecast for one city" }];

let payTo = env.MERCHANT_PAY_TO ?? "";
if (!/^0x[0-9a-fA-F]{40}$/.test(payTo)) {
  payTo = privateKeyToAccount(generatePrivateKey()).address;
  console.warn(`[paygate] MERCHANT_PAY_TO not set; using throwaway address ${payTo}`);
}

const pg = await createPayGate({
  merchant: MERCHANT,
  payTo,
  products: PRODUCTS,
  rails: DEMO_RAILS,
  cmcApiKey: env.CMC_API_KEY,
  cmcMode: MODE,
  pollSeconds: POLL_SECONDS,
  publicUrl: env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || `http://localhost:${PORT}`,
  secret: env.PAYGATE_SECRET,
  adminToken: env.PAYGATE_ADMIN_TOKEN || undefined,
  alerts: {
    resendApiKey: env.RESEND_API_KEY || undefined,
    emailTo: env.ALERT_EMAIL_TO || undefined,
    emailFrom: env.ALERT_EMAIL_FROM || undefined,
    webhookUrl: env.ALERT_WEBHOOK_URL || undefined,
  },
});

const app = express();
app.set("trust proxy", true);

/**
 * Read-only endpoints may be read from other sites: anyone for the agent preflight and health check,
 * and the listed origins (the GitHub Pages showcase) for live state. Nothing that changes the checkout.
 */
const CORS_ORIGINS = (env.PAYGATE_CORS_ORIGINS || "https://maheswar-sah00.github.io").split(",").map((s) => s.trim().replace(/\/$/, "")).filter(Boolean);
const PUBLIC_READS = new Set(["/.well-known/paygate.json", "/healthz"]);
const SHOWCASE_READS = new Set(["/state", "/cmc-offer", "/receipts"]);
app.use((req, res, next) => {
  if (req.method !== "GET") return next();
  const origin = req.header("origin")?.replace(/\/$/, "");
  if (PUBLIC_READS.has(req.path)) res.set("Access-Control-Allow-Origin", "*");
  else if (origin && SHOWCASE_READS.has(req.path) && CORS_ORIGINS.includes(origin)) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Vary", "Origin");
  }
  next();
});
app.use(express.json());
app.use(pg.middleware);
app.use(pg.router);

app.get("/api/forecast", (req, res) => {
  const city = String(req.query.city ?? "Bengaluru");
  const seed = [...city].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  const hours = Array.from({ length: 6 }, (_, i) => {
    const h = (seed >> (i * 3)) & 7;
    return { inHours: i + 1, tempC: 18 + ((seed >> i) % 12), rainChance: h * 12, wind: `${4 + h} km/h` };
  });
  res.json({ city, seller: MERCHANT.name, note: "Demo product content; the payment that unlocked it is real.", hours });
});

app.get("/judge", (_req, res) => res.sendFile(path.resolve("public/judge.html")));
app.use("/", express.static(path.resolve("public")));

const server = app.listen(PORT, () => {
  console.log(`[paygate] ${MERCHANT.name} on http://localhost:${PORT}  (dashboard: /, paid API: /api/forecast)`);
  console.log(`[paygate] CMC access: ${MODE === "replay" ? "recorded responses" : env.CMC_API_KEY ? "keyed" : "keyless"}; polling every ${POLL_SECONDS}s`);
  pg.start();
});

const shutdown = () => {
  pg.stop();
  server.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
