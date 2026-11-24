# Phase 1 — Multi-Market Architecture Blueprint (proposal only)

**Commit audited:** `18a5889` · **Date:** 2026-11-24 · **Status:** DESIGN PROPOSAL — nothing here is implemented in Phase 1. Goals: minimal, maintainable, backward-compatible; Binary Options behavior preserved byte-for-byte; no forced unification of the two calculation models; no trading execution ever.

---

## 1. Design principles (derived from what the codebase already does right)

1. **One `Trade` spine, market-specific detail.** The existing journal/analytics/balance/discipline stack is P/L-based and market-blind (Binary audit §6). Preserve that by keeping `Trade` as the identity/journal row and putting forex specifics in a side table (`PHASE_1_DATABASE_AUDIT.md` §5). Binary keeps its native columns untouched.
2. **Pure engines per market.** Binary math lives in `src/lib/calc/*` + `src/lib/staking/*` (pure, Decimal, unit-tested — 33/33 independently re-verified). Forex gets its own pure module group with the same discipline. **No shared "trade calculator" god-module** — the models differ (stake/payout/expiry vs lots/pips/SL-TP) and must not be squeezed into one shape.
3. **Shared orchestration, market-specific rules.** A thin unified risk _orchestrator_ composes shared controls with per-market rule-sets and returns one structured decision. The existing `evaluateRisk()` stays as the binary implementation inside the orchestrator (adapter), so behavior and call-sites don't change on day one.
4. **Validation per market.** Market-specific Zod schemas selected by the `market` field; the action validates, computes P/L via the right engine, writes `Trade.profitLoss`, and everything downstream keeps working.
5. **Execution is out of scope forever.** The platform journals and evaluates; it never places, routes, or auto-executes orders.

## 2. Proposed module layout (additive; existing files keep their paths)

```
src/lib/calc/
  … (existing binary modules untouched)
  forex/                    NEW — pure, Decimal-first, unit-tested like calc/*
    instrument-spec.ts      contract size, volume step/min/max, digits; from Instrument + overrides
    pip.ts                  pip/pipette size per symbol (JPY rule), pips between prices
    fx-rate.ts             conversion quote→account ccy (rate table/provider + cache)
    pip-value.ts            pip value per lot in account ccy (quote ccy, USD-quoted, cross, XAU)
    position-size.ts        risk% or flat risk → lots, clamped to step/min/max, balance check
    margin.ts               initial margin (leverage), margin level, free margin (derived)
    pnl.ts                  realized P/L (entry/exit/lots − commission − swap, converted), floating P/L (bid/ask mark)
    rr.ts                   R-multiple, risk/reward ratio
    exposure.ts             per-currency exposure aggregation, correlation groups (Phase 2+ scope)
    validation.ts           forex trade Zod schemas (create/close/partial-close)

src/server/lib/risk/
  engine.ts                 NEW — orchestrator (see §6): shared rules + market rule-sets
  rules-shared.ts           extracted from current evaluateRisk where market-blind
  rules-binary.ts           current stake/payout rules (wrap existing evaluateRisk)
  rules-forex.ts            position risk, total open risk, margin level, SL-required, concentration
  decision.ts               RiskDecision type + reason-code registry (see §7)

src/server/actions/
  trades.ts                 extended: createTradeAction branches on input.market →
                            binary path (today's code path, unchanged) or forex path
                            (forex validation → forex pnl engine → Trade + ForexTradeDetail)
  forex-trades.ts           NEW — close/updated forex actions (realized P/L finalize)

src/lib/import/forex-mapper.ts   NEW — MT5/MT4-style statement rows → forex trades
```

## 3. Data model recap (details in DB audit §5)

`Trade.market` (`BINARY|FOREX`, default BINARY) · `ForexTradeDetail` 1:1 (side, volumeLots, entry/exit, SL/TP, pip snapshot, commission, swap, rMultiple, closeReason) · `Instrument` spec extension (contractSize, volumeMin/Max/Step, commissionPerLot, swapLong/Short, digits) · `RiskProfile` forex extensions (nullable) · optional `FxRate` cache. Existing rows: zero reinterpretation.

## 4. Market-specific validation & P/L flow

- **Binary (unchanged):** `createBinaryTradeSchema` = today's `createTradeSchema` (stake/payout/expiry/direction CALL-PUT). Close path: WIN/LOSS/TIE → `computeTradeProfitLoss` (Decimal) → `recomputeAccountBalanceInTx`.
- **Forex (new):** `createForexTradeSchema` requires account, instrument symbol (resolved to Instrument spec), side LONG/SHORT, volumeLots (≥ volumeMin, step-aligned), entryPrice, optional SL/TP, optional commission/swap overrides. Open trades carry `result=OPEN`, zero P/L. Close path: exitPrice (+optionally closeReason SL/TP) → `forex/pnl.ts` realized P/L (Decimal, account ccy, commission+swap deducted) → `Trade.profitLoss`, `ForexTradeDetail.exitPrice/rMultiple/closeReason`, atomic balance recompute — the same transactional pattern binary uses.
- **Partial closes (Phase 2+ decision):** either volume-remainder on the same row (`remainingLots`) or child-trade linkage; recommend child-row linkage (keeps equity walk append-only and audit-friendly). Not part of the minimum scope.
- **Display currency:** everything converts to `TradingAccount.currency` at write time using `fx-rate.ts`; conversion rate snapshot stored on the detail row for auditability.

## 5. Mermaid architecture diagram

```mermaid
flowchart TB
    subgraph UI[Next.js App Router - RSC + Client Components]
        BJ[Binary journal UI<br/>stake / payout / expiry]
        FJ[Forex journal UI<br/>lots / entry / SL / TP]
        DASH[Dashboard · Analytics · Discipline]
        MKT[Market data dashboard<br/>conditions · heatmap · sessions · news]
    end

    subgraph ACTIONS[Server Actions layer]
        TA[createTradeAction<br/>market switch]
        BA[Binary path<br/>existing logic - untouched]
        FA[Forex path<br/>NEW]
        SA[Accounts · Transactions · Withdrawals<br/>BalanceSync · Sessions · Goals - shared]
    end

    subgraph ENGINES[Pure calculation engines - src/lib/calc]
        BE[Binary engine<br/>stake · payout · breakeven<br/>Kelly · Martingale · MonteCarlo]
        FE[Forex engine NEW<br/>pip value · position size<br/>margin · realized/floating P/L · R-multiple]
        SH[Shared P/L math<br/>balance recompute · equity<br/>analytics · discipline]
    end

    subgraph RISK[Unified Risk Engine NEW - src/server/lib/risk]
        ORCH[Risk Orchestrator engine.ts]
        RS[Shared rules<br/>lockout · daily/weekly loss<br/>streak · max trades · cooldown · sessions]
        RB[Binary rules<br/>stake limit · payout sanity<br/>daily stake exposure]
        RF[Forex rules<br/>risk per position · total open risk<br/>margin level · SL required<br/>currency/correlated exposure]
        RD[RiskDecision<br/>allowed · severity · score<br/>reasonCodes · warnings<br/>violatedRules · remaining budget<br/>suggestedAction · lockout]
    end

    subgraph DATA[Prisma - PostgreSQL]
        T[(Trade spine<br/>market BINARY default<br/>profitLoss Decimal)]
        FTD[(ForexTradeDetail 1:1)]
        ACC[(TradingAccount<br/>+ Transactions)]
        INST[(Instrument spec<br/>contract · volume step · commission · swap)]
        RP[(RiskProfile<br/>shared + forex extensions)]
        AUD[(AuditLog · DailyScore<br/>BalanceCheck · Lockout)]
    end

    subgraph EXT[External - read-only]
        MD[Market data providers<br/>Deriv · TwelveData]
        NEWS[News: Finnhub · agent]
        AI[AI: Groq coach · reviews · OCR]
        TG[Telegram alerts]
    end

    BJ --> TA
    FJ --> TA
    TA -->|market=BINARY| BA --> BE
    TA -->|market=FOREX| FA --> FE
    BE --> T
    FE --> T
    FE --> FTD
    FA --> INST
    SA --> ACC
    BA --> ORCH
    FA --> ORCH
    ORCH --> RS --> RP
    ORCH --> RB
    ORCH --> RF
    ORCH --> RD
    T --> SH --> DASH
    ACC --> SH
    T --> AUD
    MD --> MKT
    NEWS --> MKT
    AI --> DASH
    TG --> DASH
    INST --> FE
```

## 6. Unified risk engine design (STEP 8 — proposal)

**Composition, not replacement.** The orchestrator gathers context once (account, risk profile, today/week trades, open positions, lockout, session/tz) and runs: shared rule-set → market rule-set → aggregates a single decision.

**Shared controls (all markets)** — today's 7 BLOCK rules + cooldown + sessions + discipline hooks:
daily loss % / flat cap · weekly loss % · daily profit target (stop-when-ahead) · max trades/day · max open trades · max consecutive losses → lockout · active lockout · trading-hours window · tilt signals.

**Binary-specific rule-set** (current behavior preserved):

- stake ≤ riskPerTradePercent × balance (today's WARN; stays WARN)
- daily stake exposure cap (NEW, optional: Σ stakes today ≤ X % balance — surfaces the real binary risk that daily-loss-on-closed-trades misses, see Binary audit B-4)
- payout sanity (payout < breakeven threshold → WARN "negative edge")
- recovery staking warning: if the suggested/last stake follows a Martingale/Fibonacci step ≥ N (from StakingPlan), WARN with worst-case exposure
- expiry within configured bounds

**Forex-specific rule-set** (new):

- risk-per-position: SL distance × lots × pip value ≤ X % balance (BLOCK if SL missing when profile requires SL)
- total open risk: Σ open-position risk ≤ Y % balance (BLOCK)
- margin level floor: equity/margin ≥ Z % (WARN/BLOCK using journal-derived equity + live-ish pricing)
- max leverage per account (BLOCK opening beyond it)
- max open positions / max lots per symbol (WARN)
- currency concentration: net exposure per currency ≤ cap (WARN; Phase 2+ when exposure engine ships)
- correlated-group concentration (WARN; Phase 2+)
- news/session blackout: HIGH-impact news within window for either currency (WARN, reuse `news/warning.ts`)
- swap/weekend-hold warning (INFO)

**Rule evaluation contract:** every rule returns `{code, severity: BLOCK|WARN|INFO, message, detail?}`; the orchestrator converts BLOCK → `allowed=false`, aggregates the rest.

## 7. Structured `RiskDecision` response (target shape)

```ts
type RiskSeverity = "OK" | "WARN" | "BLOCK";
type RiskDecision = {
  allowed: boolean; // false iff any BLOCK
  severity: RiskSeverity; // BLOCK > WARN > OK
  score: number; // 0-100 risk budget utilization (new; see below)
  reasonCodes: RiskReasonCode[]; // stable machine codes, e.g. "DAILY_LOSS_LIMIT", "FOREX_SL_REQUIRED"
  messages: string[]; // human-readable (today's `reasons` text, kept for UI)
  warnings: RiskWarning[]; // {code, message, detail?} — non-blocking
  violatedRules: { code: RiskReasonCode; severity: "BLOCK" | "WARN" }[];
  remainingRiskBudget: {
    // market-aware budget snapshot for UI meters
    dailyLossRemaining: string; // Decimal string, account ccy
    tradesRemaining: number;
    openSlotsRemaining: number;
    // forex only: totalOpenRiskRemaining, marginLevelProjected
  };
  suggestedAction:
    | "PROCEED"
    | "REDUCE_SIZE"
    | "WAIT_COOLDOWN"
    | "STOP_TRADING_TODAY"
    | "CLOSE_POSITIONS"
    | "ADD_STOP_LOSS";
  lockout?: { active: boolean; reason?: string; expiresAt?: string; overrideRequired?: boolean };
  context?: Record<string, string | number>; // today's `context` field, preserved
};
```

- `score` definition: 100 × (worst utilization across the applicable limits), so the existing Risk Meter can consume one number for both markets.
- `reasonCodes` registry lives in `decision.ts` with a stable enum + docs; Telegram/dashboard localize later.
- **Migration path:** Phase 2 ships the orchestrator with `rules-binary.ts` wrapping today's `evaluateRisk()` unchanged (same 8 rules, same text) and adds the new fields alongside; `createTradeAction` consumes `decision.allowed` exactly as it does today. Zero behavior change until forex rules are enabled per-account.

## 8. What this blueprint deliberately does NOT do

- No marketplug interface that forces binary into forex semantics (no "quantity=stake" equivalences).
- No event-sourcing/CQRS/actor rewrites — the transactional action + atomic recompute pattern is proven here and scales to the forex side.
- No live pricing dependency for journaling correctness (journal is authoritative; live bid/ask only enriches floating-P&L views and warnings).
- No execution/broker connectivity (permanent non-goal).
