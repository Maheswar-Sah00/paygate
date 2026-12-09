import type { CmcCall, CmcClient } from "./client.js";

/** One coin's market state, normalised from /v3/cryptocurrency/quotes/latest. */
export interface CoinQuote {
  id: number;
  symbol: string;
  name: string;
  price: number | null;
  volume24h: number | null;
  marketCap: number | null;
  pctChange1h: number | null;
  pctChange24h: number | null;
  lastUpdated: string | null;
  tags: string[];
}

interface V3QuoteItem {
  id: number;
  name: string;
  symbol: string;
  tags?: Array<string | { slug?: string }>;
  quote?: Array<{
    id?: number;
    symbol?: string;
    price?: number | null;
    volume_24h?: number | null;
    market_cap?: number | null;
    percent_change_1h?: number | null;
    percent_change_24h?: number | null;
    last_updated?: string | null;
  }>;
  last_updated?: string;
}

const USD_ID = 2781;

export async function quotesLatest(cmc: CmcClient, ids: number[]): Promise<{ quotes: Map<number, CoinQuote>; call: CmcCall }> {
  const res = await cmc.get<V3QuoteItem[]>("/v3/cryptocurrency/quotes/latest", { id: [...new Set(ids)].join(","), convert_id: USD_ID });
  const quotes = new Map<number, CoinQuote>();
  for (const item of res.data ?? []) {
    const usd = item.quote?.find((q) => q.id === USD_ID || q.symbol === "USD") ?? item.quote?.[0];
    quotes.set(item.id, {
      id: item.id,
      symbol: item.symbol,
      name: item.name,
      price: usd?.price ?? null,
      volume24h: usd?.volume_24h ?? null,
      marketCap: usd?.market_cap ?? null,
      pctChange1h: usd?.percent_change_1h ?? null,
      pctChange24h: usd?.percent_change_24h ?? null,
      lastUpdated: usd?.last_updated ?? item.last_updated ?? null,
      tags: (item.tags ?? []).map((t) => (typeof t === "string" ? t : t.slug ?? "")).filter(Boolean),
    });
  }
  return { quotes, call: res.call };
}

/** How a coin is trading on-chain right now, from CMC's DEX data (/v1/dex/token). */
export interface DexReading {
  price: number | null;
  high24h: number | null;
  low24h: number | null;
  liquidityUsd: number | null;
  /** When CMC last priced this token on-chain. */
  pricedAt: string | null;
  platform: string;
  address: string;
}

interface DexTokenData {
  sym?: string;
  p?: string | number;
  ph24h?: string | number;
  pl24h?: string | number;
  liqUsd?: string | number;
  pt?: string | number;
}

/** CMC's DEX platform names for the chains PayGate knows. */
export const DEX_PLATFORMS: Record<string, string> = { "eip155:8453": "base", "eip155:56": "bsc", "eip155:1": "ethereum" };

const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

export function toDexReading(d: DexTokenData | null | undefined, platform: string, address: string): DexReading | null {
  if (!d) return null;
  const pt = num(d.pt);
  return { price: num(d.p), high24h: num(d.ph24h), low24h: num(d.pl24h), liquidityUsd: num(d.liqUsd), pricedAt: pt ? new Date(pt).toISOString() : null, platform, address };
}

export async function dexToken(cmc: CmcClient, network: string, address: string): Promise<{ dex: DexReading | null; call: CmcCall }> {
  const platform = DEX_PLATFORMS[network];
  if (!platform) throw new Error(`CMC DEX data has no platform for ${network}`);
  const res = await cmc.get<DexTokenData>("/v1/dex/token", { platform, address: address.toLowerCase() });
  return { dex: toDexReading(res.data, platform, address), call: res.call };
}

/** CMC's canonical identity for a token contract (/v2/cryptocurrency/info?address=). */
export interface CoinIdentity {
  id: number;
  symbol: string;
  name: string;
  slug: string;
  category: string | null;
  tags: string[];
  contracts: Array<{ address: string; platform: string }>;
}

interface V2InfoItem {
  id: number;
  name: string;
  symbol: string;
  slug: string;
  category?: string;
  tags?: string[] | null;
  platform?: { name?: string; token_address?: string } | null;
  contract_address?: Array<{ contract_address?: string; platform?: { name?: string; coin?: { name?: string } } }>;
}

export async function identifyContract(cmc: CmcClient, address: string): Promise<{ identity: CoinIdentity | null; call: CmcCall }> {
  try {
    const res = await cmc.get<Record<string, V2InfoItem>>("/v2/cryptocurrency/info", { address, skip_invalid: "true" });
    const item = Object.values(res.data ?? {})[0];
    if (!item) return { identity: null, call: res.call };
    return { identity: toIdentity(item), call: res.call };
  } catch (err) {
    // CMC answers 400 "Invalid value for address" for contracts it does not track: that is a "not found", not an outage.
    const call = (err as { call?: CmcCall }).call;
    if (call && call.httpStatus === 400) return { identity: null, call };
    throw err;
  }
}

function toIdentity(item: V2InfoItem): CoinIdentity {
  const contracts = (item.contract_address ?? [])
    .filter((c) => c.contract_address)
    .map((c) => ({ address: c.contract_address!, platform: c.platform?.name ?? c.platform?.coin?.name ?? "" }));
  if (item.platform?.token_address) contracts.push({ address: item.platform.token_address, platform: item.platform.name ?? "" });
  return { id: item.id, symbol: item.symbol, name: item.name, slug: item.slug, category: item.category ?? null, tags: item.tags ?? [], contracts };
}

/**
 * Every coin CMC lists under a symbol, with its contract list. Used when the address lookup fails:
 * the contract must still appear in CMC's own contract list for the coin to be trusted.
 */
export async function identifyBySymbol(cmc: CmcClient, symbol: string): Promise<{ identities: CoinIdentity[]; call: CmcCall }> {
  const res = await cmc.get<Record<string, V2InfoItem | V2InfoItem[]>>("/v2/cryptocurrency/info", { symbol });
  const raw = Object.values(res.data ?? {}).flatMap((v) => (Array.isArray(v) ? v : [v]));
  return { identities: raw.map(toIdentity), call: res.call };
}

export interface MapEntry {
  id: number;
  name: string;
  symbol: string;
  slug: string;
  is_active: number;
  rank?: number | null;
}

/** Resolve a symbol through CMC's canonical ID map, including coins that are no longer active. */
export async function mapSymbol(cmc: CmcClient, symbol: string): Promise<{ entries: MapEntry[]; call: CmcCall }> {
  const res = await cmc.get<MapEntry[]>("/v1/cryptocurrency/map", { symbol, listing_status: "active,inactive,untracked" });
  return { entries: res.data ?? [], call: res.call };
}

/** One point of history: price at a moment, with the market context CMC recorded. */
export interface HistoryPoint {
  at: string;
  price: number;
  volume: number | null;
  marketCap: number | null;
}

/**
 * Daily or intraday history from /v5/cryptocurrency/ohlcv/historical (Startup plan and up).
 * Each candle becomes up to four timestamped points (open, high, low, close) ordered by the
 * times CMC recorded for them, so a replay sees the low at the moment it happened.
 */
export async function ohlcvHistory(
  cmc: CmcClient,
  slug: string,
  opts: { interval: "1h" | "4h" | "1d"; timeStart: string; timeEnd: string },
): Promise<{ points: HistoryPoint[]; call: CmcCall }> {
  const res = await cmc.get<Array<Array<number | string | null>>>("/v5/cryptocurrency/ohlcv/historical", {
    slug,
    interval: opts.interval,
    time_start: opts.timeStart,
    time_end: opts.timeEnd,
  });
  return { points: candlesToPoints(res.data ?? []), call: res.call };
}

/**
 * Price history from /v2/cryptocurrency/quotes/historical. The free Basic key serves this one
 * (daily for a year, hourly for a month), where OHLCV needs a paid plan. Volume is CMC's 24h volume.
 */
export async function quotesHistory(
  cmc: CmcClient,
  id: number,
  opts: { interval: "1h" | "4h" | "1d"; timeStart: string; timeEnd: string },
): Promise<{ points: HistoryPoint[]; call: CmcCall }> {
  type Q = { timestamp: string; quote: { USD: { price: number | null; volume_24h: number | null; market_cap: number | null } } };
  const res = await cmc.get<{ quotes?: Q[] } | Record<string, { quotes?: Q[] }>>("/v2/cryptocurrency/quotes/historical", {
    id: String(id),
    interval: { "1h": "hourly", "4h": "4h", "1d": "daily" }[opts.interval],
    time_start: opts.timeStart,
    time_end: opts.timeEnd,
    count: "1000",
  });
  const d = res.data as Record<string, unknown> | null;
  const quotes = ((d && "quotes" in d ? d.quotes : (d?.[String(id)] as { quotes?: Q[] } | undefined)?.quotes) ?? []) as Q[];
  const points = quotes
    .filter((q) => typeof q.quote?.USD?.price === "number")
    .map((q) => ({ at: q.timestamp, price: q.quote.USD.price as number, volume: q.quote.USD.volume_24h ?? null, marketCap: q.quote.USD.market_cap ?? null }));
  return { points, call: res.call };
}

export function candlesToPoints(candles: Array<Array<number | string | null>>): HistoryPoint[] {
  const points: HistoryPoint[] = [];
  for (const c of candles) {
    const [open, high, low, close, volume, marketCap, openTime, highTime, lowTime, closeTime] = c;
    const vol = typeof volume === "number" ? volume : null;
    const mc = typeof marketCap === "number" ? marketCap : null;
    const raw: Array<[unknown, unknown]> = [
      [openTime, open],
      [highTime, high],
      [lowTime, low],
      [closeTime, close],
    ];
    const candlePoints = raw
      .filter(([t, p]) => typeof t === "string" && typeof p === "number")
      .map(([t, p]) => ({ at: t as string, price: p as number, volume: vol, marketCap: mc }))
      .sort((a, b) => a.at.localeCompare(b.at));
    points.push(...candlePoints);
  }
  return points;
}
