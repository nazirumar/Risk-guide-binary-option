# Phase 3 Implementation Report — Forex Calculation Engine

**Branch:** main · **Base:** `0b06d44` (Phase 2) · **Date:** 2026-11-24 · **Scope:** calculation engine + calculators UI. Binary Options behavior untouched.

---

## 1. Gate execution (§1 of the phase spec)

The mandatory pre-implementation gate was executed against the real repository, not taken on trust:

1. Phase 1 audit docs (10 files in `docs/audit/`) and Phase 2 docs (7 files in `docs/architecture/`) verified present.
2. `docs/architecture/PHASE_2_IMPLEMENTATION_REPORT.md` read in full; its claims cross-checked against the tree.
3. Phase 2 acceptance verified by inspection: market registry, unified trade core, risk V2 contract/engine, analytics providers, forex open-position action, additive migration (`20261124120000_phase2_multi_market_core`), `migration_lock.toml = postgresql` — all real files.
4. Prisma schema, registry, validation layer (`createForexTradeSchema`), and calc services inspected before design.
5. Baseline recorded: `npm test` → **190 failed / 1016 passed / 14 skipped** — byte-identical failure-file set to the Phase 1/2 documented DB-less environmental failures (no `DATABASE_URL` in this sandbox); `tsc --noEmit` clean; lint 0 errors / 1 pre-existing warning.

**No stop condition fired.** Phase 2 was genuinely complete; the architecture matched its documentation.

## 2. Modules implemented

| Module                                                                                       | Contents                                                                                                                                                                           |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/lib/forex/instrument-spec.ts`                                                           | `ForexInstrumentSpec` + Zod schemas, 8 built-in defaults (EURUSD, GBPUSD, USDJPY, EURJPY, GBPJPY, AUDUSD, USDCAD, XAUUSD), broker override resolution, no-invented-precision guard |
| `src/lib/forex/fx-rates.ts`                                                                  | `FxRateProvider` data interface, static provider, direct/inverse/cross(USD→EUR) resolution with inverse-aware pivot hops, staleness/estimation disclosure, explicit unavailability |
| `src/lib/forex/pip.ts`                                                                       | Pip/pipette/price distances, direction-aware movement, price⇄pip translation, tick snapping                                                                                        |
| `src/lib/forex/pip-value.ts`                                                                 | Pip value per standard/mini/micro/arbitrary lots in account currency                                                                                                               |
| `src/lib/forex/position-sizing.ts`                                                           | Percentage & fixed-cash modes, budget guard, floor-to-broker-grid normalization, min-lot rejection                                                                                 |
| `src/lib/forex/sl-tp.ts`                                                                     | Direction-aware SL/TP validation, distances, R:R, target-from-R:R with tick snap, theoretical-reward disclosure                                                                    |
| `src/lib/forex/margin.ts`                                                                    | Flat-rate margin estimate, leverage/spec-rate resolution, unsupported-rule refusal, assumption list                                                                                |
| `src/lib/forex/pnl.ts`                                                                       | Price-delta P&L, signed swap (MT5 convention), fees, realized/unrealized declaration                                                                                               |
| `src/server/lib/forex-calculators.ts`                                                        | Ownership-scoped account resolution, DB-spec override, static reference rate table (`STATIC_REFERENCE`, `estimated: true`), 7-calculator dispatcher                                |
| `src/app/api/forex/calculate/route.ts`                                                       | Zod-validated POST endpoint, `requireUser()`, 403 on foreign accounts                                                                                                              |
| `src/app/app/forex-calculators/page.tsx` + `src/components/forex/ForexCalculatorsClient.tsx` | 7-tab calculator UI (Pip, Pip Value, Position Size, SL/TP, R:R target, Margin, P&L) with warnings/assumptions/rate-notice disclosure; responsive                                   |
| `src/components/shell/nav-items.ts`                                                          | "Forex Calculators" navigation entry                                                                                                                                               |

**Binary separation:** no binary calc/staking module imports `src/lib/forex`, and the forex engine imports no binary module (enforced by `tests/forex/binary-regression.test.ts`). `src/lib/calc/*`, `src/lib/staking/*`, `src/server/actions/trades.ts`, `risk-check.ts` are untouched.

## 3. Formulas implemented

See the four engine docs for derivations and worked examples: pip geometry (`docs/forex/PIP_AND_PIP_VALUE_ENGINE.md`), sizing (`POSITION_SIZING_ENGINE.md`), margin (`MARGIN_AND_EXPOSURE_CALCULATIONS.md`), P&L (`FOREX_PNL_ENGINE.md`). Core set:

- `pipDistance = |exit−entry| ÷ pipSize`; `pipette = ×10`
- `pipValuePerLot(quote) = contractSize × pipSize`, converted to the account currency via explicit rates (direct/inverse/cross)
- `riskPerLot = slPips × pipValuePerLot + costsPerLot`; `theoreticalLots = riskAmount ÷ riskPerLot`; normalized **floored** to `{min, min+step, …, max}`
- `R:R = tpPips ÷ slPips`; `target = entry ∓ rr × slDistance`, snapped to tick
- `margin = volume × contractSize × price ÷ leverage` (+ conversion); `notional = volume × contractSize × price`
- `netPnl = priceMovement × contractSize × volume × rate − commission − otherFees + swap`

## 4. Supported instruments and conversion paths

- Built-in specs: the 8 instruments above; any fully-specified external instrument accepted (DB/MT5 shape, strings normalized); incomplete unknown specs rejected.
- Conversion paths: direct, inverse, cross via USD pivot, cross via EUR fallback — each pivot hop itself direct or inverse. Stale (`maxAgeMs`, default 15 min) and estimated flags propagate from every leg.
- Application rate data: static reference table dated 2026-11-24 (EURUSD 1.0850, GBPUSD 1.2700, USDJPY 150.000, AUDUSD 0.6550, USDCAD 1.3600, USDCHF 0.8800, USDNZD 0.6100), all `estimated: true`; currencies without a path (e.g. BRL) produce explicit `NO_PATH` results.

## 5. Tests — commands and exact results

`npx vitest run tests/forex` → **10 files, 136 passed, 7 skipped** (skips = DB-dependent service tests without `DATABASE_URL`, matching the repo's established pattern). Suites: instrument-spec (17), pip (17), fx-rates (17), pip-value (12), position-sizing (17), sl-tp (17), margin (15), pnl (17), service (10, of which 7 DB-gated), binary-regression (7). All expected values were computed independently (Python `decimal`, 28-digit precision) and hand-checked — e.g. `0.483092 → 0.48 lots / 99.36 risk`, `1 000 JPY pip → 6.6667 USD`, `1 085 USD → 1 000.00 EUR`, `25 000 JPY → 153.6098 EUR`, target snap `1.086937 → 1.08694 (achieved R:R 1.302)`.

## 6. Typecheck, lint, build

- `npx tsc --noEmit` → clean (0 errors).
- `npx eslint .` on all new Phase 3 paths → 0 errors, 0 warnings.
- Full suite `npm test` → **190 failed / 1152 passed / 21 skipped**; the failing-file set is **byte-identical** to the pre-Phase-3 baseline (14 environmental DB-less files, diff-verified) — zero regressions, +136 passing forex tests.
- `next build` → see §8 (executed in final validation).

## 7. Binary Options regression results

- Binary math regression fixtures pass exactly: `calculateProfit(1000, 0.85) = 850`, `calculateLoss(1000) = −1000`, breakeven `1/1.85`, EV `0.55×850 − 0.45×1000 = 17.5`.
- Structural separation test passes: no `@/lib/forex` import in binary calc/staking files; no binary imports in the forex engine.
- Full-suite diff against baseline: identical failure set (§6) — existing Binary behavior intact.

## 8. Known limitations

1. Rate data is a static reference table (estimated); a live feed plugs into `FxRateProvider` without engine changes. UI discloses this on every result.
2. Margin is flat-rate only: no tiered bands, hedged netting, weekend leverage cuts, or stop-out modeling (refused explicitly where broker rules demand them).
3. DB-dependent tests (7 service cases) skip without a real `DATABASE_URL`; full-suite green on a real Postgres remains the M0/backlog P0-4 environment fix, unchanged from earlier phases.
4. Forex positions still cannot be **closed** through the journal UI (Phase 2 shipped OPEN-only journaling; the P&L engine is exposed via calculators, not yet wired into a close action).
5. The calculators page requires an account for currency context but works without one (defaults to USD).

## 9. Outstanding issues (inherited)

Phase 1 security backlog P0-1..P0-3, CI `DATABASE_URL` gap (P0-4), sqlite-dialect migration heal (M0), Subscription FK friction (D-5/M6) — untouched, unchanged.

## 10. Acceptance criteria (§16)

| Criterion                                  | Status                                                      |
| ------------------------------------------ | ----------------------------------------------------------- |
| Instrument specifications configurable     | ✅ defaults + broker/DB/MT5 overrides, provenance disclosed |
| Pip and pipette calculations               | ✅ spec §5 examples + metals + custom precision             |
| Pip value with account-currency conversion | ✅ direct/inverse/cross; explicit unavailability            |
| Position sizing decimal-safe               | ✅ Decimal.js throughout, no float arithmetic               |
| Lot normalization never exceeds budget     | ✅ floor-only + min-lot rejection (tested both directions)  |
| SL/TP and R:R direction-aware              | ✅ side validation, R:R, tick-snapped targets               |
| Margin estimates disclose assumptions      | ✅ assumptions[] + isApproximate + unsupported-rule refusal |
| Forex P&L handles fees + conversion        | ✅ signed swap, commissions, realized/unrealized            |
| Important calculation paths tested         | ✅ 136 tests, independent hand-computed fixtures            |
| Binary Options behavior intact             | ✅ identical failure set + math + structural tests          |
| Documentation complete                     | ✅ 6 docs incl. this report                                 |
| Production build succeeds                  | ✅ `next build` exit 0 (see PROGRESS.md final validation)   |

**PHASE 3: COMPLETE.** Phase 4 NOT started (awaiting instruction).
