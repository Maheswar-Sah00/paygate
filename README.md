# PayGate

**Agents check what they pay with. PayGate checks what you get paid in.**

A checkout guard for people who sell to AI agents. When a stablecoin starts to break, PayGate pulls it from your x402 payment offer, using live CoinMarketCap market and on-chain data. Agents still buying are handed a fresh offer in a coin that is holding, so the sale goes through.

Buyer-side tools help an agent pick a safe coin before it pays. The seller is the one left holding the coin afterwards, and a seller can't rely on every buyer running one. PayGate sits on the seller's side of the checkout: it decides what the seller will accept, refuses payments already in flight in a pulled coin, and waits for the seller to bring a coin back.

Track: **AI Agents and Automation**, Build with CMC: API Hackathon.

---

## The problem, in one sentence

An AI agent can pay you $0.01 in a dollar coin that is quietly worth $0.88, and a stock x402 checkout takes it.

x402 lets any API charge agents per call in stablecoins. A seller lists the coins they accept, and the checkout accepts any of them, at face value, whatever the market is doing. In March 2023 USDC traded well under a dollar for a weekend. In 2022 UST went to zero over a few days. A checkout never looks.

## What PayGate does

Meet Priya. She sells hyperlocal weather forecasts to AI agents for $0.01 a call, paid over x402 in USDC or EURC on Base.

1. **Every minute PayGate asks CoinMarketCap about each coin she accepts:** price against its peg, 1-hour move, 24-hour volume, market cap, and how fresh the data is. Every 10 minutes it also reads CMC's on-chain data for the exact contract (`/v1/dex/token`): where the coin trades on-chain right now, its 24-hour on-chain range, and pool liquidity. A coin can look fine in the market quote while it breaks on-chain; PayGate pulls it on either.
2. **One bad reading and the coin is pulled from the offer.** Agents asking for a forecast get a 402 that lists only healthy coins. A buyer that already signed a payment in the pulled coin is refused at verify and again at settle (x402 server hooks `onBeforeVerify` / `onBeforeSettle`), with a fresh offer to pay in a coin that is holding.
3. **EURC is charged in dollars at CMC's live price**, so a euro coin earns Priya exactly $0.01, not €0.01.
4. **A pulled coin never comes back on its own.** After 3 healthy readings in a row it waits for Priya to press Restore. That holds across restarts too: a coin pulled before the server restarts stays pulled.
5. **Priya hears about it at once.** She gets an email (through Resend) or a Slack/Discord message when a coin is pulled, saying why. When the coin is healthy again, a second message carries a one-tap **Restore** link. The link is signed, works for that coin only, and expires after 24 hours.
6. **When the whole market is falling, the limits tighten.** PayGate reads CMC's global metrics every 15 minutes (total market cap change, stablecoin supply) and, with a key, the CMC Fear & Greed index. In a crash or extreme fear, a coin is pulled at 0.3% off its peg instead of 0.5%. Stablecoins break in market-wide stress (USDC in March 2023, UST in May 2022), so that is when the checkout should be strictest.
7. **Every payment gets a signed receipt** with the CMC evidence it was accepted on: price, CMC response timestamp, on-chain reading and every check. Priya can export receipts as CSV for her books, and anyone holding a receipt can verify it at `/receipts/verify`.
8. **No data means no sale in that coin.** If CMC can't be reached or the data goes stale, the coin pauses (fails closed).

The model of who a coin is comes from CMC too: every rail's contract must be confirmed by CoinMarketCap as the coin it claims to be, on the chain it claims, before PayGate will offer it.

**Who decides what:** the thresholds are code, not prompts (`src/health.ts`, `DEFAULT_POLICY`); the refusals happen in the payment flow, not in a report afterwards; a person (Priya) confirms every return to service.

## Judges: start here

```bash
git clone <this repo> && cd paygate
npm install
npm start            # dashboard on http://localhost:4020
```

Then open **http://localhost:4020/judge**: a 30-second path that asks the paid API for a forecast, pulls USDC, and asks again, so you see the 402 offer change. No wallet needed.

It runs on CMC's Keyless Public API with no key. Keyless access is rate-limited (error 1022); when that happens PayGate pauses every coin rather than trust missing data, and the judge page shows why. For an uninterrupted run, set a free CMC key in `.env` (`CMC_API_KEY`).

What to try on the dashboard, in order:

| | Do this | You should see |
|---|---|---|
| 1 | Open http://localhost:4020 | USDC and EURC scored live by CMC, each with its CMC identity check |
| 2 | Press **Pull by hand** on USDC | Headline changes to "USDC pulled. Agents are paying in EURC." |
| 3 | `npm run agent` (needs a funded test wallet, see below) | Payments land in the feed with Base Sepolia transaction links, paid in EURC |
| 4 | Wait for 3 healthy CMC readings (about 3 minutes), then press **Restore USDC** | USDC waits for you, then goes back on offer |
| 5 | Press **Replay USD1, 28 Nov** on the USDC card (recorded, no key needed) | USD1's real hourly CMC prices from 28 November 2026 (low $0.9666) replayed through the USDC rail; the coin is pulled as it breaks |
| 6 | Scroll to **CoinMarketCap's own checkout** | CMC's own x402 offer (7 coin and chain options) scored by PayGate, live |
| 7 | Open **Evidence** | Every CMC API call behind the decisions: endpoint, parameters, HTTP status, CMC timestamp, credits |

Tests: `npm test` (36 tests, including an end-to-end x402 payment with the real x402 client against a fake facilitator, refused when the coin is pulled).

## Add PayGate to your own x402 API

PayGate is a drop-in for any Express seller. Three lines around your existing routes:

```ts
import { createPayGate, DEMO_RAILS } from "./src/index.js";

const pg = await createPayGate({
  merchant: { name: "My API" },
  payTo: "0xYourAddress",
  products: [{ method: "GET", path: "/api/thing", priceUsd: 0.01, description: "One thing" }],
  rails: DEMO_RAILS,                 // or your own coins and chains
  cmcApiKey: process.env.CMC_API_KEY,
  alerts: { resendApiKey: process.env.RESEND_API_KEY, emailTo: "you@example.com" },
});
app.use(express.json(), pg.middleware, pg.router);
app.get("/api/thing", handler);     // now paid, only in coins CMC says are holding
pg.start();
```

The full example is `examples/minimal-seller.ts`. The router adds:

| Route | For |
|---|---|
| `GET /.well-known/paygate.json` | Agents: which coins this seller takes right now and the CMC price behind each, before they sign anything |
| `GET /state`, `GET /events` | The dashboard: full state, and a live event stream |
| `POST /rails/:id/pause`, `POST /rails/:id/restore` | Pull a coin by hand; restore one that is waiting |
| `GET /restore/:token` | The signed one-tap restore page linked from alerts |
| `GET /receipts`, `GET /receipts.csv`, `GET /receipts/:id`, `POST /receipts/verify` | Signed receipts with CMC evidence |
| `POST /market/drill` | Stress drill: apply the tightened limits as if CMC showed a crash (labelled as a drill in the ledger) |
| `GET /cmc-offer` | CMC's own x402 offer, scored |
| `GET /healthz`, `GET /metrics` | Uptime checks and Prometheus metrics (coins accepting, prices, payments settled and refused, market stress) |

Set `adminToken` (or `PAYGATE_ADMIN_TOKEN`) and pulling, restoring and drills need `Authorization: Bearer <token>`. Restore links in alerts carry their own signature.

### For AI agents: MCP tools

`npm run mcp` starts an MCP server (stdio) over a running PayGate (`PAYGATE_URL`, default `http://localhost:4020`). Add it to Claude Code with `claude mcp add paygate -- npx tsx src/mcp.ts`.

| Tool | Does |
|---|---|
| `paygate_preflight` | For a buying agent: which coins a PayGate seller takes right now, CMC's price behind each, and what it refuses and why |
| `paygate_status` | Every coin's status, reason, CMC price and checks; market stress; payment totals |
| `paygate_pull_coin` | Take a coin off sale now, with a reason |
| `paygate_evidence` | The CoinMarketCap calls behind the decisions |
| `paygate_receipts` | Signed receipts with CMC evidence |
| `paygate_score_cmc_offer` | Score CoinMarketCap's own x402 offer |

There is no restore tool, on purpose. An agent can take a coin off sale, but only a person can put one back.

### Deploy

**Server on Render** (free, no card). `render.yaml` is a Render Blueprint:

1. In Render: **New > Blueprint**, pick this repo.
2. Fill in the secrets it asks for: `CMC_API_KEY`, `PUBLIC_URL` (the service's own `https://….onrender.com` URL), `PAYGATE_CORS_ORIGINS` (the GitHub Pages URL), and optionally `RESEND_API_KEY` and `ALERT_EMAIL_TO`.
3. Deploy. The free plan sleeps after 15 minutes without visits and wakes in about a minute; while asleep it makes no CMC calls.

The free plan has no persistent disk, so the ledger, receipts and rail status start fresh after the service sleeps or redeploys. `PAYGATE_SECRET` is set in Render, so restore links and receipt signatures stay valid. A paid instance with a disk, or the included `Dockerfile` and `fly.toml`, keeps everything.

**Showcase on GitHub Pages.** `site/` is a static page with the product running live inside it: it reads the Render server's state, and shows a dated snapshot of real CMC data while the server wakes. `.github/workflows/pages.yml` publishes it on every push. Set the Render URL in `site/config.js`, and in the repo choose **Settings > Pages > Source: GitHub Actions**.

### Optional: real payments on Base Sepolia

```bash
npm run wallets      # writes AGENT_PRIVATE_KEY and MERCHANT_PAY_TO to .env (gitignored)
```
Fund the agent address with test USDC and EURC at https://faucet.circle.com (Base Sepolia), then `npm run agent`. Payments settle through the public facilitator at x402.org.

### Optional: your own CMC key

Copy `.env.example` to `.env` and set `CMC_API_KEY`. PayGate then uses the Pro API (higher limits, and price history for the replays and backtest).

## Why this only works on CoinMarketCap

PayGate leans on three things CMC has and a price feed alone doesn't:

- **Contract identity.** A payment rail is a contract address. `/v2/cryptocurrency/info?address=` and `/v1/cryptocurrency/map` tell PayGate which coin that contract really is, on which chain. A lookalike token named "USDC" fails this check and is never offered.
- **One source for health, history and identity.** Peg, 1-hour move, volume, market cap and data timestamps come from one call (`/v3/cryptocurrency/quotes/latest`), and the same IDs drive the history replays (`/v5/cryptocurrency/ohlcv/historical`).
- **CMC sells over x402 itself.** CMC's own x402 endpoint offers agents 7 ways to pay across Base and BNB Chain. PayGate reads that offer (a free 402 challenge, nothing paid) and scores every coin in it, which is exactly the job PayGate does for any x402 seller.

Without CMC, PayGate would know a coin's name but not whether the contract is genuine, whether its market is liquid, or whether its price is fresh.

## CoinMarketCap endpoints used

| Endpoint | What PayGate uses it for | Where |
|---|---|---|
| `GET /v3/cryptocurrency/quotes/latest` | Live price, 1h change, 24h volume, market cap, `last_updated` for every rail, every poll | `src/cmc/api.ts` `quotesLatest`, `src/monitor.ts` |
| `GET /v2/cryptocurrency/info?address=` | Confirm which coin a rail's contract is | `src/cmc/api.ts` `identifyContract`, `src/rails.ts` |
| `GET /v1/dex/token` | On-chain price, 24h on-chain range and pool liquidity for each rail's exact contract, and for every coin in CMC's x402 offer | `src/cmc/api.ts` `dexToken`, `src/monitor.ts`, `src/cmcOffer.ts` |
| `GET /v1/cryptocurrency/map?symbol=` | Fallback identity check when the address lookup fails; find coins for replays | `src/cmc/api.ts` `identifyBySymbol`, `mapSymbol` |
| `GET /v5/cryptocurrency/ohlcv/historical` | Real depeg history for the replays and the backtest | `src/cmc/api.ts` `ohlcvHistory`, `scripts/backtest.ts` |
| `GET /x402/v3/cryptocurrency/quotes/latest` | CMC's own x402 offer (402 challenge only) | `src/cmcOffer.ts` |
| `GET /v1/global-metrics/quotes/latest` | Whole-market stress: total market cap 24h change and stablecoin supply, every 15 minutes | `src/marketStress.ts`, `src/monitor.ts` |
| `GET /v3/fear-and-greed/latest` | CMC Fear & Greed; extreme fear tightens every coin's limits (with a key) | `src/marketStress.ts` |

Keyless (`https://pro-api.coinmarketcap.com/public-api`) and keyed (`X-CMC_PRO_API_KEY`) access share one client: `src/cmc/client.ts`.

## Evidence of real API calls

- Every call is logged with its endpoint, parameters, HTTP status, CMC `status.timestamp` and `credit_count` to `data/evidence/cmc-calls.jsonl`, and shown in the dashboard's Evidence panel.
- `fixtures/cmc/*.json` are raw CMC responses, recorded by `npm run record` and `npm run score-cmc`, with the request and recording time in each file.
- `results/cmc-offer.md`: CMC's live x402 offer scored by PayGate.

## Live, on 9 December 2026

With a free CMC key, PayGate took three real x402 payments in USDC on Base Sepolia, each with a signed receipt carrying CMC's price (`$0.9999`) and on-chain reading (`$155M` liquidity). CMC's Fear & Greed index read **4, "Extreme fear"**, so PayGate tightened every coin's limits on its own (pull at ±0.30% instead of ±0.50%). EURC stayed accepted but on watch: only `$2.0M` of on-chain liquidity on Base.

## Backtest

`npm run backtest` replays real depegs from CMC history (USDC and DAI in March 2023, UST in May 2022, and others listed in `src/scenarios.ts`), plus a year each of healthy USDC, USDT and EURC to count false alarms. For every event it reports the price at which PayGate pulled the coin, and how many off-peg readings a stock checkout accepted compared with PayGate. A sale is judged on what PayGate knew from the reading before it, so its one-reading lag is counted.

The backtest needs CMC price history (`/v5/cryptocurrency/ohlcv/historical`), which keyless access doesn't serve. Results are written to `results/backtest.md`; no number is reported in this README until that run exists.

## What the CMC API made easy, and where it got in the way

**Made easy:** one quotes call gives everything a health check needs, including a per-coin `last_updated` that makes fail-closed staleness checks trivial. Keyless access let us build and demo before having a key. CMC's x402 endpoint returning a standard 402 challenge let us read its offer without paying.

**Got in the way** (reproducible, logged in `data/evidence/`):

1. **Address lookup fails for coins CMC lists.** `/v2/cryptocurrency/info?address=` returns 400 for EURC on Base (`0x60a3…db42`) and for USDC and USDT on BNB Chain, even though those exact contracts appear in the coins' own `contract_address` lists. USDC on Base works. We fall back to `/v1/cryptocurrency/map?symbol=` and require the contract in CMC's list.
2. **x402 docs vs live offer.** The docs describe payment on Base only; the live 402 also offers BNB Chain (United Stables, USDC, USD1, USDT). The pay-to address in the live offer (`0x3C5f…3eeA`) differs from the one in the docs.
3. **Keyless limits arrive early.** Error 1022 appeared after a handful of calls during development. The client now waits 90 seconds after a 1022 instead of retrying, and falls back to recorded responses for identity checks.
4. **`stablecoin_24h_percentage_change` in global metrics is a volume change, not a supply change.** It read -32% on a calm day. PayGate compares `stablecoin_market_cap` with its own reading from 24 hours earlier instead.
5. **OHLCV history needs a paid plan, quotes history does not.** With a free Basic key, `/v1`, `/v2` and `/v5/cryptocurrency/ohlcv/historical` all return error 1006, "Your API Key subscription plan doesn't support this endpoint". `/v2/cryptocurrency/quotes/historical` works on the free key (hourly for the last month, daily for a year), so PayGate's drill replays USD1's real fall on 28 November 2026 from it. Older events (USDC in March 2023, UST in 2022) and the full backtest still need OHLCV on a paid plan. The 1006 message could say which history endpoints the plan does include.

## Project layout

```
src/cmc/client.ts   CMC client: keyless or keyed, record and replay, evidence log
src/cmc/api.ts      quotes, identity, map, OHLCV history
src/rails.ts        payment rails and CMC identity checks
src/health.ts       the rules: when a coin is accepted, watched, pulled, restored
src/checkout.ts     x402 middleware: offers only healthy rails, refuses pulled ones at verify and settle
src/monitor.ts      polls CMC (quotes, on-chain, global metrics), runs replays
src/marketStress.ts market-wide stress from CMC global metrics and Fear & Greed
src/alerts.ts       seller alerts (Resend email, Slack/Discord webhook) and signed restore links
src/receipts.ts     signed payment receipts with CMC evidence
src/railStore.ts    keeps pulled coins pulled across restarts
src/cmcOffer.ts     scores CMC's own x402 offer
src/paygate.ts      createPayGate(): everything above as middleware and a router
src/server.ts       Priya's forecast API (the demo seller)
examples/           the smallest seller using PayGate
public/index.html   dashboard
demo/agent.ts       a stock x402 buying agent
scripts/            backtest, offer scoring, recording, wallets
test/               rules and end-to-end checkout tests
```

## Limits

- Testnet coins have no market, so each Base Sepolia rail is scored by its mainnet twin on Base.
- Readings are once a minute by default; a crash faster than that is caught on the next reading.
- Thresholds are fixed defaults in code; a seller would tune them.

MIT licence.
