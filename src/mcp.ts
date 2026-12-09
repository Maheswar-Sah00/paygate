/**
 * PayGate as MCP tools, so an AI agent (Claude, or any MCP client) can work the checkout guard.
 *
 *   claude mcp add paygate -- npx tsx src/mcp.ts          (PAYGATE_URL defaults to http://localhost:4020)
 *
 * Buyer agents get a preflight: which coins a PayGate seller takes right now, with CMC's price behind each.
 * Seller agents can read state, pull a coin and read evidence. There is deliberately no restore tool:
 * an agent may take a coin off sale, but only a person can put one back (the seller's dashboard or restore link).
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const BASE = (process.env.PAYGATE_URL ?? "http://localhost:4020").replace(/\/$/, "");

async function call(pathname: string, init: RequestInit = {}): Promise<unknown> {
  const headers = new Headers(init.headers);
  if (process.env.PAYGATE_ADMIN_TOKEN) headers.set("Authorization", `Bearer ${process.env.PAYGATE_ADMIN_TOKEN}`);
  const res = await fetch(`${BASE}${pathname}`, { ...init, headers });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON; return the text.
  }
  if (!res.ok) throw new Error(`${pathname} returned ${res.status}: ${typeof body === "string" ? body : JSON.stringify(body)}`);
  return body;
}

const asText = (v: unknown) => ({ content: [{ type: "text" as const, text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }] });

export function buildServer(): McpServer {
  const server = new McpServer({ name: "paygate", version: "1.0.0" });

  server.registerTool(
    "paygate_preflight",
    {
      title: "Which coins does this seller take right now?",
      description:
        "Before paying an x402 seller that runs PayGate, read which coins it accepts right now and CoinMarketCap's price behind each, plus the coins it is refusing and why. Pass the seller's base URL, or omit it for the local PayGate.",
      inputSchema: { sellerUrl: z.string().url().optional().describe("Seller base URL, e.g. https://paygate.fly.dev") },
    },
    async ({ sellerUrl }) => {
      if (!sellerUrl) return asText(await call("/.well-known/paygate.json"));
      const res = await fetch(`${sellerUrl.replace(/\/$/, "")}/.well-known/paygate.json`);
      if (!res.ok) throw new Error(`${sellerUrl} does not publish /.well-known/paygate.json (HTTP ${res.status})`);
      return asText(await res.json());
    },
  );

  server.registerTool(
    "paygate_status",
    {
      title: "Checkout status",
      description: "Every coin's status (accepting, watch, pulled, awaiting restore), the reason, CoinMarketCap price and checks, whether market stress has tightened the limits, and payment totals.",
      inputSchema: {},
    },
    async () => {
      const s = (await call("/state")) as {
        rails: Array<{ symbol: string; status: string; reason: string; sample?: { price: number | null } | null; assessment?: { checks: Array<{ id: string; level: string; message: string }> } | null }>;
        market: unknown;
        totals: unknown;
        cmc: { access: string; lastPollAt: string | null; lastError: string | null };
      };
      return asText({
        coins: s.rails.map((r) => ({ symbol: r.symbol, status: r.status, reason: r.reason, cmcPrice: r.sample?.price ?? null, checks: r.assessment?.checks.map((c) => `${c.level}: ${c.message}`) ?? [] })),
        market: s.market,
        totals: s.totals,
        cmc: s.cmc,
      });
    },
  );

  server.registerTool(
    "paygate_pull_coin",
    {
      title: "Pull a coin from checkout",
      description:
        "Take a coin off sale now, e.g. on news the market has not priced yet. Agents are offered the other coins. Only a person can restore it afterwards; there is no tool for that.",
      inputSchema: { railId: z.string().describe("Rail id from paygate_status, e.g. usdc-base-sepolia"), reason: z.string().min(3).describe("Why, in one line") },
      annotations: { destructiveHint: true },
    },
    async ({ railId, reason }) => {
      await call(`/rails/${encodeURIComponent(railId)}/pause`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ by: "an AI agent (MCP)", reason }) });
      return asText(`${railId} pulled: ${reason}. A person must restore it from the dashboard (${BASE}/) or the restore link PayGate sends.`);
    },
  );

  server.registerTool(
    "paygate_evidence",
    {
      title: "CoinMarketCap calls behind the decisions",
      description: "The most recent CoinMarketCap API calls PayGate made: endpoint, parameters, HTTP status, CMC timestamp and credits.",
      inputSchema: {},
    },
    async () => {
      const s = (await call("/state")) as { cmc: { recentCalls: unknown[] } };
      return asText(s.cmc.recentCalls);
    },
  );

  server.registerTool(
    "paygate_receipts",
    {
      title: "Payment receipts",
      description: "Signed receipts for recent payments, each with the CoinMarketCap evidence the coin was accepted on.",
      inputSchema: {},
    },
    async () => asText(await call("/receipts")),
  );

  server.registerTool(
    "paygate_score_cmc_offer",
    {
      title: "Score CoinMarketCap's own x402 offer",
      description: "Read CoinMarketCap's own x402 payment offer (7 coin and chain options) and score each coin with PayGate's rules, using CMC market and on-chain data.",
      inputSchema: {},
    },
    async () => asText(await call("/cmc-offer")),
  );

  return server;
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("src/mcp.ts")) {
  await buildServer().connect(new StdioServerTransport());
}
