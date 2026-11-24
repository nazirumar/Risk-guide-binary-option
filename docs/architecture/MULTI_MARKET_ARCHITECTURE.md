# Multi-Market Architecture (Phase 2)

**Status:** implemented in Phase 2 · **Phase 1 blueprint:** `docs/audit/PHASE_1_ARCHITECTURE_BLUEPRINT.md` · **Scope discipline:** shared infrastructure only — the forex calculation engine (pip value, position sizing, margin, realized P/L, close flows) is deliberately Phase 3.

## 1. The one-paragraph design

The existing Binary Options journal stays byte-for-byte what it was: the `Trade` table keeps its binary-native columns (`stake`, `payoutPercent`, `expiryMinutes`, `direction CALL/PUT`), the balance engine keeps deriving `currentBalance = startingBalance + Σ transactions + Σ trade.profitLoss`, and every binary action path is untouched. Multi-market support is layered on top of that spine additively: a `market` discriminator on `Trade` and `TradingAccount` (nullable on accounts), a 1:1 `ForexTradeDetail` side-table for forex specifics, a centralized market registry with capability flags, a unified risk-engine contract that **wraps** (never replaces) the Phase 7 `evaluateRisk()`, market-scoped analytics providers with currency-isolated combining, and a `createForexTradeAction` that follows the exact conventions of the binary path.

## 2. Components (all shipped in Phase 2)

| Component                                       | Code                                                                                                                                                             | Doc                              |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| Market registry (identity + capabilities + Zod) | `src/lib/markets/registry.ts`                                                                                                                                    | `MARKET_REGISTRY.md`             |
| Account market support                          | `TradingAccount.market/leverage/marginCurrency/equity` columns, `createTradingAccountAction`/`updateTradingAccountAction` wiring                                 | `TRADING_ACCOUNT_MODEL.md`       |
| Unified trade core                              | `Trade.market` column + `ForexTradeDetail` table, `src/server/lib/trade-core.ts`, forex schemas in `src/lib/validation.ts`, `src/server/actions/forex-trades.ts` | `UNIFIED_TRADE_MODEL.md`         |
| Risk engine contract                            | `src/server/lib/risk/contract.ts` + `engine.ts` (wraps `evaluateRisk`)                                                                                           | `RISK_ENGINE_CONTRACT.md`        |
| Analytics contract                              | `src/lib/analytics/{contract,binary-provider,forex-provider,combine}.ts`                                                                                         | `ANALYTICS_CONTRACT.md`          |
| Migration                                       | `prisma/migrations/20261124120000_phase2_multi_market_core/` (additive, verified on real Postgres)                                                               | Phase 2 implementation report §6 |

## 3. Diagram

```mermaid
flowchart TB
    subgraph SHARED[Shared infrastructure - unchanged behavior]
        TA[createTradeAction - binary path<br/>evaluateRisk - atomic recompute - audit]
        AC[accounts - transactions - withdrawals<br/>balance-sync - sessions - goals]
        BAL[Balance engine<br/>calc/account-balance.ts - market-blind]
    end

    subgraph MM[Phase 2 multi-market layer]
        REG[Market Registry<br/>identity + capabilities]
        CORE[Unified Trade Core<br/>Trade.market + ForexTradeDetail<br/>trade-core.ts mapper]
        RISK[evaluateTradeRisk V2<br/>wraps evaluateRisk - never bypasses]
        ANA[Analytics providers<br/>binary payout stats / forex P&L stats<br/>currency-isolated combining]
        FXA[createForexTradeAction<br/>ownership - validation - V2 risk<br/>atomic spine+detail create]
    end

    subgraph DATA[Prisma PostgreSQL]
        T[(Trade spine<br/>market discriminator default BINARY_OPTIONS)]
        FTD[(ForexTradeDetail 1:1<br/>lots - entry/exit - SL/TP<br/>commission - swap - R)]
        ACC[(TradingAccount<br/>market nullable - leverage - equity)]
    end

    TA --> T
    FXA --> RISK
    FXA --> T
    FXA --> FTD
    REG --> FXA
    REG --> RISK
    REG --> ANA
    T --> CORE
    FTD --> CORE
    T --> BAL
    ACC --> BAL
    RISK --> CORE
    ANA --> CORE
```

## 4. Invariants (enforced by code + tests)

1. **Binary behavior is untouched.** `createTradeAction` still calls `evaluateRisk()` directly; binary rows never get a `ForexTradeDetail`; the binary contract schemas are pinned by regression tests.
2. **`Trade.profitLoss` is the only realized-P/L sink.** Whatever market produces the number, the balance engine and analytics stay market-blind.
3. **Ownership everywhere.** Every multi-market loader/action scopes by userId (`getUnifiedTrade`, `evaluateTradeRisk`, `createForexTradeAction`).
4. **The registry is the only place markets are named.** Feature code branches on capabilities, not on scattered market strings.
5. **The risk contract adds, never removes.** A market mismatch can only BLOCK; the shared rule-set always runs.
6. **Currencies never mix.** Analytics combine per-currency and flag mixed currencies instead of converting (no FX-rate source exists yet).
7. **No execution.** Nothing in this phase places, routes, or auto-executes any order — the platform journals and evaluates only.

## 5. What is intentionally NOT in Phase 2

Forex calculation engine (pip value, position sizing, margin/leverage math, realized/floating P/L, R-multiple production), forex close/partial-close flows, forex UI, MT5 integration, FX-rate conversion, forex-specific risk rules (margin level, open-risk caps, concentration), currency/stocks/crypto/futures markets. Each is queued with rationale in `docs/audit/PHASE_1_PRIORITIZED_BACKLOG.md` (P2/P4) and must not be started before the Phase 2 acceptance report is accepted.
