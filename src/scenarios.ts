/**
 * Real stablecoin depegs, replayed from CoinMarketCap history. Dates are the public record of each
 * event; prices always come from CMC (quotes or OHLCV history), never from this file.
 */
export interface Scenario {
  id: string;
  symbol: string;
  /** Substring of the CMC name, to pick the right coin when a symbol is shared. */
  nameHint: string;
  title: string;
  timeStart: string;
  timeEnd: string;
  interval: "1d" | "4h" | "1h";
  /** Which demo rail this scenario can drive in a drill. */
  drillRail?: string;
  /** Healthy control windows measure false alarms instead of catches. */
  control?: boolean;
  /** "quotes": /v2/cryptocurrency/quotes/historical (free key). Default: OHLCV (paid plan). */
  history?: "quotes" | "ohlcv";
}

export const SCENARIOS: Scenario[] = [
  { id: "usd1-nov28-2026", symbol: "USD1", nameHint: "World Liberty", title: "USD1 falls to $0.967, 28 November 2026", timeStart: "2026-11-27T18:00:00Z", timeEnd: "2026-11-29T06:00:00Z", interval: "1h", history: "quotes", drillRail: "usdc-base-sepolia" },
  { id: "usdc-svb-2023", symbol: "USDC", nameHint: "USDC", title: "USDC and the Silicon Valley Bank weekend, March 2023", timeStart: "2023-03-08", timeEnd: "2023-03-16", interval: "1d", drillRail: "usdc-base-sepolia" },
  { id: "dai-svb-2023", symbol: "DAI", nameHint: "Dai", title: "DAI follows USDC down, March 2023", timeStart: "2023-03-08", timeEnd: "2023-03-16", interval: "1d" },
  { id: "frax-svb-2023", symbol: "FRAX", nameHint: "Frax", title: "FRAX in the SVB weekend, March 2023", timeStart: "2023-03-08", timeEnd: "2023-03-16", interval: "1d" },
  { id: "ust-collapse-2022", symbol: "USTC", nameHint: "Terra", title: "TerraUSD (UST) collapse, May 2022", timeStart: "2022-05-05", timeEnd: "2022-05-20", interval: "1d" },
  { id: "usdd-2022", symbol: "USDD", nameHint: "USDD", title: "USDD slips below $1, June 2022", timeStart: "2022-06-10", timeEnd: "2022-06-25", interval: "1d" },
  { id: "husd-2022", symbol: "HUSD", nameHint: "HUSD", title: "HUSD loses its peg, August 2022", timeStart: "2022-08-05", timeEnd: "2022-08-15", interval: "1d" },
  { id: "usdr-2023", symbol: "USDR", nameHint: "Real USD", title: "Real USD (USDR) run, October 2023", timeStart: "2023-10-08", timeEnd: "2023-10-16", interval: "1d" },
  { id: "tusd-2024", symbol: "TUSD", nameHint: "TrueUSD", title: "TrueUSD wobble, January 2024", timeStart: "2024-01-12", timeEnd: "2024-01-22", interval: "1d" },
  { id: "susd-2025", symbol: "SUSD", nameHint: "sUSD", title: "Synthetix sUSD depeg, April 2025", timeStart: "2025-04-01", timeEnd: "2025-04-30", interval: "1d" },
  { id: "usde-oct-2025", symbol: "USDE", nameHint: "Ethena", title: "Ethena USDe in the October 10 crash, 2025", timeStart: "2025-10-08", timeEnd: "2025-10-14", interval: "1d" },
  { id: "xusd-2025", symbol: "XUSD", nameHint: "Stream", title: "Stream Finance xUSD collapse, November 2025", timeStart: "2025-11-01", timeEnd: "2025-11-12", interval: "1d" },
  { id: "deusd-2025", symbol: "DEUSD", nameHint: "Elixir", title: "Elixir deUSD collapse, November 2025", timeStart: "2025-11-03", timeEnd: "2025-11-14", interval: "1d" },
  // Inside the last 12 months, so a lower CMC plan can replay them. Reported in the press; CMC's data decides what the backtest shows.
  { id: "usr-mar-2026", symbol: "USR", nameHint: "Resolv", title: "Resolv USR drop, March 2026", timeStart: "2026-03-01", timeEnd: "2026-03-31", interval: "1d" },
  { id: "usd1-nov-2026", symbol: "USD1", nameHint: "World Liberty", title: "USD1 dip, late November 2026 (a coin CMC's own x402 checkout offers)", timeStart: "2026-11-24", timeEnd: "2026-12-04", interval: "1d" },
  { id: "usdc-2024-control", symbol: "USDC", nameHint: "USDC", title: "USDC through 2024 (healthy control)", timeStart: "2024-01-01", timeEnd: "2024-12-31", interval: "1d", control: true },
  { id: "usdt-2024-control", symbol: "USDT", nameHint: "Tether", title: "USDT through 2024 (healthy control)", timeStart: "2024-01-01", timeEnd: "2024-12-31", interval: "1d", control: true },
  { id: "eurc-2025-control", symbol: "EURC", nameHint: "EURC", title: "EURC through 2025 (healthy control, priced rail)", timeStart: "2025-01-01", timeEnd: "2025-12-31", interval: "1d", control: true },
];
