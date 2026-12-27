# StockAdvisor AI

A paper-only stock research desk for Indian equities. The [paper strategy and validation guide](docs/paper-research-v2.md) describes the current five-minute simulation, its cost assumptions, the AI filing pipeline and the offline comparisons.

## Paper desk

- The overview shows daily and cumulative purchases, realized profit after estimated fees, and separate funding. Cash can be reused. New simulated capital is added as needed without a daily spending ceiling.
- From 09:15 through 15:25 IST the worker checks holdings before scanning. At most one new one-share position can be recorded per scan. Entry checks include instrument identity, price freshness, quantity, spread, turnover, circuit bands, event and risk limits.
- The morning classifier extracts evidence from official NSE filings. It can abstain. Deterministic rules handle entries, sizing and exits. The paper service has no order submission path.
- Run `npm test`, `npm run check` and `npm run research:forward` from a checkout that includes the start of the experiment. A pre-release ledger reports zero sequenced events.
- The original hourly analysis interface is still available at `/legacy`. Its research results are separate from the paper account.

## Architecture
- **Frontend:** Pure HTML / CSS / JS (no framework), served statically
- **AI:** Groq interprets catalysts and writes explanations; deterministic gates make trade decisions
- **Market data:** GitHub Actions fetches NSE snapshots because NSE blocks many serverless IP ranges; Yahoo/Alpha Vantage provide price history and fallback quotes
- **News:** NSE announcements, Marketaux, Finnhub, NewsData, Alpha Vantage and Google News RSS
- **Storage:** Versioned JSON files committed through the GitHub Contents API — no SQL/MongoDB
- **Automation:** A Cloudflare Worker ticks every five minutes and dispatches only the exact scheduled job; a separate GitHub watchdog recovers a stale or failed scheduler
- **Trading schedule:** 07:45 snapshot, 08:05 pre-market research, five-minute paper scans, hourly snapshot refreshes and 16:10 analytics

## Setup (deploy)
Automatic Git deployment is disabled. See the [manual release guide](docs/market-data-deployment-separation.md). The paper scheduler and Vercel handlers both use `PAPER_SIMULATION_ENABLED=true`. The paper handler uses `UPSTOX_ACCESS_TOKEN` for read-only market data. Other environment variables include
- `GROQ_API_KEY` — from [console.groq.com/keys](https://console.groq.com/keys)
- `GITHUB_TOKEN` — fine-grained token limited to this repository with the required Contents/Actions permissions
- `CRON_SECRET` — any random string (protects the cron endpoints)
- Optional news keys: `MARKETAUX_KEY`, `FINNHUB_KEY`, `NEWSDATA_KEY`, `ALPHAVANTAGE_KEY`

Manual cron testing should send `Authorization: Bearer <CRON_SECRET>`. Query-key support remains only for backwards compatibility and should not be used in saved URLs.

## Reliability notes
- All external fetches have hard timeouts so a slow source can't blow the serverless limit
- Price refresh runs in parallel batches (scales to a large bouquet)
- GitHub writes retry on conflict; malformed AI responses fail gracefully without losing the day
- Live discovery falls back to a liquid large-cap list if snapshot discovery is unavailable
- Mutation endpoints fail closed when `CRON_SECRET` is missing
- Run `npm test` for core guardrail tests and `npm run check` for syntax checks

## Disclaimer
**Educational tool only — not financial advice.** The AI reasons over news and general knowledge; it does not read audited financials and can be wrong. Verdicts, confidence scores, and returns are for learning and paper-tracking. For real investment decisions, consult a SEBI-registered advisor. Nothing here is a recommendation to buy or sell any security.
