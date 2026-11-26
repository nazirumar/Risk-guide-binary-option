# Advanced Journal Architecture

**Phase 15 — spec §2/§18/§19**

```
Pure engines            src/lib/journal/{plan-vs-actual,behavior,quality,analytics,coaching}.ts
Server actions          src/server/actions/journal15.ts (overview, trade detail,
                        reviews, behavior logs, mistakes, execution quality,
                        analytics, behavioral analytics, period reviews, rulebook,
                        coaching, period reports, MT5 reconciliation)
Reuse (verified)        Phase 5 Trade/ForexTradeDetail/TradeAttachment spine,
                        Phase 7 TradePlan, Phase 6 MT5 tables + journalTradeId
                        mapping, Phase 3 risk engine (authoritative),
                        AIProvider (src/lib/ai/provider.ts)
Persistence             JournalTradeReview · JournalBehaviorLog · JournalMistake ·
                        JournalTradeCorrection · ExecutionQualitySnapshot ·
                        TradingReviewRecord (DAILY/WEEKLY/MONTHLY) · ReviewTemplate ·
                        TradingRulebook (+versions) · BehavioralInsight — ADDITIVE
UI                      /app/forex-journal (extended hub) + review/[tradeId],
                        analytics, behavior, daily-review, weekly-report,
                        monthly-report, rulebook, coach
```

## Principles

- **No duplicate calculations**: plan data comes from TradePlan (Phase 7);
  execution data from ForexTradeDetail (Phase 5); outcomes from Trade.profitLoss;
  MT5 from the Phase 6 tables — Phase 15 only ADDS review/behavior/quality/
  coaching layers on top.
- **Corrections are audited** (§2): `JournalTradeCorrection` stores
  before/after diffs; original execution records are never silently rewritten.
- **Privacy** (§5/§20): behavioral/emotional records are optional, private,
  ownership-scoped, never used for leaderboards; not medical/psychological
  statements.
- **Currency honesty** (§10): analytics group by account currency and REFUSE to
  build mixed-currency equity curves (no silent FX conversion).
