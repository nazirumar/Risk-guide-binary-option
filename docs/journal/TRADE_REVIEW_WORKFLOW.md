# Trade Review Workflow

**Phase 15 — spec §3** (`JournalTradeReview` + `/app/forex-journal/review/[tradeId]`)

One review per forex trade (unique on `tradeId`), saved as DRAFT or COMPLETED —
drafts let users finish later (§3). The page renders:

1. Trade summary (identity, execution, risk, costs — manual vs MT5_SYNC labeled).
2. Plan-vs-actual comparison (§4) when a Phase 7 TradePlan exists.
3. Execution quality classification (§8) with contributing factors.
4. The 10-question structured workflow: market condition → trade idea → setup
   met strategy → entry correct → stop respected → target followed → partial
   exits handled → deviated from plan → improvements → lesson retained.
5. Mistakes section — rule-based detection button (AUTO, evidence recorded) and
   manual declarations, always separated (§7).
6. Behavioral log entry (§5) — private.
7. Attachments (Phase 5 secure storage, reused §16) + corrections audit.

Review answers also feed the analytics engine (`deviatedFromPlan` drives the
plan-adherence breakdown) — one source of truth, no duplicated scoring.
