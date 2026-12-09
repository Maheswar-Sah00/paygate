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

1. **Every minute PayGate asks CoinMarketCap about each coin she accepts:** price against its peg, 1-hour move, 24-hour volume, market cap, and how fresh the data is. Every 5 minutes it also reads CMC's on-chain data for the exact contract (`/v1/dex/token`): where the coin trades on-chain right now, its 24-hour on-chain range, and pool liquidity. A coin can look fine in the market quote while it breaks on-chain; PayGate pulls it on either.
2. **One bad reading and the coin is pulled from the offer.** Agents asking for a forecast get a 402 that lists only healthy coins. A buyer that already signed a payment in the pulled coin is refused at verify and again at settle (x402 server hooks `onBeforeVerify` / `onBeforeSettle`), with a fresh offer to pay in a coin that is holding.
3. **EURC is charged in dollars at CMC's live price**, so a euro coin earns Priya exactly $0.01, not €0.01.
4. **A pulled coin never comes back on its own.** After 3 healthy readings in a row it waits for Priya to press Restore.
5. **No data means no sale in that coin.** If CMC can't be reached or the data goes stale, the coin pauses (fails closed).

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
| 5 | Press **Replay USDC, March 2023** (needs `CMC_API_KEY` or recorded history) | CMC's real March 2023 USDC prices replayed through the guard; USDC pulled as it breaks |
| 6 | Scroll to **CoinMarketCap's own checkout** | CMC's own x402 offer (7 coin and chain options) scored by PayGate, live |
| 7 | Open **Evidence** | Every CMC API call behind the decisions: endpoint, parameters, HTTP status, CMC timestamp, credits |

Tests: `npm test` (19 tests, including an end-to-end x402 payment with the real x402 client against a fake facilitator, refused when the coin is pulled).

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

Keyless (`https://pro-api.coinmarketcap.com/public-api`) and keyed (`X-CMC_PRO_API_KEY`) access share one client: `src/cmc/client.ts`.

## Evidence of real API calls

- Every call is logged with its endpoint, parameters, HTTP status, CMC `status.timestamp` and `credit_count` to `data/evidence/cmc-calls.jsonl`, and shown in the dashboard's Evidence panel.
- `fixtures/cmc/*.json` are raw CMC responses, recorded by `npm run record` and `npm run score-cmc`, with the request and recording time in each file.
- `results/cmc-offer.md`: CMC's live x402 offer scored by PayGate.

## Backtest

`npm run backtest` replays real depegs from CMC history (USDC and DAI in March 2023, UST in May 2022, and others listed in `src/scenarios.ts`), plus a year each of healthy USDC, USDT and EURC to count false alarms. For every event it reports the price at which PayGate pulled the coin, and how many off-peg readings a stock checkout accepted compared with PayGate. A sale is judged on what PayGate knew from the reading before it, so its one-reading lag is counted.

The backtest needs CMC price history (`/v5/cryptocurrency/ohlcv/historical`), which keyless access doesn't serve. Results are written to `results/backtest.md`; no number is reported in this README until that run exists.

## What the CMC API made easy, and where it got in the way

**Made easy:** one quotes call gives everything a health check needs, including a per-coin `last_updated` that makes fail-closed staleness checks trivial. Keyless access let us build and demo before having a key. CMC's x402 endpoint returning a standard 402 challenge let us read its offer without paying.

**Got in the way** (reproducible, logged in `data/evidence/`):

1. **Address lookup fails for coins CMC lists.** `/v2/cryptocurrency/info?address=` returns 400 for EURC on Base (`0x60a3…db42`) and for USDC and USDT on BNB Chain, even though those exact contracts appear in the coins' own `contract_address` lists. USDC on Base works. We fall back to `/v1/cryptocurrency/map?symbol=` and require the contract in CMC's list.
2. **x402 docs vs live offer.** The docs describe payment on Base only; the live 402 also offers BNB Chain (United Stables, USDC, USD1, USDT). The pay-to address in the live offer (`0x3C5f…3eeA`) differs from the one in the docs.
3. **Keyless limits arrive early.** Error 1022 appeared after a handful of calls during development; the client stops retrying on 1022 and falls back to recorded responses.
4. **History needs a paid plan.** Replaying real depegs needs `/v5/cryptocurrency/ohlcv/historical`, which isn't on the free plan.

## Project layout

```
src/cmc/client.ts   CMC client: keyless or keyed, record and replay, evidence log
src/cmc/api.ts      quotes, identity, map, OHLCV history
src/rails.ts        payment rails and CMC identity checks
src/health.ts       the rules: when a coin is accepted, watched, pulled, restored
src/checkout.ts     x402 middleware: offers only healthy rails, refuses pulled ones at verify and settle
src/monitor.ts      polls CMC, runs replays
src/cmcOffer.ts     scores CMC's own x402 offer
src/server.ts       Priya's forecast API, dashboard, live events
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
