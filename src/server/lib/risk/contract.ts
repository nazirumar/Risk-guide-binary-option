/**
 * Phase 2 — Unified Risk Engine CONTRACT.
 *
 * Design (docs/architecture/RISK_ENGINE_CONTRACT.md, extending the Phase 1
 * blueprint §6-7):
 *   - ONE structured decision shape for both markets.
 *   - The Phase 7 `evaluateRisk()` implementation stays the single source of
 *     rule evaluation for the shared rule-set. The V2 engine WRAPS it — it
 *     never reimplements, skips, or weakens those rules ("do not silently
 *     bypass existing risk checks").
 *   - Machine-readable `reasonCodes` are derived from the legacy human-readable
 *     reasons via a stable mapping table, so the legacy text stays the source
 *     of truth for wording and the codes stay the source of truth for logic.
 *
 * This module is pure (no DB) so the contract and mapping are unit-testable
 * without a database.
 */
import { z } from "zod";
import type { RiskCheckResult, RiskSeverity } from "@/server/lib/risk-check";

/** Severity re-exported with the same semantics as the legacy engine. */
export type TradeRiskSeverity = RiskSeverity;

/**
 * Stable machine codes. Derived from the legacy reason texts (see
 * `reasonCodeForReason`); adding a rule means adding a code + mapping entry.
 */
export const RISK_REASON_CODES = [
  "ACCOUNT_NOT_FOUND",
  "ACTIVE_LOCKOUT",
  "DAILY_LOSS_LIMIT",
  "DAILY_LOSS_AMOUNT_LIMIT",
  "WEEKLY_LOSS_LIMIT",
  "DAILY_PROFIT_TARGET_REACHED",
  "MAX_CONSECUTIVE_LOSSES",
  "MAX_TRADES_PER_DAY",
  "MAX_OPEN_TRADES",
  "RISK_PER_TRADE_EXCEEDED",
  "MARKET_NOT_ALLOWED",
  // ── Phase 4 (forex risk engine) — additive codes. They can only be
  // produced by the forex path; binary evaluations never emit them.
  "TRADE_RISK_EXCEEDS_LIMIT",
  "TRADE_RISK_MISSING_STOP_LOSS",
  "TRADE_RISK_INVALID",
  "TRADE_SIZE_LIMIT",
  "MIN_STOP_LOSS_DISTANCE",
  "OPEN_RISK_LIMIT_EXCEEDED",
  "MAX_OPEN_POSITIONS_EXCEEDED",
  "AGGREGATE_EXPOSURE_EXCEEDED",
  "MARGIN_UTILIZATION_WARNING",
  "MARGIN_INSUFFICIENT",
  "MARGIN_DATA_UNAVAILABLE",
  "DAILY_DRAWDOWN_LIMIT",
  "WEEKLY_DRAWDOWN_LIMIT",
  "MONTHLY_DRAWDOWN_LIMIT",
  "MAX_DRAWDOWN_LIMIT",
  "CURRENCY_CONCENTRATION",
  "CORRELATION_CONCENTRATION",
  "LOSS_STREAK",
  "COOLDOWN_ACTIVE",
  "ACCOUNT_DISABLED",
  "UNCLASSIFIED_RULE",
] as const;

export type RiskReasonCode = (typeof RISK_REASON_CODES)[number];

/** What the trader should do next. */
export const RECOMMENDED_ACTIONS = [
  "PROCEED",
  "REDUCE_SIZE",
  "STOP_TRADING_TODAY",
  "CLOSE_POSITIONS",
  "WAIT_OVERRIDE_EXPIRY",
  "REVIEW_ACCOUNT",
  // Phase 4 (forex) — additive.
  "ADD_STOP_LOSS",
  "WIDEN_STOP",
  "DIVERSIFY_EXPOSURE",
  "REVIEW_MARGIN",
] as const;

export type RecommendedAction = (typeof RECOMMENDED_ACTIONS)[number];

/** A rule that fired (BLOCK or WARN). */
export interface RiskRuleViolation {
  code: RiskReasonCode;
  severity: Exclude<TradeRiskSeverity, "OK">;
  /** The legacy human-readable reason (unchanged wording). */
  message: string;
}

/** Non-blocking advisory attached to the decision. */
export interface RiskWarning {
  code: RiskReasonCode;
  message: string;
}

/** What budget the trader still has, market-aware. Money values are
 *  Decimal-precise strings in the ACCOUNT currency; null = not computable. */
export interface RemainingRiskBudget {
  /** Account currency the money fields are denominated in. */
  currency: string | null;
  dailyLossRemaining: string | null;
  tradesRemaining: number | null;
  openSlotsRemaining: number | null;
  lossStreakRemaining: number | null;
  /** Per-trade exposure cap from the risk profile (limit, not remaining). */
  riskPerTradeLimit: string | null;
}

/** The standardized evaluation result (Phase 2 spec §5). */
export interface TradeRiskDecision {
  allowed: boolean;
  severity: TradeRiskSeverity;
  reasonCodes: RiskReasonCode[];
  warnings: RiskWarning[];
  violatedRules: RiskRuleViolation[];
  recommendedAction: RecommendedAction;
  remainingRiskBudget: RemainingRiskBudget;
  /** ISO timestamp of the evaluation. */
  evaluatedAt: string;
  /** Legacy context passthrough (Risk Meter etc.) — unchanged shape. */
  context?: RiskCheckResult["context"];
}

// ─── Zod validation of the response (spec: "validated responses") ────────────

export const riskReasonCodeSchema = z.enum(RISK_REASON_CODES);
export const recommendedActionSchema = z.enum(RECOMMENDED_ACTIONS);

export const tradeRiskDecisionSchema = z.object({
  allowed: z.boolean(),
  severity: z.enum(["OK", "WARN", "BLOCK"]),
  reasonCodes: z.array(riskReasonCodeSchema),
  warnings: z.array(z.object({ code: riskReasonCodeSchema, message: z.string() })),
  violatedRules: z.array(
    z.object({
      code: riskReasonCodeSchema,
      severity: z.enum(["WARN", "BLOCK"]),
      message: z.string(),
    }),
  ),
  recommendedAction: recommendedActionSchema,
  remainingRiskBudget: z.object({
    currency: z.string().nullable(),
    dailyLossRemaining: z.string().nullable(),
    tradesRemaining: z.number().int().nonnegative().nullable(),
    openSlotsRemaining: z.number().int().nonnegative().nullable(),
    lossStreakRemaining: z.number().int().nonnegative().nullable(),
    riskPerTradeLimit: z.string().nullable(),
  }),
  evaluatedAt: z.string(),
  context: z
    .object({
      dailyPL: z.string(),
      weeklyPL: z.string(),
      tradesToday: z.number(),
      openTrades: z.number(),
      currentLossStreak: z.number(),
      balance: z.string(),
      riskPerTradeLimit: z.string(),
    })
    .optional(),
});

// ─── Reason text → machine code mapping ──────────────────────────────────────

const REASON_CODE_RULES: readonly { prefix: string; code: RiskReasonCode }[] = [
  { prefix: "Active lockout:", code: "ACTIVE_LOCKOUT" },
  { prefix: "Daily loss amount limit reached", code: "DAILY_LOSS_AMOUNT_LIMIT" },
  { prefix: "Daily loss limit reached", code: "DAILY_LOSS_LIMIT" },
  { prefix: "Weekly loss limit reached", code: "WEEKLY_LOSS_LIMIT" },
  { prefix: "Daily profit target reached", code: "DAILY_PROFIT_TARGET_REACHED" },
  { prefix: "Max consecutive losses reached", code: "MAX_CONSECUTIVE_LOSSES" },
  { prefix: "Max trades per day reached", code: "MAX_TRADES_PER_DAY" },
  { prefix: "Too many open trades:", code: "MAX_OPEN_TRADES" },
  { prefix: "Stake ", code: "RISK_PER_TRADE_EXCEEDED" },
  { prefix: "Account not found.", code: "ACCOUNT_NOT_FOUND" },
];

/** Map a legacy reason string to its stable code (UNCLASSIFIED_RULE fallback). */
export function reasonCodeForReason(reason: string): RiskReasonCode {
  for (const rule of REASON_CODE_RULES) {
    if (reason.startsWith(rule.prefix)) return rule.code;
  }
  return "UNCLASSIFIED_RULE";
}

/** Recommended action per code — first BLOCK violation wins (legacy rule
 *  order is the priority order, and reasons arrive in that order). */
const ACTION_BY_CODE: Record<RiskReasonCode, RecommendedAction> = {
  ACCOUNT_NOT_FOUND: "REVIEW_ACCOUNT",
  ACTIVE_LOCKOUT: "WAIT_OVERRIDE_EXPIRY",
  DAILY_LOSS_LIMIT: "STOP_TRADING_TODAY",
  DAILY_LOSS_AMOUNT_LIMIT: "STOP_TRADING_TODAY",
  WEEKLY_LOSS_LIMIT: "STOP_TRADING_TODAY",
  DAILY_PROFIT_TARGET_REACHED: "STOP_TRADING_TODAY",
  MAX_CONSECUTIVE_LOSSES: "STOP_TRADING_TODAY",
  MAX_TRADES_PER_DAY: "STOP_TRADING_TODAY",
  MAX_OPEN_TRADES: "CLOSE_POSITIONS",
  RISK_PER_TRADE_EXCEEDED: "REDUCE_SIZE",
  MARKET_NOT_ALLOWED: "REVIEW_ACCOUNT",
  // Phase 4 (forex)
  TRADE_RISK_EXCEEDS_LIMIT: "REDUCE_SIZE",
  TRADE_RISK_MISSING_STOP_LOSS: "ADD_STOP_LOSS",
  TRADE_RISK_INVALID: "REVIEW_ACCOUNT",
  TRADE_SIZE_LIMIT: "REDUCE_SIZE",
  MIN_STOP_LOSS_DISTANCE: "WIDEN_STOP",
  OPEN_RISK_LIMIT_EXCEEDED: "CLOSE_POSITIONS",
  MAX_OPEN_POSITIONS_EXCEEDED: "CLOSE_POSITIONS",
  AGGREGATE_EXPOSURE_EXCEEDED: "REDUCE_SIZE",
  MARGIN_UTILIZATION_WARNING: "REDUCE_SIZE",
  MARGIN_INSUFFICIENT: "REVIEW_MARGIN",
  MARGIN_DATA_UNAVAILABLE: "REVIEW_MARGIN",
  DAILY_DRAWDOWN_LIMIT: "STOP_TRADING_TODAY",
  WEEKLY_DRAWDOWN_LIMIT: "STOP_TRADING_TODAY",
  MONTHLY_DRAWDOWN_LIMIT: "STOP_TRADING_TODAY",
  MAX_DRAWDOWN_LIMIT: "STOP_TRADING_TODAY",
  CURRENCY_CONCENTRATION: "DIVERSIFY_EXPOSURE",
  CORRELATION_CONCENTRATION: "DIVERSIFY_EXPOSURE",
  LOSS_STREAK: "REDUCE_SIZE",
  COOLDOWN_ACTIVE: "WAIT_OVERRIDE_EXPIRY",
  ACCOUNT_DISABLED: "REVIEW_ACCOUNT",
  UNCLASSIFIED_RULE: "REVIEW_ACCOUNT",
};

export function recommendedActionForCodes(codes: RiskReasonCode[]): RecommendedAction {
  if (codes.length === 0) return "PROCEED";
  for (const code of codes) {
    if (code === "RISK_PER_TRADE_EXCEEDED") continue; // WARN-only rule
    return ACTION_BY_CODE[code];
  }
  // Only WARN codes present.
  return "REDUCE_SIZE";
}
