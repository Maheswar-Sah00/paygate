# Who else is building (DoraHacks, Build with CMC Round 2)

Pulled 2026-12-08 from https://dorahacks.io/hackathon/coinmarketcap-api-202611/buidl (DoraHacks API, hackathon 2466).

**105 builds**: AI Agents and Automation 38, Data and Visualisation 24, Markets and Trading Tools 22, Real World Assets 21. 67 have a live site, 104 a demo video.

## Closest to PayGate

| Build | Track | What it does | Site | Repo | Overlap with PayGate |
|---|---|---|---|---|---|
| Rifyuh | AI | Before an agent pays, reads CMC's x402 menu (all 7 options), scores each stablecoin with CMC DEX 7-day wicks, hourly quotes, liquidity, holders and CMC security data, hard rules + spending caps, simulates the signature, pays gaslessly, on-chain receipt | https://rifyuh.vercel.app/ | https://github.com/webski101/rifyuh | **High.** Same CMC x402 offer, buyer side. Richer data than ours: it rejects U on BNB (DEX $1.4553) and USDC on BNB (51 bps) where our check says healthy |
| CMCSentinel | AI | "Agent execution risk firewall": scores top 25 coins 0–100 on liquidity, volatility, dilution, dominance; PASS/CAUTION/BLOCK gate before signing; MCP server on Cloudflare | https://cmcsentinel.admin-null0.workers.dev | https://github.com/AdminNull0/cmc-sentinel | Medium. Gatekeeper role, but generic coins and orders, not payments |
| CMC Agent Tools | AI | MCP server + x402 pay-per-call micro-API selling CMC data (Arc testnet) | https://cmc-agent-tools.vercel.app/health | https://github.com/XirGabby/cmc-agent-tools | Low. A seller over x402, with no coin-health guard |
| Pegwatch | RWA | The real price of a dollar, tokenized stock or gold where you are; 3D globe | https://pegwatch.fyra.fun/ | https://github.com/4n0nn43x/pegwatch | Low. Peg viewing, not acting |
| Safe Harbour | Data | Replay a year of saving in cash, stablecoins, gold, BTC with a trust check | https://safeharbour-phi.vercel.app/ | https://github.com/0xNexuz/safeharbour | Low |

## The polish bar (best-looking or best-argued entries seen)

| Build | Track | Why it stands out | Site |
|---|---|---|---|
| Successor (edycutjong) | AI | Dedicated /judge page, "2-minute path, no login, no keys", agent proposes and code checks with named rules, receipts with copyable curl | https://successor.edycu.dev/judge |
| NetMint (same builder) | RWA | "One click. One verdict. The two rows that prove it." Editorial serif design, /judge path, receipts | https://netmint.edycu.dev/judge |
| Drogue | Markets | Minimal premium landing page, "Hold the bag. Short its shadow." | https://drogue-two.vercel.app |
| Crash Test | Markets | "Would your Aave loan have survived the last ten crashes?" Fill-in-the-sentence input, replay of real crashes | https://crash-test-weld.vercel.app |
| Aktuari | Data | Headline statistic as the hero: "Of every 1,000 assets… 398 were still ranked 2 years later" | https://aktuari.sasateguh.com |
| Who Took It (Autopsy) | Markets | 3D hero art, "Who took your money?" | https://autopsy.187.127.137.136.sslip.io/ |

## Crowd shape

- About 15 MCP servers or "market brief" agents (cmc-mcp, RegimeMCP, MarketReceipt MCP, CMC Market Brief Agent, Market Weather Agent, muse-cmc-agent, CoinTrac MCP and others).
- About 20 RWA spread, peg or wrapper comparisons (RWA Radar x2, RWA Lens x2, wrapper-check, wrapwise, Parallax, Signal Desk, ParValue, RWA Parity, Kyrionym and others).
- About 15 screeners and dashboards (CoinScope, Soda Screener, Momentum Screener, CMC Market Pulse x2 and others).
- Receipts or evidence for every CMC call are now standard: Rifyuh, Successor, NetMint, MarketReceipt, GIO, CheckTheMarket all show them.
