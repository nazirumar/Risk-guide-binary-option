# Behavioral Analytics

**Phase 15 — spec §5/§6** (`src/lib/journal/behavior.ts` + `behavioralAnalyticsAction`)

## Tracker (§5 — optional, private)

10 emotional states (CALM…DISTRACTED), 8 motivations (VALID_SETUP, FOMO,
REVENGE, RECOVERY, BOREDOM, IMPULSIVE, NEWS_REACTION, FOLLOWING_PLAN) and the 7
discipline questions (FOLLOWED_PLAN, RESPECTED_STOP, RESPECTED_RISK_LIMITS,
ENTERED_WITHOUT_CONFIRMATION, OVERTRADED, CLOSED_ON_FEAR,
INCREASED_RISK_AFTER_LOSS) with yes/no/UNSURE answers + custom tags/notes.
Standalone entries (no trade link) are allowed and EXCLUDED from outcome
statistics (reported as issues). Not medical/psychological diagnoses.

## Engine (§6 — deterministic, sample-gated)

`analyzeBehavior()` produces group statistics (trades, win rate, average R,
expectancy, net, avg win/loss, max DD, holding time, plan-adherence rate,
rule-violation rate) for:

- emotional state, motivation,
- AFTER consecutive-loss streaks (0 / 1-2 / 3+) and after consecutive wins,
  computed by `withBehaviorContext` over the chronological ledger,
- early-day vs late-day trade index (overtrading context),
- plan-followed vs plan-violated.

**Every group below 5 linked trades is marked
`INSUFFICIENT_SAMPLE`** and suppressed from headline comparisons. Every result
carries the disclaimer: statistics describe CO-OCCURRENCE — correlation, not
causation; an emotion never "causes" a loss merely by co-occurring (§6).
