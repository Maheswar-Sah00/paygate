import type { CmcCall, CmcClient } from "./cmc/client.js";
import { identifyBySymbol, identifyContract, type CoinIdentity } from "./cmc/api.js";

/**
 * A payment rail: one asset on one network that a seller accepts over x402.
 * "usd-stable" rails must hold $1. "priced" rails (EURC) are converted at CMC's live price.
 */
export interface Rail {
  id: string;
  label: string;
  network: string;
  asset: string;
  symbol: string;
  decimals: number;
  kind: "usd-stable" | "priced";
  eip712: { name: string; version: string };
  /** Mainnet contract CMC tracks for this rail. Testnet tokens have no market, so they are scored by their mainnet twin. */
  marketTwin?: { network: string; asset: string };
}

export interface VerifiedRail extends Rail {
  cmcId: number | null;
  identity: CoinIdentity | null;
  verified: boolean;
  verifyReason: string;
  verifyCall: CmcCall | null;
  /** Where the identity check came from: a live CMC call or a recorded CMC response. */
  verifySource?: "live" | "recorded";
}

const PLATFORM_NAMES: Record<string, string[]> = {
  "eip155:1": ["ethereum"],
  "eip155:8453": ["base"],
  "eip155:56": ["bnb", "bsc", "binance"],
  "eip155:137": ["polygon"],
  "eip155:42161": ["arbitrum"],
  "eip155:10": ["optimism"],
};

export const NETWORK_NAMES: Record<string, string> = {
  "eip155:8453": "Base",
  "eip155:84532": "Base Sepolia",
  "eip155:56": "BNB Chain",
  "eip155:1": "Ethereum",
};

export const BASE_SEPOLIA = "eip155:84532";

export const DEMO_RAILS: Rail[] = [
  {
    id: "usdc-base-sepolia",
    label: "USDC on Base Sepolia",
    network: BASE_SEPOLIA,
    asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    symbol: "USDC",
    decimals: 6,
    kind: "usd-stable",
    eip712: { name: "USDC", version: "2" },
    marketTwin: { network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
  },
  {
    id: "eurc-base-sepolia",
    label: "EURC on Base Sepolia",
    network: BASE_SEPOLIA,
    asset: "0x808456652fdb597867f38412077A9182bf77359F",
    symbol: "EURC",
    decimals: 6,
    kind: "priced",
    eip712: { name: "EURC", version: "2" },
    marketTwin: { network: "eip155:8453", asset: "0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42" },
  },
];

/**
 * Ask CMC who a rail's contract really is. A rail is only trusted when CMC maps the
 * contract to a coin with the same symbol on the expected chain.
 */
export async function verifyRail(cmc: CmcClient, rail: Rail): Promise<VerifiedRail> {
  const target = rail.marketTwin ?? { network: rail.network, asset: rail.asset };
  let { identity, call } = await identifyContract(cmc, target.asset);
  let via = "";
  if (!identity) {
    // CMC's address lookup fails for some coins it does list (e.g. EURC). Fall back to the symbol,
    // and still require this exact contract in CMC's contract list for that coin.
    const bySymbol = await identifyBySymbol(cmc, rail.symbol);
    call = bySymbol.call;
    identity = bySymbol.identities.find((i) => i.contracts.some((c) => c.address.toLowerCase() === target.asset.toLowerCase())) ?? null;
    via = " (matched by symbol; CMC's address lookup failed for this contract)";
  }
  if (!identity) {
    return { ...rail, cmcId: null, identity: null, verified: false, verifyReason: `CMC does not list contract ${short(target.asset)} for any ${rail.symbol}`, verifyCall: call };
  }
  if (identity.symbol.toUpperCase() !== rail.symbol.toUpperCase()) {
    return {
      ...rail,
      cmcId: identity.id,
      identity,
      verified: false,
      verifyReason: `CMC says ${short(target.asset)} is ${identity.symbol} (${identity.name}), not ${rail.symbol}`,
      verifyCall: call,
    };
  }
  const platforms = PLATFORM_NAMES[target.network] ?? [];
  const onChain = identity.contracts.some(
    (c) => c.address.toLowerCase() === target.asset.toLowerCase() && (platforms.length === 0 || platforms.some((p) => c.platform.toLowerCase().includes(p))),
  );
  if (!onChain && identity.contracts.length > 0) {
    return {
      ...rail,
      cmcId: identity.id,
      identity,
      verified: false,
      verifyReason: `CMC lists ${identity.symbol} but not at ${short(target.asset)} on ${NETWORK_NAMES[target.network] ?? target.network}`,
      verifyCall: call,
    };
  }
  return {
    ...rail,
    cmcId: identity.id,
    identity,
    verified: true,
    verifyReason: `CMC #${identity.id} ${identity.name} on ${NETWORK_NAMES[target.network] ?? target.network}${via}`,
    verifyCall: call,
  };
}

export function short(addr: string): string {
  return addr.length > 12 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr;
}

export function railKey(network: string, asset: string): string {
  return `${network}|${asset.toLowerCase()}`;
}
