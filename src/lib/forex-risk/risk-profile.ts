/**
 * Phase 4 — Forex risk profile configuration (spec §4).
 *
 * A risk profile is PER-ACCOUNT (1:1 `ForexRiskProfile` row) and fully
 * user-configurable: every threshold is nullable, where null = the rule is
 * DISABLED (never a hidden default). No universal profile is hardcoded for
 * all traders — the shipped `CONSERVATIVE_STARTER_PROFILE` is an EXAMPLE
 * starting point, explicitly not a guarantee of safety.
 *
 * Pure module: types + Zod validation + pure helpers, no DB.
 */
import { z } from "zod";

// ─── Rule codes (§3/§13 vocabulary; superset of the Phase 2 codes) ──────────

export const FOREX_RISK_RULE_CODES = [
  // shared / unified contract codes
  "ACCOUNT_NOT_FOUND",
  "ACCOUNT_DISABLED",
  "MARKET_NOT_ALLOWED",
  "ACTIVE_LOCKOUT",
  "COOLDOWN_ACTIVE",
  "DAILY_LOSS_LIMIT",
  "DAILY_LOSS_AMOUNT_LIMIT",
  "WEEKLY_LOSS_LIMIT",
  "DAILY_PROFIT_TARGET_REACHED",
  "MAX_CONSECUTIVE_LOSSES",
  "MAX_TRADES_PER_DAY",
  // forex-specific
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
  "TRADE_FREQUENCY_LIMIT",
  // Phase 8 — economic-calendar news risk (§8): the user's news settings
  // decide WARN vs BLOCK vs OFF; the profile override can harden or disable.
  "NEWS_BLACKOUT",
  "NEWS_CALENDAR_UNAVAILABLE",
] as const;

export type ForexRiskRuleCode = (typeof FOREX_RISK_RULE_CODES)[number];

/** Per-rule behavior on top of the typed thresholds (§4 "Warn or block"). */
export interface ForexRuleOverride {
  enabled?: boolean;
  action?: "WARN" | "BLOCK";
}

export type ForexRuleOverrides = Partial<Record<ForexRiskRuleCode, ForexRuleOverride>>;

// ─── Profile config ──────────────────────────────────────────────────────────

/** What a daily/drawdown limit measures (§7/§8 — methodology is explicit). */
export type LossBasis = "REALIZED_ONLY" | "REALIZED_PLUS_UNREALIZED";
export type DrawdownBasis = "BALANCE" | "EQUITY";
/** How a position without a stop-loss is risked in open-risk totals (§6). */
export type MissingStopLossPolicy = "FULL_PER_TRADE_BUDGET" | "REFERENCE_PRICE";

export interface ForexRiskProfileConfig {
  // Per-trade
  maxRiskPerTradePercent: number | null;
  maxFixedCashRisk: number | null;
  maxLots: number | null;
  minStopLossPips: number | null;
  requireStopLoss: boolean;
  // Daily
  maxDailyLossPercent: number | null;
  maxDailyLossAmount: number | null;
  maxTradesPerDay: number | null;
  maxConsecutiveLosses: number | null;
  dailyProfitLockPercent: number | null;
  lossBasis: LossBasis;
  // Portfolio
  maxTotalOpenRiskPercent: number | null;
  maxTotalOpenRiskAmount: number | null;
  maxOpenPositions: number | null;
  maxAggregateExposure: number | null;
  maxMarginUtilizationPercent: number | null;
  minFreeMargin: number | null;
  // Drawdown
  maxDailyDrawdownPercent: number | null;
  maxWeeklyDrawdownPercent: number | null;
  maxMonthlyDrawdownPercent: number | null;
  maxDrawdownPercent: number | null;
  drawdownBasis: DrawdownBasis;
  // Exposure / correlation thresholds (§9/§10)
  /** Max NET exposure per currency as % of total gross. Null = disabled. */
  maxNetCurrencyExposurePercent: number | null;
  /** |Pearson r| above which two symbols count as correlated. Null = disabled. */
  correlationThreshold: number | null;
  // Behavior
  missingStopLossPolicy: MissingStopLossPolicy;
  cooldownMinutes: number | null;
  lockoutMinutes: number | null;
  /** Reduction (0-100) applied to the per-trade budget after a loss streak — never escalation. */
  lossStreakRiskReductionPercent: number | null;
  ruleOverrides: ForexRuleOverrides;
  /** Monotonic version stamped onto risk events (audit §13). */
  version: number;
}

// ─── Zod validation (input normalization at every boundary) ──────────────────

const nullablePercent = z
  .union([z.number(), z.string(), z.null()])
  .optional()
  .transform((v) => (v === "" || v === undefined ? null : v === null ? null : Number(v)))
  .refine((v) => v === null || (Number.isFinite(v) && v > 0 && v <= 100), "Must be null or 0-100");

const nullableMoney = z
  .union([z.number(), z.string(), z.null()])
  .optional()
  .transform((v) => (v === "" || v === undefined ? null : v === null ? null : Number(v)))
  .refine((v) => v === null || (Number.isFinite(v) && v >= 0), "Must be null or ≥ 0");

const nullableCount = (max: number) =>
  z
    .union([z.number(), z.string(), z.null()])
    .optional()
    .transform((v) => (v === "" || v === undefined ? null : v === null ? null : Number(v)))
    .refine(
      (v) => v === null || (Number.isInteger(v) && v >= 0 && v <= max),
      `Must be null or an integer 0-${max}`,
    );

const nullableLots = z
  .union([z.number(), z.string(), z.null()])
  .optional()
  .transform((v) => (v === "" || v === undefined ? null : v === null ? null : Number(v)))
  .refine((v) => v === null || (Number.isFinite(v) && v > 0), "Must be null or > 0 lots");

export const forexRiskProfileConfigSchema = z.object({
  maxRiskPerTradePercent: nullablePercent,
  maxFixedCashRisk: nullableMoney,
  maxLots: nullableLots,
  minStopLossPips: z
    .union([z.number(), z.string(), z.null()])
    .optional()
    .transform((v) => (v === "" || v === undefined ? null : v === null ? null : Number(v)))
    .refine((v) => v === null || (Number.isFinite(v) && v > 0), "Must be null or > 0 pips"),
  requireStopLoss: z.boolean().default(true),

  maxDailyLossPercent: nullablePercent,
  maxDailyLossAmount: nullableMoney,
  maxTradesPerDay: nullableCount(10_000),
  maxConsecutiveLosses: nullableCount(10_000),
  dailyProfitLockPercent: nullablePercent,
  lossBasis: z
    .enum(["REALIZED_ONLY", "REALIZED_PLUS_UNREALIZED"])
    .default("REALIZED_PLUS_UNREALIZED"),

  maxTotalOpenRiskPercent: nullablePercent,
  maxTotalOpenRiskAmount: nullableMoney,
  maxOpenPositions: nullableCount(1000),
  maxAggregateExposure: nullableMoney,
  maxMarginUtilizationPercent: nullablePercent,
  minFreeMargin: nullableMoney,

  maxDailyDrawdownPercent: nullablePercent,
  maxWeeklyDrawdownPercent: nullablePercent,
  maxMonthlyDrawdownPercent: nullablePercent,
  maxDrawdownPercent: nullablePercent,
  drawdownBasis: z.enum(["BALANCE", "EQUITY"]).default("EQUITY"),

  maxNetCurrencyExposurePercent: nullablePercent,
  correlationThreshold: z
    .union([z.number(), z.string(), z.null()])
    .optional()
    .transform((v) => (v === "" || v === undefined ? null : v === null ? null : Number(v)))
    .refine(
      (v) => v === null || (Number.isFinite(v) && v >= 0 && v <= 1),
      "Must be null or a coefficient 0-1",
    ),
  missingStopLossPolicy: z
    .enum(["FULL_PER_TRADE_BUDGET", "REFERENCE_PRICE"])
    .default("FULL_PER_TRADE_BUDGET"),
  cooldownMinutes: nullableCount(60 * 24 * 30),
  lockoutMinutes: nullableCount(60 * 24 * 365),
  lossStreakRiskReductionPercent: nullablePercent,
  ruleOverrides: z
    .record(
      z.string(),
      z.object({ enabled: z.boolean().optional(), action: z.enum(["WARN", "BLOCK"]).optional() }),
    )
    .default({}),
  version: z.number().int().positive().max(1_000_000).default(1),
});

export type ForexRiskProfileInput = z.input<typeof forexRiskProfileConfigSchema>;

// ─── Shipped profiles ────────────────────────────────────────────────────────

/** An all-disabled profile: nothing fires until the user configures rules. */
export function emptyForexRiskProfile(version = 1): ForexRiskProfileConfig {
  return {
    maxRiskPerTradePercent: null,
    maxFixedCashRisk: null,
    maxLots: null,
    minStopLossPips: null,
    requireStopLoss: true,
    maxDailyLossPercent: null,
    maxDailyLossAmount: null,
    maxTradesPerDay: null,
    maxConsecutiveLosses: null,
    dailyProfitLockPercent: null,
    lossBasis: "REALIZED_PLUS_UNREALIZED",
    maxTotalOpenRiskPercent: null,
    maxTotalOpenRiskAmount: null,
    maxOpenPositions: null,
    maxAggregateExposure: null,
    maxMarginUtilizationPercent: null,
    minFreeMargin: null,
    maxDailyDrawdownPercent: null,
    maxWeeklyDrawdownPercent: null,
    maxMonthlyDrawdownPercent: null,
    maxDrawdownPercent: null,
    drawdownBasis: "EQUITY",
    maxNetCurrencyExposurePercent: null,
    correlationThreshold: null,
    missingStopLossPolicy: "FULL_PER_TRADE_BUDGET",
    cooldownMinutes: null,
    lockoutMinutes: null,
    lossStreakRiskReductionPercent: null,
    ruleOverrides: {},
    version,
  };
}

/**
 * CONSERVATIVE STARTER PROFILE — an EXAMPLE, not a guarantee of safety
 * (spec §4). Widely used conservative defaults; the user is expected to
 * adjust every threshold to their own broker, market and risk tolerance.
 */
export const CONSERVATIVE_STARTER_PROFILE: ForexRiskProfileConfig = {
  maxRiskPerTradePercent: 1,
  maxFixedCashRisk: null,
  maxLots: null,
  minStopLossPips: 5,
  requireStopLoss: true,
  maxDailyLossPercent: 3,
  maxDailyLossAmount: null,
  maxTradesPerDay: 10,
  maxConsecutiveLosses: 3,
  dailyProfitLockPercent: null,
  lossBasis: "REALIZED_PLUS_UNREALIZED",
  maxTotalOpenRiskPercent: 6,
  maxTotalOpenRiskAmount: null,
  maxOpenPositions: 5,
  maxAggregateExposure: null,
  maxMarginUtilizationPercent: 50,
  minFreeMargin: null,
  maxDailyDrawdownPercent: 3,
  maxWeeklyDrawdownPercent: 6,
  maxMonthlyDrawdownPercent: 10,
  maxDrawdownPercent: 15,
  drawdownBasis: "EQUITY",
  maxNetCurrencyExposurePercent: 60,
  correlationThreshold: 0.7,
  missingStopLossPolicy: "FULL_PER_TRADE_BUDGET",
  cooldownMinutes: 15,
  lockoutMinutes: null,
  lossStreakRiskReductionPercent: 50,
  ruleOverrides: {},
  version: 1,
};

/** Validate + normalize a config through the Zod boundary. Throws on garbage. */
export function parseForexRiskProfile(input: ForexRiskProfileInput): ForexRiskProfileConfig {
  return forexRiskProfileConfigSchema.parse(input) as ForexRiskProfileConfig;
}

/** Resolve the effective per-rule behavior (enabled + WARN/BLOCK). */
export function resolveRuleAction(
  config: ForexRiskProfileConfig,
  code: ForexRiskRuleCode,
): { enabled: boolean; action: "WARN" | "BLOCK" } {
  const o = config.ruleOverrides[code];
  return { enabled: o?.enabled ?? true, action: o?.action ?? "BLOCK" };
}

/**
 * Effective per-trade cash budget in account currency:
 *   min(percent budget, fixed cap) × (1 − streak reduction)   [reduction ONLY]
 * Any component disabled → skipped; nothing enabled → null (no budget rule).
 */
export function effectivePerTradeBudget(
  config: ForexRiskProfileConfig,
  basisValue: number,
  streakActive: boolean,
): {
  amount: number | null;
  reducedByStreak: boolean;
  components: { percentBudget: number | null; fixedBudget: number | null };
} {
  const percentBudget =
    config.maxRiskPerTradePercent !== null
      ? (basisValue * config.maxRiskPerTradePercent) / 100
      : null;
  const fixedBudget = config.maxFixedCashRisk;
  const amounts = [percentBudget, fixedBudget].filter((v): v is number => v !== null);
  if (amounts.length === 0)
    return { amount: null, reducedByStreak: false, components: { percentBudget, fixedBudget } };
  const binding = Math.min(...amounts);
  if (streakActive && config.lossStreakRiskReductionPercent !== null) {
    const reduced = binding * (1 - config.lossStreakRiskReductionPercent / 100);
    return { amount: reduced, reducedByStreak: true, components: { percentBudget, fixedBudget } };
  }
  return { amount: binding, reducedByStreak: false, components: { percentBudget, fixedBudget } };
}

/** Percentage-of-value helper shared by the rule engines. */
export function percentOf(value: number, pct: number): number {
  return (value * pct) / 100;
}
