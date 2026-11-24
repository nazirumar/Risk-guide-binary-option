# Risk Engine Contract

**Code:** `src/server/lib/risk/contract.ts` + `engine.ts` · wraps `src/server/lib/risk-check.ts` (Phase 7) · **Tests:** `tests/multi-market/{risk-contract,forex-trade-action}.test.ts`

## 1. The non-negotiable: wrap, never bypass

`evaluateRisk()` (Phase 7) remains the single implementation of the shared rule-set — lockout, daily loss (percent + flat), weekly loss, daily profit target, consecutive losses, trades/day, open trades, risk-per-trade WARN. `evaluateTradeRisk()` calls it for **every** market. The V2 layer can only ADD a block (`MARKET_NOT_ALLOWED`, `ACCOUNT_NOT_FOUND`); it cannot skip, weaken, or reimplement the shared rules. Test `risk engine V2: matches the legacy engine exactly` pins allowed/severity equality with the legacy engine on the same state.

## 2. Standardized decision shape (Phase 2 spec §5)

```ts
interface TradeRiskDecision {
  allowed: boolean;
  severity: "OK" | "WARN" | "BLOCK";
  reasonCodes: RiskReasonCode[]; // stable machine codes, priority order
  warnings: { code; message }[]; // non-blocking advisories
  violatedRules: { code; severity; message }[]; // legacy wording preserved
  recommendedAction: RecommendedAction; // PROCEED | REDUCE_SIZE | STOP_TRADING_TODAY |
  // CLOSE_POSITIONS | WAIT_OVERRIDE_EXPIRY | REVIEW_ACCOUNT
  remainingRiskBudget: {
    currency: string | null; // money is account-currency; null = not computable
    dailyLossRemaining: string | null; // binding cap (percent vs flat) − losses today
    tradesRemaining: number | null;
    openSlotsRemaining: number | null;
    lossStreakRemaining: number | null;
    riskPerTradeLimit: string | null;
  };
  evaluatedAt: string; // ISO timestamp
  context?: RiskCheckResult["context"]; // legacy Risk-Meter payload, unchanged
}
```

Every returned decision is validated against `tradeRiskDecisionSchema` (Zod) before it leaves the engine — a malformed decision is a programming error, not a silent payload.

## 3. Reason-code mapping

Legacy reasons are human-readable strings; codes are derived by a stable prefix table (`reasonCodeForReason`) with `UNCLASSIFIED_RULE` fallback. Codes: `ACTIVE_LOCKOUT`, `DAILY_LOSS_LIMIT`, `DAILY_LOSS_AMOUNT_LIMIT`, `WEEKLY_LOSS_LIMIT`, `DAILY_PROFIT_TARGET_REACHED`, `MAX_CONSECUTIVE_LOSSES`, `MAX_TRADES_PER_DAY`, `MAX_OPEN_TRADES`, `RISK_PER_TRADE_EXCEEDED`, `MARKET_NOT_ALLOWED`, `ACCOUNT_NOT_FOUND`. `recommendedActionForCodes` walks the codes in rule-priority order: first BLOCK wins; WARN-only → `REDUCE_SIZE`. Legacy wording stays the source of truth for text; codes are the source of truth for logic.

## 4. Entry point

```ts
evaluateTradeRisk(proposal: {
  userId; tradingAccountId; market: MarketKey;
  stake?;          // binary
  direction?;      // binary CALL|PUT
  riskAmount?;     // forex planned risk (account currency)
}, opts?: { now?: Date }): Promise<
  { ok: true; decision: TradeRiskDecision } | { ok: false; error: string }
>;
```

Flow: ownership-scoped account lookup → `ACCOUNT_NOT_FOUND` block if missing → registry `MARKET_NOT_ALLOWED` block if the market doesn't match the account → legacy `evaluateRisk` (stake = `stake` for binary, `riskAmount ?? 0` for forex; direction omitted for forex) → profile-aware budget → Zod-validated decision.

## 5. Phase 2 scope boundaries

- **No forex quantitative rules yet** (margin level, total open risk, leverage caps, SL-required, concentration/correlation). `RiskProfile` already carries the nullable forex config columns (`forexRiskPerPositionPercent`, `forexMaxTotalOpenRiskPercent`, `forexMinMarginLevelPercent`, `forexMaxLeverage`, `forexRequireStopLoss` default true, `forexMaxOpenPositions`) reserved for the Phase 3 rule-set.
- **Binary behavior unchanged:** `createTradeAction` still calls `evaluateRisk()` directly; the V2 engine is additive and its binary branch is behavior-identical (tested).
- `opts.now` is honored end-to-end for deterministic tests (same convention as the legacy engine).
