# Paper research and verification

The active release uses `five-minute-three-setups-v2` with the existing `paper-one-share-v2` ledger. It records hypothetical transactions only. Market prices and filings are observations. No function in this path submits a broker order. Keep the same paper flag on the worker and server. Deployments follow the [manual release process](market-data-deployment-separation.md).

## Reading the overview

**Invested** sums shares times simulated purchase price before fees on each entry date. **Realized P&L** sums closed trades after their recorded fees on the sale date. A position bought on Monday and sold on Tuesday increases Monday's purchases and Tuesday's profit or loss. Both totals accumulate across sessions in Indian time. A zero-activity session remains visible. Open positions affect the account value at the latest saved mark. Their future selling costs are unknown.

**Funding** counts paper deposits separately. The two original ₹10,000 deposits remain in the ledger. Reusing that cash can produce much larger cumulative purchases. The main account has no daily notional or position-count cap. It spends available cash first and records any shortfall as new paper funding. Each scan can buy one share of one stock, subject to ₹100 modeled initial risk per trade and ₹500 aggregate open risk. An adverse move can exceed that estimate. These are research assumptions, not recommended investment limits.

Cash, session receipts, entry and exit dates, share quantities and trade profit are checked in paise before and after transitions. Legacy v1 gross P&L sometimes rounded separately from proceeds, with a one-paisa difference on the existing ledger. That exception is limited to one paisa per v1 trade. Keep historical fills intact.

## Research inputs and risk controls

1. The NSE snapshot job filters the full announcement response by registered and held instruments before imposing any model budget. A missing index basket does not remove an otherwise eligible paper name. The morning window starts at the previous exchange close. The [2027 exchange calendar](https://nsearchives.nseindia.com/content/circulars/CMTR78111.pdf) covers regular sessions. The watchdog and CI check coverage 45 days ahead. Unknown years fail closed.
2. The morning job prioritizes held names and material filings, then reviews at most eight stocks per run. It uses filing subjects and, when available, a bounded excerpt from the first five pages of official NSE PDFs. Missing `pdftotext`, oversized files and fetch failures leave subject-only evidence. Only cited, dated, linked filings with a matching source quote qualify in the new pipeline. Extracted values, guidance, annual sales and effective dates must occur in the source. Order size relative to sales requires comparable INR units in the same document. The model can still misinterpret the filing.
3. Event IDs preserve separate announcements for the same company. Publication, ingestion and classification times remain distinct. A verified adverse event takes precedence over a favorable one. Subject-based adverse flags are conservative screens. New entries pause when filings or surveillance are unavailable. Optional news failures are tracked separately. A missing model key allows price-only analysis. Coverage includes unreviewed companies and failed classifications.
4. Paper discovery uses fixed, versioned weights. The relative move includes declining peers. Volume acceleration uses a recent same-session observation, with that component omitted when unavailable. Legacy weights learned from a different population are excluded. A second shortlist removes positive research boosts and reserved slots while retaining adverse screens. Only the main shortlist can fund the paper ledger.
5. The execution refresh invalidates missing quotes. The last daily candle must match the previous exchange session. Exits take priority. A fresh stop breach with no executable bid is saved as pending. Retry checks only unresolved holdings in that slot. Recovery cannot erase the trigger. A fill requires a new usable book. Stale and failed observations are identified separately. Never substitute a future price.
6. New entries use the ask plus 5 bp and sales use the observed bid with 5 bp slippage and conservative stop handling. The [fee model](../research/fees.js) uses an illustrative [Upstox cash schedule](https://upstox.com/brokerage-charges/). It reserves delivery charges on entry and recalculates both sides for same-day closes. Brokerage, depository, exchange, regulator, investor protection, transaction tax, GST and stamp duty are itemized. The DP charge applies once per instrument per delivery sale day. A further 15 bp cushion applies only to modeled stop risk. One-share delivery fees can be large compared with the expected move. Verify assumptions against an applicable fee plan before interpreting performance. No contract notes were used.
7. The 16:10 paper analytics job writes `data/paper-scorecard.json` on a changed ledger. Groups separate execution version, lane, research cohort and cost model. The report includes fees, net P&L, largest-winner sensitivity, risk overruns and an extra 10 bp each side. Matched Nifty comparisons require fresh index prices at both ends. An observed difference does not establish causation.

## Reproducible forward study

Use Node 22 or later and Git history back to the last ledger before sequence 1. These commands read local Git objects. They never need market credentials. The optional files must be new paths.

```sh
npm test
npm run check
node scripts/verify-paper.js --journal=/tmp/paper-events.jsonl --dataset=/tmp/paper-outcomes.jsonl > /tmp/paper-study.json
```

Each ledger commit stores one bounded observation with its action, time, sequence, prior time and rule. Earlier observations live in Git history. The verifier starts at the preceding ledger and re-executes each research, risk and scan transition, comparing the full resulting state apart from the evidence envelope. A gap, omitted frame, unknown release, missing history or mismatch stops the study. Discard partial output from a failed run. The journal exports the starting ledger and verified event sequence. The optional dataset freezes shortlist features and joins the next trading session's same-slot bid. Missing books are censored. Compare to simultaneous peers only when those peers have usable data. Do not train on outcome fields, rejection decisions or later classifications.

The CLI runs eight separate hypothetical accounts on demand. They start empty and never write back to the dashboard.

| Account | Question |
| --- | --- |
| reference | How does the updated one-share release behave? |
| priorFeeAssumption | What changes with the previous 15 bp per side and earlier sizing buffer? |
| priceOnly | What changes when positive AI ranking and selection are removed? |
| compression | What happens with compression breakouts alone? |
| pullback | What happens with trend pullbacks alone? |
| nextSession | What changes if surviving positions also exit at the first usable observation at or after the same slot next session? |
| fixedOneShare | How does one-share sizing behave with ₹20,000 starting cash, no top-ups and one holding per sector? |
| fixedRisk | How does whole-share sizing compare under the same fixed balance, depth, sector and modeled loss limits? |

The fixed balance is an isolated control, never a daily allocation. Compare the two fixed accounts to each other. The other accounts use as-needed funding, so review rupee P&L and exposure together. Daily marks include idle cash. Unresolved positions may carry an earlier mark. Alternative accounts share recorded discovery exclusions and pending names. Separate risk passes only observe actual holdings. These constraints can affect comparisons. The historical daily backtest uses a separate, survivorship-biased universe and assumed daily paths. It omits current fundamentals and censors incomplete windows.

The first review checkpoint requires 60 new observed sessions and at least 100 closes per arm. The report suggests chronological 60/20/20 date blocks with five sessions removed before each boundary. Reserve the final block for a single evaluation. Exclude labels crossing boundaries, including delayed sales. Predeclare a drawdown tolerance before judging performance. Inspect paired daily differences, fees, exposure, missed selections, stale marks, turnover, oversized losses and sensitivity to the best day or trade. This is a collection threshold, not proof of a predictive edge. No model, weight or strategy is promoted automatically.

## Production verification

The primary scheduler continues to use its own cron credential. The independent GitHub watchdog uses a separate bearer-only `PAPER_WATCHDOG_SECRET` configured in GitHub Actions and Vercel Production. Its permissions are limited to paper simulation, paper analytics and read-only premarket diagnostics with paper mode enabled. The legacy price-refresh fallback retains its previous authentication. Never place secrets in URLs or workflow logs.

For a read-only verification, run **Cron Watchdog** manually with `health_only` and `check_pipeline` selected after an NSE snapshot has completed. This uses the active deployment and calls the real market and AI providers. It does not store a watchlist, alter paper cash, place orders, or start a trading session. A missing feed, a failed classification request or an empty set of linked candidates will fail the check. The exchange supplies attachments from both the .in and .com NSE archives. A healthy pre-open check can have zero intraday candles and zero qualified entries. Confirm scheduled activity separately using the worker log and ledger timestamps.
