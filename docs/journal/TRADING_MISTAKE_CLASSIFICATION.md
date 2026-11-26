# Trading Mistake Classification

**Phase 15 — spec §7** (`src/lib/journal/quality.ts` + JournalMistake)

## Taxonomy (22 canonical types + CUSTOM)

- **RISK**: RISK_EXCEEDED, OVERSIZED_POSITION, STOP_LOSS_WIDENED, NO_STOP_LOSS,
  EXCESSIVE_EXPOSURE, DAILY_LOSS_LIMIT_VIOLATION
- **ENTRY**: EARLY_ENTRY, LATE_ENTRY, NO_CONFIRMATION, CHASING_PRICE,
  ENTRY_OUTSIDE_PLANNED_ZONE, TRADING_AGAINST_BIAS, IMPULSIVE_ENTRY
- **EXIT**: PREMATURE_EXIT, DELAYED_EXIT, TARGET_IGNORED, STOP_MOVED_WITHOUT_PLAN,
  PARTIAL_EXIT_ERROR
- **DISCIPLINE**: REVENGE_TRADING, FOMO, OVERTRADING, UNPLANNED_TRADE,
  RESTRICTED_SESSION_TRADE, NEWS_BLACKOUT_TRADE

Custom categories are allowed (`type` accepts user labels; category CUSTOM).

## AUTO vs MANUAL (§7 — never conflated)

`detectMistakes(ctx)` fires EXPLICIT rules on recorded, objective evidence
only: plan deviation codes (§4), risk amount vs planned risk (+5% threshold),
rulebook session allow-list, max-trades-per-day, daily-loss-limit state, and
user-declared motivations (REVENGE/FOMO/IMPULSIVE — only because the trader
recorded them). Every AUTO row persists its `evidence` string. A profitable
rule violation is still a violation — outcomes are never an input.
MANUAL declarations are the trader's own; the UI renders a source badge
(AUTO blue / MANUAL amber) and the analytics can filter by either.
