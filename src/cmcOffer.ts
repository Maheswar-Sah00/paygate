import { createPublicClient, http, parseAbi, type Chain } from "viem";
import { base, bsc } from "viem/chains";
import { decodePaymentRequiredHeader } from "@x402/core/http";
import type { CmcClient } from "./cmc/client.js";
import { dexToken, identifyBySymbol, identifyContract, quotesLatest, type CoinIdentity, type DexReading } from "./cmc/api.js";
import { assess, type Assessment, type HealthPolicy } from "./health.js";
import { NETWORK_NAMES, short } from "./rails.js";

export const CMC_X402_URL = "https://pro-api.coinmarketcap.com/x402/v3/cryptocurrency/quotes/latest?id=1";

export interface OfferRow {
  network: string;
  networkName: string;
  asset: string;
  assetShort: string;
  tokenName: string;
  transferMethod: string;
  payTo: string;
  amountAtomic: string;
  decimals: number | null;
  amountTokens: number | null;
  identity: Pick<CoinIdentity, "id" | "symbol" | "name"> | null;
  verified: boolean;
  verifyReason: string;
  price: number | null;
  volume24h: number | null;
  costUsd: number | null;
  /** On-chain price, 24h range and liquidity for this contract, from CMC DEX data. */
  dex: DexReading | null;
  assessment: Assessment | null;
}

export interface OfferReport {
  fetchedAt: string;
  url: string;
  resource: string;
  httpStatus: number;
  rows: OfferRow[];
  best: OfferRow | null;
}

const CHAINS: Record<string, Chain> = { "eip155:8453": base, "eip155:56": bsc };
const erc20 = parseAbi(["function decimals() view returns (uint8)", "function symbol() view returns (string)"]);
const decimalsCache = new Map<string, number>();

async function readSymbol(network: string, asset: string): Promise<string | null> {
  const chain = CHAINS[network];
  if (!chain) return null;
  try {
    return String(await createPublicClient({ chain, transport: http() }).readContract({ address: asset as `0x${string}`, abi: erc20, functionName: "symbol" }));
  } catch {
    return null;
  }
}

async function readDecimals(network: string, asset: string): Promise<number | null> {
  const key = `${network}|${asset.toLowerCase()}`;
  if (decimalsCache.has(key)) return decimalsCache.get(key)!;
  const chain = CHAINS[network];
  if (!chain) return null;
  try {
    const d = Number(await createPublicClient({ chain, transport: http() }).readContract({ address: asset as `0x${string}`, abi: erc20, functionName: "decimals" }));
    decimalsCache.set(key, d);
    return d;
  } catch {
    return null;
  }
}

/**
 * Fetch CoinMarketCap's own x402 offer (a free 402 challenge, no payment is made) and score every rail it
 * offers with CMC data: who the token contract really is, whether the coin holds $1, and what the call costs.
 */
export async function scoreCmcOffer(cmc: CmcClient, policy: HealthPolicy, fetchImpl: typeof fetch = fetch): Promise<OfferReport> {
  const res = await fetchImpl(CMC_X402_URL);
  const header = res.headers.get("payment-required");
  if (res.status !== 402 || !header) throw new Error(`Expected a 402 challenge from CMC x402, got HTTP ${res.status}`);
  const pr = decodePaymentRequiredHeader(header);

  const uniqueAssets = [...new Map(pr.accepts.map((a) => [`${a.network}|${a.asset.toLowerCase()}`, a])).values()];
  const identities = new Map<string, { identity: CoinIdentity | null; verified: boolean; reason: string }>();
  for (const a of uniqueAssets) {
    let { identity } = await identifyContract(cmc, a.asset);
    if (!identity) {
      // Same CMC address-lookup gap as for EURC: fall back to the token's on-chain symbol and require the contract in CMC's list.
      const symbol = await readSymbol(a.network, a.asset);
      if (symbol) identity = (await identifyBySymbol(cmc, symbol)).identities.find((i) => i.contracts.some((c) => c.address.toLowerCase() === a.asset.toLowerCase())) ?? null;
    }
    const onChain = identity?.contracts.some((c) => c.address.toLowerCase() === a.asset.toLowerCase()) ?? false;
    identities.set(`${a.network}|${a.asset.toLowerCase()}`, {
      identity,
      verified: Boolean(identity && onChain),
      reason: identity ? (onChain ? `CMC #${identity.id} ${identity.name}` : `CMC knows ${identity.symbol} but not this contract`) : `CMC does not track ${short(a.asset)}`,
    });
  }

  const ids = [...identities.values()].map((v) => v.identity?.id).filter((x): x is number => typeof x === "number");
  const { quotes } = ids.length ? await quotesLatest(cmc, ids) : { quotes: new Map() };
  const now = new Date();

  // Where each coin actually trades: CMC's on-chain price and 24h range for this exact contract on this chain.
  const dexByAsset = new Map<string, DexReading | null>();
  for (const a of uniqueAssets) {
    try {
      dexByAsset.set(`${a.network}|${a.asset.toLowerCase()}`, (await dexToken(cmc, a.network, a.asset)).dex);
    } catch {
      dexByAsset.set(`${a.network}|${a.asset.toLowerCase()}`, null);
    }
  }

  const rows: OfferRow[] = [];
  for (const a of pr.accepts) {
    const idn = identities.get(`${a.network}|${a.asset.toLowerCase()}`)!;
    const q = idn.identity ? quotes.get(idn.identity.id) : undefined;
    const decimals = await readDecimals(a.network, a.asset);
    const amountTokens = decimals === null ? null : Number(a.amount) / 10 ** decimals;
    const dex = dexByAsset.get(`${a.network}|${a.asset.toLowerCase()}`) ?? null;
    const assessment = q
      ? assess({ kind: "usd-stable", symbol: q.symbol }, { at: now.toISOString(), price: q.price, volume24h: q.volume24h, marketCap: q.marketCap, pctChange1h: q.pctChange1h, lastUpdated: q.lastUpdated, source: "live", dex }, policy, now)
      : null;
    rows.push({
      network: a.network,
      networkName: NETWORK_NAMES[a.network] ?? a.network,
      asset: a.asset,
      assetShort: short(a.asset),
      tokenName: String(a.extra?.name ?? "?"),
      transferMethod: String(a.extra?.assetTransferMethod ?? "eip3009"),
      payTo: a.payTo,
      amountAtomic: a.amount,
      decimals,
      amountTokens,
      identity: idn.identity ? { id: idn.identity.id, symbol: idn.identity.symbol, name: idn.identity.name } : null,
      verified: idn.verified,
      verifyReason: idn.reason,
      price: q?.price ?? null,
      volume24h: q?.volume24h ?? null,
      costUsd: amountTokens !== null && q?.price ? amountTokens * q.price : null,
      dex,
      assessment,
    });
  }

  const rankLevel = { ok: 0, watch: 1, pause: 2 } as const;
  const healthy = rows.filter((r) => r.verified && r.assessment && r.assessment.level !== "pause");
  healthy.sort((x, y) => rankLevel[x.assessment!.level] - rankLevel[y.assessment!.level] || Math.abs((x.price ?? 0) - 1) - Math.abs((y.price ?? 0) - 1) || (y.volume24h ?? 0) - (x.volume24h ?? 0));

  return { fetchedAt: now.toISOString(), url: CMC_X402_URL, resource: pr.resource?.url ?? CMC_X402_URL, httpStatus: res.status, rows, best: healthy[0] ?? null };
}
