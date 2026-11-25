/**
 * Phase 4 — Forex risk decision model (spec §3).
 *
 * Extends the Phase 2 unified contract additively:
 *   - new severity vocabulary INFO..CRITICAL (the legacy OK/WARN/BLOCK stays
 *     for the shared contract and maps onto the new scale);
 *   - explicit decision outcomes ALLOW / ALLOW_WITH_WARNING / BLOCK — a
 *     warning NEVER silently becomes an approval and a blocked trade is
 *     never presented as approved;
 *   - evaluationId / accountId / market stamps.
 *
 * Aggregation is deterministic and pure: the worst violated rule decides the
 * outcome; per-rule WARN/BLOCK actions are honored (a BLOCK-action rule
 * always blocks, a WARN-action rule only warns).
 */
import { z } from "zod";
import { FOREX_RISK_RULE_CODES, type ForexRiskRuleCode } from "./risk-profile";

// ─── Severity + outcomes ─────────────────────────────────────────────────────

export const RISK_SEVERITY_LEVELS = ["INFO", "LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;
export type RiskSeverityLevel = (typeof RISK_SEVERITY_LEVELS)[number];

export const DECISION_OUTCOMES = ["ALLOW", "ALLOW_WITH_WARNING", "BLOCK"] as const;
export type DecisionOutcome = (typeof DECISION_OUTCOMES)[number];

const LEVEL_RANK: Record<RiskSeverityLevel, number> = {
  INFO: 0,
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
  CRITICAL: 4,
};

/** Severity for a rule when it fires with the given action. */
export function severityForAction(action: "WARN" | "BLOCK"): RiskSeverityLevel {
  return action === "BLOCK" ? "HIGH" : "MEDIUM";
}

// ─── Violations / warnings with calculation values ──────────────────────────

export interface ForexRuleViolation {
  code: ForexRiskRuleCode;
  severity: RiskSeverityLevel;
  action: "WARN" | "BLOCK";
  message: string;
  /** The actual numbers behind the rule (§14: "show the rule and values"). */
  details?: Record<string, string>;
}

export interface ForexRiskWarning {
  code: ForexRiskRuleCode;
  message: string;
  details?: Record<string, string>;
}

/** Forex extension of the shared RemainingRiskBudget (§5/Q3 budget). */
export interface ForexRemainingRiskBudget {
  currency: string;
  /** Remaining daily loss budget (account currency), null when no limit. */
  dailyLossRemaining: number | null;
  /** Remaining per-trade cash budget (after streak reduction), null when unset. */
  perTradeRiskRemaining: number | null;
  /** Remaining open-risk budget, null when no limit. */
  openRiskRemaining: number | null;
  /** Remaining drawdown headroom in %, null when no limit. */
  drawdownRemainingPercent: number | null;
  openPositionSlotsRemaining: number | null;
  tradesRemainingToday: number | null;
  marginUtilizationPercent: number | null;
}

// ─── Decision (superset of the Phase 2 TradeRiskDecision fields) ─────────────

export interface ForexRiskDecision {
  allowed: boolean;
  outcome: DecisionOutcome;
  severity: RiskSeverityLevel;
  /** Legacy-compatible severity for the shared contract (OK | WARN | BLOCK). */
  legacySeverity: "OK" | "WARN" | "BLOCK";
  reasonCodes: ForexRiskRuleCode[];
  warnings: ForexRiskWarning[];
  violatedRules: ForexRuleViolation[];
  recommendedAction: string;
  remainingRiskBudget: ForexRemainingRiskBudget;
  evaluatedAt: string;
  evaluationId: string;
  accountId: string;
  market: "FOREX";
  /** Assumptions/uncertainties disclosed with the decision (§11 etc.). */
  assumptions: string[];
}

export const forexRiskDecisionSchema = z.object({
  allowed: z.boolean(),
  outcome: z.enum(DECISION_OUTCOMES),
  severity: z.enum(RISK_SEVERITY_LEVELS),
  legacySeverity: z.enum(["OK", "WARN", "BLOCK"]),
  reasonCodes: z.array(z.enum(FOREX_RISK_RULE_CODES)),
  warnings: z.array(
    z.object({
      code: z.enum(FOREX_RISK_RULE_CODES),
      message: z.string(),
      details: z.record(z.string(), z.string()).optional(),
    }),
  ),
  violatedRules: z.array(
    z.object({
      code: z.enum(FOREX_RISK_RULE_CODES),
      severity: z.enum(RISK_SEVERITY_LEVELS),
      action: z.enum(["WARN", "BLOCK"]),
      message: z.string(),
      details: z.record(z.string(), z.string()).optional(),
    }),
  ),
  recommendedAction: z.string(),
  remainingRiskBudget: z.object({
    currency: z.string(),
    dailyLossRemaining: z.number().nullable(),
    perTradeRiskRemaining: z.number().nullable(),
    openRiskRemaining: z.number().nullable(),
    drawdownRemainingPercent: z.number().nullable(),
    openPositionSlotsRemaining: z.number().nullable(),
    tradesRemainingToday: z.number().nullable(),
    marginUtilizationPercent: z.number().nullable(),
  }),
  evaluatedAt: z.string(),
  evaluationId: z.string(),
  accountId: z.string(),
  market: z.literal("FOREX"),
  assumptions: z.array(z.string()),
});

/** Validate a decision against the schema (engine exits). */
export function finalizeForexDecision(decision: ForexRiskDecision): ForexRiskDecision {
  return forexRiskDecisionSchema.parse(decision) as ForexRiskDecision;
}

// ─── Aggregation ─────────────────────────────────────────────────────────────

export interface RuleEvaluation {
  code: ForexRiskRuleCode;
  action: "WARN" | "BLOCK";
  fired: boolean;
  message?: string;
  details?: Record<string, string>;
}

export const ACTION_BY_CODE: Partial<Record<ForexRiskRuleCode, string>> = {
  TRADE_RISK_EXCEEDS_LIMIT: "REDUCE_SIZE",
  TRADE_RISK_MISSING_STOP_LOSS: "ADD_STOP_LOSS",
  TRADE_SIZE_LIMIT: "REDUCE_SIZE",
  MIN_STOP_LOSS_DISTANCE: "WIDEN_STOP",
  OPEN_RISK_LIMIT_EXCEEDED: "CLOSE_POSITIONS",
  MAX_OPEN_POSITIONS_EXCEEDED: "CLOSE_POSITIONS",
  AGGREGATE_EXPOSURE_EXCEEDED: "REDUCE_SIZE",
  MARGIN_UTILIZATION_WARNING: "REDUCE_SIZE",
  MARGIN_INSUFFICIENT: "REVIEW_MARGIN",
  DAILY_LOSS_LIMIT: "STOP_TRADING_TODAY",
  DAILY_LOSS_AMOUNT_LIMIT: "STOP_TRADING_TODAY",
  DAILY_DRAWDOWN_LIMIT: "STOP_TRADING_TODAY",
  WEEKLY_LOSS_LIMIT: "STOP_TRADING_TODAY",
  WEEKLY_DRAWDOWN_LIMIT: "STOP_TRADING_TODAY",
  MONTHLY_DRAWDOWN_LIMIT: "STOP_TRADING_TODAY",
  MAX_DRAWDOWN_LIMIT: "STOP_TRADING_TODAY",
  DAILY_PROFIT_TARGET_REACHED: "STOP_TRADING_TODAY",
  MAX_CONSECUTIVE_LOSSES: "STOP_TRADING_TODAY",
  LOSS_STREAK: "REDUCE_SIZE",
  MAX_TRADES_PER_DAY: "STOP_TRADING_TODAY",
  TRADE_FREQUENCY_LIMIT: "STOP_TRADING_TODAY",
  ACTIVE_LOCKOUT: "WAIT_OVERRIDE_EXPIRY",
  COOLDOWN_ACTIVE: "WAIT_OVERRIDE_EXPIRY",
  CURRENCY_CONCENTRATION: "DIVERSIFY_EXPOSURE",
  CORRELATION_CONCENTRATION: "DIVERSIFY_EXPOSURE",
  MARGIN_DATA_UNAVAILABLE: "REVIEW_MARGIN",
  TRADE_RISK_INVALID: "REVIEW_ACCOUNT",
  ACCOUNT_NOT_FOUND: "REVIEW_ACCOUNT",
  ACCOUNT_DISABLED: "REVIEW_ACCOUNT",
  MARKET_NOT_ALLOWED: "REVIEW_ACCOUNT",
  // Phase 8 (§8) — news-risk rules.
  NEWS_BLACKOUT: "POSTPONE_ENTRY",
  NEWS_CALENDAR_UNAVAILABLE: "SYNC_CALENDAR",
};

/**
 * Combine rule evaluations into one deterministic decision.
 *  - fired BLOCK rules → outcome BLOCK (trade never approved);
 *  - fired WARN rules (no blocks) → ALLOW_WITH_WARNING;
 *  - nothing fired → ALLOW with INFO severity.
 * The worst severity across fired rules decides `severity`.
 */
export function aggregateDecision(
  evaluations: readonly RuleEvaluation[],
  args: {
    evaluationId: string;
    accountId: string;
    currency: string;
    evaluatedAt: string;
    budget: ForexRemainingRiskBudget;
    assumptions?: string[];
  },
): ForexRiskDecision {
  const fired = evaluations.filter((e) => e.fired);
  const violations: ForexRuleViolation[] = fired.map((e) => ({
    code: e.code,
    severity: severityForAction(e.action),
    action: e.action,
    message: e.message ?? `Rule ${e.code} fired.`,
    details: e.details,
  }));

  const blocked = violations.some((v) => v.action === "BLOCK");
  const outcome: DecisionOutcome = blocked
    ? "BLOCK"
    : violations.length > 0
      ? "ALLOW_WITH_WARNING"
      : "ALLOW";
  const severity: RiskSeverityLevel = blocked
    ? violations
        .filter((v) => v.action === "BLOCK")
        .reduce<RiskSeverityLevel>(
          (max, v) => (LEVEL_RANK[v.severity] > LEVEL_RANK[max] ? v.severity : max),
          "LOW",
        )
    : violations.length > 0
      ? violations.reduce<RiskSeverityLevel>(
          (max, v) => (LEVEL_RANK[v.severity] > LEVEL_RANK[max] ? v.severity : max),
          "LOW",
        )
      : "INFO";

  const violationsForAction = blocked ? violations.filter((v) => v.action === "BLOCK") : violations;
  const recommendedAction =
    violationsForAction.length === 0
      ? "PROCEED"
      : (ACTION_BY_CODE[violationsForAction[0].code] ?? "REVIEW_ACCOUNT");

  return {
    allowed: !blocked,
    outcome,
    severity,
    legacySeverity: blocked ? "BLOCK" : violations.length > 0 ? "WARN" : "OK",
    reasonCodes: violations.map((v) => v.code),
    warnings: violations
      .filter((v) => v.action === "WARN")
      .map((v) => ({ code: v.code, message: v.message, details: v.details })),
    violatedRules: violations,
    recommendedAction,
    remainingRiskBudget: args.budget,
    evaluatedAt: args.evaluatedAt,
    evaluationId: args.evaluationId,
    accountId: args.accountId,
    market: "FOREX",
    assumptions: args.assumptions ?? [],
  };
}

/** Build a BLOCK decision for hard failures (invalid proposal, no account). */
export function hardBlock(
  code: ForexRiskRuleCode,
  message: string,
  args: {
    evaluationId: string;
    accountId: string;
    currency: string;
    evaluatedAt: string;
    details?: Record<string, string>;
  },
): ForexRiskDecision {
  return finalizeForexDecision({
    allowed: false,
    outcome: "BLOCK",
    severity: "CRITICAL",
    legacySeverity: "BLOCK",
    reasonCodes: [code],
    warnings: [],
    violatedRules: [
      { code, severity: "CRITICAL", action: "BLOCK", message, details: args.details },
    ],
    recommendedAction: ACTION_BY_CODE[code] ?? "REVIEW_ACCOUNT",
    remainingRiskBudget: {
      currency: args.currency,
      dailyLossRemaining: null,
      perTradeRiskRemaining: null,
      openRiskRemaining: null,
      drawdownRemainingPercent: null,
      openPositionSlotsRemaining: null,
      tradesRemainingToday: null,
      marginUtilizationPercent: null,
    },
    evaluatedAt: args.evaluatedAt,
    evaluationId: args.evaluationId,
    accountId: args.accountId,
    market: "FOREX",
    assumptions: [],
  });
}

export { FOREX_RISK_RULE_CODES };
export type { ForexRiskRuleCode };
