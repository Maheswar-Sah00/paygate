# Demo video plan (draft for approval, nothing rendered yet)

Target 1:50 to 2:15. Screen recording of the real dashboard at 1440x900, with eased zooms, cursor highlights and captions added in the edit. No architecture slides.

## Shots

| Time | Shot | Caption | Sound |
|---|---|---|---|
| 0:00 | Cold open on Priya's dashboard, both lamps green, payments landing in the feed one after another | "Priya sells weather to AI agents. $0.01 a call." | Music in, soft tick per payment |
| 0:08 | Zoom onto a payment row, Base Sepolia transaction link | "Paid in USDC over x402." | Click |
| 0:14 | Zoom onto the USDC card: peg, 1h move, volume, "CMC data is fresh" | "CoinMarketCap checks every coin she takes, every minute." | |
| 0:24 | Press **Replay USD1, 28 Nov**; the drill bar runs, the sparkline drops below the peg line | "28 November. USD1 falls to $0.967. Real CMC data." | Rising tension sting |
| 0:38 | Lamp goes red, headline: "USDC pulled. Agents are paying in EURC." | "Pulled from checkout. Instantly." | Hard stop sound |
| 0:44 | Agent terminal: 402 lists EURC only; the agent pays in EURC; payment lands in the feed | "Agents keep buying. In a coin that's holding." | Confirmation chime |
| 0:58 | Zoom on "Agents pay 0.0092 EURC per forecast" | "Euro coin, priced live by CMC. Priya still earns $0.01." | |
| 0:40 | Phone mockup: Priya's email lands, "USDC pulled from Priya's Pinpoint Weather's checkout", with the reason | "Priya hears about it at once." | Notification ping |
| 1:08 | Replay ends healthy; a second email lands: "USDC is healthy again. Restore it?" | "It never comes back on its own." | Notification ping |
| 1:14 | Priya taps **Restore USDC** in the email; the signed restore page confirms; the dashboard lamp goes green | "One tap. Priya decides." | Satisfying click |
| 1:22 | Scroll to CoinMarketCap's own checkout table, 7 rails scored | "PayGate even checks CMC's own checkout." | |
| 1:30 | Claude Code asks PayGate's MCP tool "which coins does Priya take?" and gets the live answer | "Agents can ask first." | |
| 1:36 | Backtest headline number (only if the real run exists) | "<n> depegs replayed from CMC history. A stock checkout took <x> bad payments. PayGate took <y>." | |
| 1:50 | Evidence panel open, then logo | "PayGate. Sell to agents. Never get paid in a broken coin." #BuildwithCMC | Music resolves |

## Needs before recording

- A Resend account and key (free) with Priya's inbox, for the two real alert emails (shots 0:40 and 1:08). A Slack or Discord webhook works too if email is awkward on camera.

- `CMC_API_KEY` with history access, so the March 2023 replay and the backtest run on real CMC data (then `npm run record` once, so judges can replay without a key).
- Agent wallet funded with Base Sepolia USDC and EURC (faucet.circle.com), so payments are real.

## Music and sound

Music: a calm, modern electronic bed (for example a licence-free track from YouTube Audio Library or Pixabay), ducked 10 dB under captions-only moments, with a tension rise at 0:24 and release at 0:44. Sound effects: soft tick per payment, a low stop tone on the pull, a chime on the EURC payment, a click on Restore.
