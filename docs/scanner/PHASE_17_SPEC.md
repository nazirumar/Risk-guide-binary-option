# Phase 17 — Forex Market Scanner Specification

**Status:** implementation target for the active multi-market roadmap. This is the **Forex Market Scanner & Multi-Pair Watchlist** Phase 17. It is distinct from the older binary-options “Pre-Trade Confirmation Screen” also labelled Phase 17 in the historical timeline.

## Goal

Provide a user-owned, transparent, research-only scanner that monitors multiple forex pairs, detects setup conditions from already-computed market data, ranks opportunities, and drives a candidate lifecycle with opt-in alerts. The scanner never places, modifies, or simulates a live order.

## Non-negotiable constraints

1. **No trade execution.** No broker call, order ticket, or MT5 write is reachable from any scanner route, action, or component.
2. **No fabricated or stale-as-live data.** Candles come only from `MarketDataService` reading the unified store. `STALE`, `DISCONNECTED`, `INVALID`, or incomplete data is marked unusable.
3. **No future-data leakage.** Every analysis uses completed candles only and passes an explicit `endIndex` to research engines. HTF candles are clipped to the analysis candle time.
4. **No risk-engine bypass.** Every candidate that could become `READY` must be evaluated by `evaluateForexTradeRisk`. Missing account, unknown symbol, or failed evaluation returns `INSUFFICIENT_DATA`; it never becomes an approval.
5. **Ownership and auth.** Every query is scoped by `userId` from `requireUser()`. No client-supplied `userId` is trusted.
6. **Non-destructive schema change.** Scanner models are additive. Schema synchronization uses `bun run db:push`; no destructive migration is introduced.
7. **Binary Options and all existing Forex features remain untouched.**

## Functional scope

### Routes

| Route                                                                        | Purpose                                                                           |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `/forex/scanner` (also `/app/forex/scanner`)                                 | Dashboard: queue status, ranked candidates, alerts, run control                   |
| `/forex/scanner/watchlists` (also `/app/forex/scanner/watchlists`)           | Watchlist list and creation                                                       |
| `/forex/scanner/watchlists/[id]` (also `/app/forex/scanner/watchlists/[id]`) | Watchlist detail: instruments, per-instrument strategies/timeframes, scan control |
| `/forex/scanner/settings` (also `/app/forex/scanner/settings`)               | Master scanner configuration                                                      |
| `/forex/scanner/candidate/[id]` (also `/app/forex/scanner/candidate/[id]`)   | Candidate evidence, score breakdown, plan assumptions, lifecycle timeline         |
| `/forex/scanner/history` (also `/app/forex/scanner/history`)                 | Candidate history and filters                                                     |
| `/forex/scanner/analytics` (also `/app/forex/scanner/analytics`)             | Aggregated counts, quality, integrity, and alert metrics                          |

The short URLs re-export the authenticated app-shell pages so both paths are
behaviorally identical. `/app/*` is protected by `src/proxy.ts`; the short URLs
call `requireUser()` in the page itself and therefore enforce the same
login/verification/onboarding gates.

### API surface

| Endpoint                                  | Contract                                                                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `POST /api/forex/scanner/scan`            | Body or query `watchlistId`, `symbol`, `profile`; rate-limited, session-authenticated, ownership-checked                 |
| `GET /api/forex/scanner/candidates`       | Query `watchlistId`, `symbol`, `status`, `limit`/`pageSize`, `page`; returns `candidates`, `page`, `pageSize`, `hasMore` |
| `GET /api/forex/scanner/config`           | Authenticated read of the user's configuration                                                                           |
| `PUT` or `POST /api/forex/scanner/config` | Authenticated, Zod-validated configuration save                                                                          |
| `POST /api/cron/forex-scanner?limit=5`    | `CRON_SECRET` as `Authorization: Bearer`, `x-cron-secret`, `?secret=` or `?token=`; claims and processes bounded jobs    |

Server-side aliases exported for callers/tests: `requestScannerRun`
(`runScannerEvaluation`), `processScannerQueue`, `getScannerHistory`,
`getScannerCandidates`, `getScannerAlerts`, and `getScannerJobs`.

### Data model (additive)

`ScannerConfiguration`, `ScannerWatchlist`, `ScannerWatchlistInstrument`, `ScannerJob`, `ScannerEvaluation`, `ScannerCandidate`, `ScannerCandidateEvidence`, `ScannerCandidateLifecycleEvent`, `ScannerAlert`, `ScannerCandidateOutcome`, `ScannerSavedView`.

All scanner tables are user-owned. `ScannerEvaluation` is append-only; `ScannerCandidate` is deduplicated by a stable `dedupeKey`; lifecycle changes are recorded as events.

### Reused engines

- Market data: `MarketDataService`, `timeframes`, `quality`
- Strategy: `strategy-builder` templates, `evaluateGroup`, `generateExplanation`, immutable versions
- Research: structure, liquidity, FVG, order blocks, dealing range, MTF helpers
- Setup intelligence: profile vocabulary, data-quality provenance, engine version
- News: `evaluateNewsRiskForInstrument`; missing mandatory calendar data is never ALLOW
- Risk: `evaluateForexTradeRisk`; hard blocks are authoritative
- Monitoring: dedupe/cooldown and notification conventions
- Backtesting: indicator computation and replay-safe candle slicing

## Scanner pipeline

1. A scan is requested from the UI or API and becomes a unique, deduplicated `ScannerJob`.
2. The queue claims bounded jobs and recovers stale `RUNNING` jobs.
3. For each enabled watchlist instrument and configured strategy:
   - load completed candles for entry and HTF timeframes;
   - build an as-of research bundle;
   - evaluate the strategy rule tree over completed candles;
   - map calendar/news and authoritative forex risk results;
   - derive provenance-tagged evidence;
   - score transparently and rank candidates with concentration penalties;
   - persist an immutable evaluation and upsert a deduplicated candidate.
4. Lifecycle status advances only when gates allow it. Blocked, stale, or insufficient-data candidates can never be promoted to `READY`.
5. Opt-in alerts are deduplicated, cooldown-limited, and audited.

## Honest limitations

- Calendar data is CSV/manual only in this build; no live HTTP news provider is implemented.
- Setup intelligence supplies profile vocabulary and provenance/data-quality checks; it does not auto-derive structure or liquidity from candles. Those levels come from the existing research engines instead.
- Scanner position sizing is intentionally not produced. Suggested levels are research annotations, not an order ticket.
- Correlation exposure is surfaced from existing risk rules; the scanner does not invent a live correlation feed.
- Alerts are opt-in and in-app only in this phase. Browser push, email and Telegram dispatch, SSE, and WebSocket fan-out are not implemented. `SCANNER_ALERT` is off on every channel by default and is not part of `TELEGRAM_ALERT_TYPES`.
- The Deriv public WebSocket is the default provider; the TwelveData REST fallback is rate-limited to 8/minute and 800/day. OANDA is not used.
- D1/W1/MN1 aggregation remains UTC-based, as documented in Phase 16.
