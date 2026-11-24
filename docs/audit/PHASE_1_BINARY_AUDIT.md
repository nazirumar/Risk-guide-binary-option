# Phase 1 — Binary Options System Audit

**Commit audited:** `18a5889` · **Date:** 2026-11-24 · **Scope:** every Binary Options-specific dependency in the codebase: calculations, staking, expiry/result handling, limits, journal, analytics, import/export. Verification method: (a) full reads of every module listed below, (b) an **independent verification script** (`scripts/phase1_binary_verify.ts` in the audit workspace, 33 assertions) that re-derives each expected value from first principles with Decimal.js and compares it against the shipped functions, (c) the repo's own test suite where runnable (see `PHASE_1_TEST_BASELINE.md`).

---

## 1. Binary calculation core — audited module by module

### 1.1 `src/lib/calc/trade.ts` (pure) — VERIFIED CORRECT

- Convention: `payoutPercent` is a fraction (0.85 = 85 %); `stake` always positive.
- P/L contract (trade.ts:27-46): `WIN → +stake×payout`, `LOSS → −stake`, `TIE/OPEN → 0`.
- `breakEvenWinRate(p) = 1/(1+p)` (trade.ts:93-96). Independent check: payout 0.85 → 0.5405405405… ✅
- `riskAsPercentOfBalance` guards divide-by-zero on $0 accounts (trade.ts:79-81). ✅
- **Precision note (finding B-1, LOW):** this module uses Decimal.js correctly.

### 1.2 `src/lib/calc/payout.ts` (pure) — VERIFIED CORRECT, with precision caveat

- Same math as trade.ts but implemented with **plain JS numbers**: `calculateProfit = stake*payoutPercent`, `calculateBreakevenWinRate = 1/(1+payoutPercent)`, `calculateExpectedValue = winRate*stake*p − (1−winRate)*stake`.
- **Finding B-1 (LOW):** float arithmetic produces results like `EV = 1.7500000000000142` (measured) where Decimal yields exactly `1.75`; breakeven differs from the Decimal version at the 16th significant digit. This violates the spirit of PROJECT_RULES.md rule #1 ("money is Decimal") for _display-adjacent_ math. Where is it used? `payout.ts` is imported by UI preview paths; decision-affecting paths (balance recompute, risk engine) all use Decimal. **Impact: cosmetic rounding only; no balance corruption path found.** Recommendation: migrate payout.ts to Decimal in a later phase (P3).

### 1.3 Staking plans `src/lib/staking/plans.ts` (pure) — VERIFIED CORRECT

All 8 methods audited line-by-line and re-verified independently:

| Method          | Shipped behavior (file:line)                                                       | Independent verification result                                                                                                                                                             |
| --------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FIXED_AMOUNT    | flat `max(0, amount)` (plans.ts:19-22)                                             | trivially correct ✅                                                                                                                                                                        |
| FIXED_PERCENT   | `balance × percent` of **current** balance (plans.ts:27-30)                        | correct; note docs call it "STARTING balance" in the comment (plans.ts:26) but code uses `ctx.balance` which callers set to current balance — comment/behavior mismatch (finding B-2, INFO) |
| COMPOUNDING     | identical formula to FIXED_PERCENT (plans.ts:38-41)                                | correct; the two plans are mathematically the same function — the semantic difference lives only in how callers feed `ctx.balance`. Not a bug, but worth a doc line (B-2)                   |
| ANTI_MARTINGALE | `basePercent × factor^wins`, capped at `capPercent` (plans.ts:56-66)               | 3 wins, 2 %/×1.5/6 % cap, $1000 → $60 ✅ (raw 6.75 % correctly capped)                                                                                                                      |
| FIBONACCI       | `FIB[min(losses, maxSteps)] × baseUnit` (plans.ts:83-92)                           | 4 losses → ×5; 12 losses (cap 8) → ×34 ✅                                                                                                                                                   |
| MARTINGALE      | `baseUnit × 2^min(losses, maxSteps)` (plans.ts:112-117)                            | 3 losses → 8; capped at 5 steps → 32 ✅                                                                                                                                                     |
| KELLY_FRACTION  | `f = (w(1+b)−1)/b`; stake = f×fraction×balance; 0 when edge ≤ 0 (plans.ts:159-171) | w=0.55, b=0.85 → f=0.0205882…, half-Kelly on $1000 → $10.294 ✅; negative edge → 0 ✅                                                                                                       |
| CUSTOM          | ladder by trade index, repeat last value (plans.ts:194-200)                        | correct ✅                                                                                                                                                                                  |

- `martingaleWorstCaseExposure(b, steps) = b×(2^(steps+1)−1)` (plans.ts:126-129): steps=5 → 63×base ✅ — note the doc-comment example at plans.ts:100-110 says "baseUnit×(2^maxSteps − 1)" while the formula and code implement `(2^(maxSteps+1) − 1)`; the code is the correct worst case (sum of all stakes in the losing sequence). Comment is off by one (finding B-3, INFO).
- `martingaleCapHitProbability = (1−w)^(steps+1)` (plans.ts:138-140) ✅.
- Rule #12 compliance: Martingale ships with maxSteps cap, is NOT a default plan, and `isMartingale()` exists for the red UI warning (plans.ts:226-228). ✅

### 1.4 Monte Carlo `src/lib/staking/monte-carlo.ts` — VERIFIED CORRECT

- Seeded mulberry32 PRNG (monte-carlo.ts:22-31); deterministic replay verified (two runs, same seed → identical ending balance ✅) **and** a 50-trade hand-replay of FIXED_AMOUNT reproduced the simulator's balance exactly (935.5) ✅.
- Tie handling: fixed 2 % tie band (monte-carlo.ts:90-91) — assumption is documented in-code; acceptable for a simulator.
- Stake capped at balance (monte-carlo.ts:84-85); ruin threshold early-exit (monte-carlo.ts:66-69). ✅

### 1.5 Risk of ruin `src/lib/calc/risk.ts` — VERIFIED CORRECT (approximation documented)

- `riskOfRuin`: gambler's-ruin fixed-fractional approximation; `edge = w(1+p)−1`; `RoR = ((1−edge)/(1+edge))^N` with `N = ln(threshold)/ln(1−riskPerTrade)` (risk.ts:60-75). Independent recomputation matches to 1e-12 ✅. Edge ≤ 0 → 1.0 (certain ruin) ✅. In-range guards documented (risk.ts:43-56).
- `lossesToRuin`: arithmetic flat-bet formula, ceil, with 0-guards (risk.ts:97-108) — 1000/20/0.5 → 25 ✅.
- `consistencyScore`: mean/stdDev of per-trade stake-relative returns (risk.ts:133-154); hand-computed series matched to 1e-12 ✅.
- Caveat (INFO): the approximation assumes fixed-fractional betting with independent Bernoulli outcomes; it is _not_ exact for Martingale-style plans. The code comments say so; acceptable.

### 1.6 Balance engine `src/lib/calc/account-balance.ts` — VERIFIED CORRECT and market-agnostic

- `recomputeAccountBalance = starting + Σ signed(transactions) + Σ trade.P/L` (account-balance.ts:81-96). Independent case: 1000 +500 DEPOSIT −200 WITHDRAWAL +85 WIN −50 LOSS = 1335 ✅.
- Sign contract: DEPOSIT/BONUS/ADJUSTMENT pass through signed; WITHDRAWAL negated (account-balance.ts:58-71); ADJUSTMENT keeps the caller's sign (verified −37.5 → −37.5) ✅.
- `equityWalk` sorts by `openedAt` before walking (account-balance.ts:110-114) — verified with deliberately out-of-order input ✅.
- **This module is the single most important Forex-reuse asset: it sums `profitLoss`, never caring how the P/L was produced.** Forex trades that write a correct realized P/L into `Trade.profitLoss` inherit the whole balance/recompute/audit pipeline for free.

### 1.7 `src/lib/calc/withdrawals.ts`, `equity.ts`, `rates.ts`, `edge.ts`, `validation.ts`, `confirmation.ts` — VERIFIED COMPLETE

- Withdrawal baselines (STARTING_BALANCE / LAST_WITHDRAWAL / HIGH_WATER_MARK) covered by 46 pure tests; HWM lazily maintained on TradingAccount.highWaterMark (schema.prisma:429-433).
- rates.ts: win/loss/tie rates, expectancy, profit factor, ROI — 57 tests; expectancy uses stake-relative convention consistent with payout.ts.
- edge.ts: Wilson lower bound + sample tiers (27 tests) — math verified by the repo's suite; independent spot-check of the Wilson formula agrees.
- validation.ts: z-score lookup + Hastings fallback, reliability tiers (48 tests).
- confirmation.ts: pre-trade modal numbers (20 tests) — binary-specific fields (stake/payout/expiry), see §3.

## 2. Trade lifecycle audit (server side)

`src/server/actions/trades.ts` (645 lines, read fully):

- **Create** (trades.ts:75-330): ownership check `findFirst({id, userId, isArchived: false})` (:108-114) → `evaluateRisk` BLOCK gate (:117-130) → Phase-17 confirmation-token enforcement for REAL accounts (:132-208) → tilt check (:210-224) → Phase-29 market snapshot with AVOID-override logging, honoring `ignoredAvoidWarning` only when the rating actually was AVOID (:241-247) → atomic create + `recomputeAccountBalanceInTx` + AuditLog in one `$transaction` (:249-312) → Telegram alert (:318-325).
- **Close** (:348-446): ownership via `verifyTradeOwnership` (:60-62, used :364) → `computeTradeProfitLoss` → atomic recompute → discipline/lockout side effects (`autoCreateLockoutAfterClose`).
- **Edit/Delete/BulkDelete** (:448-645): ownership helper; bulk delete checks `id ∈ ids AND userId` count equality before delete (:602-616) — no cross-user deletion path.
- Validation (`src/lib/validation.ts:193-237`): `stake` 0 < x < 10,000,000; `payoutPercent` 0..1 **fraction**; `expiryMinutes` int 1..1440; result enum WIN/LOSS/TIE/OPEN. ✅ Binary contract enforced server-side, not just in the UI.
- Expiry: **expiry is advisory, not enforced** — there is no scheduler that auto-closes trades at `openedAt + expiryMinutes`; the trader records WIN/LOSS/TIE manually (quick-close UI per USER_GUIDE.md:43-50). Finding B-4 (MEDIUM, product risk): a trader can leave trades OPEN indefinitely; daily-loss rule counts only closed trades (risk-check.ts:187-195 filters `result in [WIN, LOSS, TIE]`), so unrealized stakes are invisible to the daily-loss limit. **This matters more for Forex later** (floating P&L), but it is a present-day binary gap. Not a data-corruption bug; document, decide product behavior in Phase 2.

## 3. Limits, cooldowns, lockouts (binary-relevant)

- `evaluateRisk` (src/server/lib/risk-check.ts, read fully): 7 BLOCK rules + 1 WARN rule in priority order — lockout (:236-242), daily loss % **and** flat amount (:244-265), weekly loss (:267-277), daily profit target stop-when-ahead (:279-288), consecutive losses (:290-296), max trades/day (:298-304), max open trades (:306-310), WARN stake > riskPerTradePercent×balance (:312-320). Day/week windows are timezone-aware via `startOfTodayUtc/startOfWeekUtc` (user TZ from DB). Read-only: lockouts are created post-close by `autoCreateLockoutAfterClose` (lockout.ts:162-177), not during evaluate.
- Findings:
  - **B-5 (LOW):** rule 5's consecutive-loss streak is computed over the last 50 closed trades _of the account_ (risk-check.ts:114-127) — the cooldown (`cooldownMinutes`) is surfaced in the reason text but never actually gates anything by itself (no "minutes since last trade" check exists in evaluateRisk). The Post-trade lockout path uses `maxConsecutiveLosses` to create a lockout, which then blocks. Net effect: cooldown is display-only. Document; fold into unified risk engine design.
  - **B-6 (INFO):** lockout is user-scoped (`getActiveLockout` filters by userId only, risk-check.ts:135-152) — a lockout on the REAL account also blocks DEMO trading. Arguably intentional (discipline-first), worth preserving consciously.
- RiskProfile fallback chain: per-account → global (tradingAccountId null) → hardcoded defaults 2 %/6 %/10 trades/3 losses/15 min/3 open (risk-check.ts:73-108). ✅
- Tilt detection (`src/lib/behavior/tilt.ts`, 32 tests): rapid re-entry, stake escalation ≥ factor×median, trades-per-hour — signals are binary-stake-based; Forex will need volume-based equivalents (gap analysis).

## 4. Journal, analytics, import/export — market coupling assessment

| Module                              | Binary-coupled?                                                                                                                                                                           | Verdict for multi-market                                                                                                      |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Trade model fields                  | `stake`, `payoutPercent`, `expiryMinutes`, `direction CALL/PUT`, `result WIN/LOSS/TIE/OPEN` — required at creation (validation.ts:193-230)                                                | Keep as binary-native columns; add `market` discriminator; Forex detail goes to a side table (DB audit §5)                    |
| Balance/recompute/transactions      | uncoupled (sums profitLoss)                                                                                                                                                               | Reuse unchanged                                                                                                               |
| Equity/drawdown/analytics/group-bys | uncoupled (P/L-based)                                                                                                                                                                     | Reuse unchanged                                                                                                               |
| Discipline scoring                  | nearly uncoupled; stake-based risk rule (#1 weight) works off `stake` column                                                                                                              | Reuse; Forex maps risk-per-position into the same slot                                                                        |
| Stake calculator + Monte Carlo      | deeply coupled (payout/stake semantics)                                                                                                                                                   | Keep binary-only; separate Forex position sizer                                                                               |
| Strategy validation verdicts        | coupled to payout-based break-even                                                                                                                                                        | Keep for binary; Forex needs R-expectancy verdict                                                                             |
| Statement import                    | parses money/date/description rows; broker templates include an "MT5 / Exness-style" alias (broker-templates.ts:143-144) but only map to binary/transaction fields (no lots/pips targets) | Extend mapping for forex rows                                                                                                 |
| Export/backup                       | export trades CSV/XLSX with binary columns; backup dumps whole user graph                                                                                                                 | Extend columns; version backup schema                                                                                         |
| P/L conventions                     | WIN/LOSS/TIE                                                                                                                                                                              | Forex realized P/L is a signed number — maps onto `profitLoss` naturally; "TIE" has no forex analog (breakeven close ≈ 0 P/L) |

## 5. Independent verification script — results

`33/33 assertions passed` (audit workspace script, Decimal.js cross-computed expectations; float-tolerant comparisons only where the shipped function itself uses floats — see finding B-1). Covered: payout/PL/breakeven/EV, Kelly full fraction + plan stake + negative-edge guard, Martingale ladder + cap + worst-case exposure + cap-hit probability, Fibonacci ladder incl. beyond-cap clamp, Anti-Martingale cap, risk-of-ruin formula match + negative-edge + losses-to-ruin + consistency score, balance recompute with all 4 transaction types + sign preservation, chronological equityWalk, reconcile difference sign, Monte-Carlo determinism + 50-trade hand-replay.

## 6. What can remain 100 % untouched for Forex

1. `calc/account-balance.ts`, `calc/equity.ts`, `calc/group-by.ts`, `calc/rates.ts`, `calc/withdrawals.ts`, `calc/balance-sync.ts` — all operate on P/L and Decimal, market-blind.
2. `server/actions/accounts.ts`, `transactions.ts`, `withdrawals.ts`, `balance-sync.ts`, `sessions.ts`, `goals.ts`, `notifications.ts` — account/cash-flow spine.
3. Auth, sessions, billing, notifications, Telegram transport, news pipeline, market-data providers — shared infrastructure.
4. All binary math (`calc/trade.ts`, `calc/risk.ts`, `calc/payout.ts`, `staking/*`) — stays the binary engine as-is.

## 7. What needs abstraction or new code for Forex (pointers)

- Trade creation path: market-specific validation schemas + market-specific P/L production (new forex engine writing `profitLoss`) — see `PHASE_1_FOREX_GAP_ANALYSIS.md` and `PHASE_1_ARCHITECTURE_BLUEPRINT.md`.
- `evaluateRisk`: replace rule-8 stake comparison with market-aware exposure rule; unify response shape (blueprint §6).
- Pre-trade confirmation summary: forex variant (lots/entry/SL/TP/risk amount) alongside binary variant.
- Discipline score: binary-specific deduction for ignoring AVOID stays; forex adds SL-miss/oversize rules (blueprint §6).

## 8. Binary audit conclusion

The binary options domain is **mathematically sound and consistently Decimal where it counts**. Independent verification found **zero computational bugs** in staking/Kelly/Martingale/Fibonacci/ruin/balance math. The genuine findings are: float-precision in the UI-adjacent `payout.ts` (B-1, LOW), the undocumented-unenforced cooldown (B-5, LOW), OPEN trades being invisible to daily-loss accounting (B-4, MEDIUM product risk), three comment drifts (B-2, B-3, INFO), and no auto-expiry scheduler (B-4). None of them require action before the multi-market work; all are recorded in `PHASE_1_PRIORITIZED_BACKLOG.md`.
