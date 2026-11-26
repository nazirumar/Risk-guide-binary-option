/**
 * Phase 15 — Trading mistake classification (spec §7) + execution quality
 * engine (spec §8). Pure + deterministic.
 *
 * §7: configurable taxonomy; auto-detected violations use EXPLICIT rules on
 * recorded evidence and are tagged source=AUTO; manual declarations are
 * source=MANUAL — never conflated.
 * §8: transparent classification with contributing factors; a LOSING trade
 * can be EXCELLENT if the plan was followed (§8 explicitly).
 */
import { z } from "zod";

// ─── §7 Taxonomy ─────────────────────────────────────────────────────────────

export const MISTAKE_CATEGORIES = ["RISK", "ENTRY", "EXIT", "DISCIPLINE"] as const;
export type MistakeCategory = (typeof MISTAKE_CATEGORIES)[number];

export const MISTAKE_TYPES = [
  // Risk
  "RISK_EXCEEDED",
  "OVERSIZED_POSITION",
  "STOP_LOSS_WIDENED",
  "NO_STOP_LOSS",
  "EXCESSIVE_EXPOSURE",
  "DAILY_LOSS_LIMIT_VIOLATION",
  // Entry
  "EARLY_ENTRY",
  "LATE_ENTRY",
  "NO_CONFIRMATION",
  "CHASING_PRICE",
  "ENTRY_OUTSIDE_PLANNED_ZONE",
  "TRADING_AGAINST_BIAS",
  // Exit
  "PREMATURE_EXIT",
  "DELAYED_EXIT",
  "TARGET_IGNORED",
  "STOP_MOVED_WITHOUT_PLAN",
  "PARTIAL_EXIT_ERROR",
  // Discipline
  "REVENGE_TRADING",
  "FOMO",
  "OVERTRADING",
  "UNPLANNED_TRADE",
  "RESTRICTED_SESSION_TRADE",
  "NEWS_BLACKOUT_TRADE",
  "IMPULSIVE_ENTRY",
] as const;
export type MistakeType = (typeof MISTAKE_TYPES)[number];

export const CATEGORY_OF: Record<MistakeType, MistakeCategory> = {
  RISK_EXCEEDED: "RISK",
  OVERSIZED_POSITION: "RISK",
  STOP_LOSS_WIDENED: "RISK",
  NO_STOP_LOSS: "RISK",
  EXCESSIVE_EXPOSURE: "RISK",
  DAILY_LOSS_LIMIT_VIOLATION: "RISK",
  EARLY_ENTRY: "ENTRY",
  LATE_ENTRY: "ENTRY",
  NO_CONFIRMATION: "ENTRY",
  CHASING_PRICE: "ENTRY",
  ENTRY_OUTSIDE_PLANNED_ZONE: "ENTRY",
  TRADING_AGAINST_BIAS: "ENTRY",
  PREMATURE_EXIT: "EXIT",
  DELAYED_EXIT: "EXIT",
  TARGET_IGNORED: "EXIT",
  STOP_MOVED_WITHOUT_PLAN: "EXIT",
  PARTIAL_EXIT_ERROR: "EXIT",
  REVENGE_TRADING: "DISCIPLINE",
  FOMO: "DISCIPLINE",
  OVERTRADING: "DISCIPLINE",
  UNPLANNED_TRADE: "DISCIPLINE",
  RESTRICTED_SESSION_TRADE: "DISCIPLINE",
  NEWS_BLACKOUT_TRADE: "DISCIPLINE",
  IMPULSIVE_ENTRY: "ENTRY",
};

export const mistakeRecordSchema = z.object({
  tradeId: z.string().cuid().nullable().default(null),
  type: z.union([z.enum(MISTAKE_TYPES), z.string().min(2).max(60)]), // custom categories allowed
  category: z.enum(MISTAKE_CATEGORIES).nullable().default(null),
  /** AUTO (rule-detected with evidence) | MANUAL (trader-declared). */
  source: z.enum(["AUTO", "MANUAL"]),
  evidence: z.string().max(500).default(""),
  notes: z.string().max(2000).default(""),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
export type MistakeRecord = z.output<typeof mistakeRecordSchema>;

export interface AutoDetectionContext {
  /** Plan-vs-actual deviation codes from §4 (objective evidence). */
  deviationCodes: string[];
  plannedRiskAmount: number | null;
  actualRiskAmount: number | null;
  /** Daily loss limit violations already recorded by the risk engine. */
  dailyLossViolation: boolean;
  /** Trade taken outside the rulebook's allowed sessions. */
  sessionAllowed: boolean | null;
  /** Trade opened inside a configured news blackout window. */
  newsBlackout: boolean | null;
  /** Rulebook max trades/day; trades taken so far that day. */
  maxTradesPerDay: number | null;
  tradesTakenThatDay: number | null;
  /** Behavioral motivation (FOMO/REVENGE/IMPULSIVE are user-declared — AUTO only when recorded). */
  motivation: string | null;
}

export interface DetectedMistake {
  type: MistakeType;
  category: MistakeCategory;
  evidence: string;
}

/**
 * EXPLICIT auto-detection rules (§7). Every rule fires only on recorded,
 * objective evidence; nothing is inferred from outcomes (a profitable rule
 * violation is still a violation).
 */
export function detectMistakes(ctx: AutoDetectionContext): DetectedMistake[] {
  const out: DetectedMistake[] = [];
  const add = (type: MistakeType, evidence: string): void => {
    out.push({ type, category: CATEGORY_OF[type], evidence });
  };
  if (
    ctx.plannedRiskAmount != null &&
    ctx.actualRiskAmount != null &&
    ctx.actualRiskAmount > ctx.plannedRiskAmount * 1.05
  ) {
    add(
      "RISK_EXCEEDED",
      `actual risk ${ctx.actualRiskAmount.toFixed(2)} exceeds planned ${ctx.plannedRiskAmount.toFixed(2)} by ${((ctx.actualRiskAmount / ctx.plannedRiskAmount - 1) * 100).toFixed(1)}%`,
    );
  }
  if (ctx.deviationCodes.includes("STOP_WIDENED"))
    add(
      "STOP_LOSS_WIDENED",
      "actual stop farther from entry than planned (plan-vs-actual comparison)",
    );
  if (ctx.deviationCodes.includes("NO_STOP"))
    add("NO_STOP_LOSS", "plan defined a stop loss; the executed trade has none");
  if (ctx.deviationCodes.includes("EARLY_ENTRY"))
    add("EARLY_ENTRY", "entry before the planned entry level (objective price comparison)");
  if (ctx.deviationCodes.includes("LATE_ENTRY"))
    add("LATE_ENTRY", "entry after the planned entry zone");
  if (ctx.deviationCodes.includes("TARGET_MISSED_BEFORE_CLOSE"))
    add("TARGET_IGNORED", "closed before reaching the planned target");
  if (ctx.deviationCodes.includes("STOP_MOVED") || ctx.deviationCodes.includes("STOP_TIGHTENED"))
    add(
      "STOP_MOVED_WITHOUT_PLAN",
      "stop differs from the planned stop without a recorded plan amendment",
    );
  if (ctx.dailyLossViolation)
    add(
      "DAILY_LOSS_LIMIT_VIOLATION",
      "trade taken after the daily loss limit was already breached (risk engine)",
    );
  if (ctx.sessionAllowed === false)
    add("RESTRICTED_SESSION_TRADE", "session not in the rulebook's preferred sessions");
  if (ctx.newsBlackout === true)
    add("NEWS_BLACKOUT_TRADE", "entry inside a configured news blackout window");
  if (
    ctx.maxTradesPerDay != null &&
    ctx.tradesTakenThatDay != null &&
    ctx.tradesTakenThatDay > ctx.maxTradesPerDay
  ) {
    add(
      "OVERTRADING",
      `${ctx.tradesTakenThatDay} trades that day exceeds the rulebook maximum of ${ctx.maxTradesPerDay}`,
    );
  }
  if (ctx.motivation === "REVENGE") add("REVENGE_TRADING", "user-declared motivation: revenge");
  if (ctx.motivation === "FOMO") add("FOMO", "user-declared motivation: FOMO");
  if (ctx.motivation === "IMPULSIVE") add("IMPULSIVE_ENTRY", "user-declared motivation: impulsive");
  return out;
}

// ─── §8 Execution quality engine ─────────────────────────────────────────────

export const EXECUTION_QUALITY_CLASSES = [
  "EXCELLENT",
  "GOOD",
  "ACCEPTABLE",
  "POOR",
  "INSUFFICIENT_DATA",
] as const;
export type ExecutionQualityClass = (typeof EXECUTION_QUALITY_CLASSES)[number];

export interface ExecutionQualityInput {
  /** Absolute entry deviation % (plan vs actual, null when no plan). */
  entryDeviationPct: number | null;
  /** Absolute exit deviation vs planned target % (null when no plan). */
  exitDeviationPct: number | null;
  /** Recorded slippage in pips (null when unknown). */
  slippagePips: number | null;
  /** Recorded spread in pips (null when unknown). */
  spreadPips: number | null;
  /** Symbol's typical spread (pips) for a fair baseline. */
  typicalSpreadPips: number | null;
  stopLossCompliant: boolean | null; // stop respected as planned
  takeProfitCompliant: boolean | null;
  sizeCompliant: boolean | null; // risk within plan (±5%)
  planAdherenceScore: number | null; // §4 score 0..100
  /** Did the trader deviate from the plan (self-declared or plan-comparison)? */
  planFollowed: boolean | null;
}

export interface ExecutionQualityFactor {
  factor: string;
  value: number | string | boolean | null;
  /** POSITIVE | NEUTRAL | NEGATIVE contribution to the score. */
  impact: "POSITIVE" | "NEUTRAL" | "NEGATIVE";
  points: number; // earned points (max shown in message)
  detail: string;
}

export interface ExecutionQualityResult {
  classification: ExecutionQualityClass;
  score: number; // 0..100 transparent
  factors: ExecutionQualityFactor[];
  note: string;
}

/**
 * Transparent scoring: start at 100; deduct for each negative factor.
 * PROFITABILITY IS NOT A FACTOR (§8) — a losing trade executed per plan can
 * be EXCELLENT; a winning trade that violated the plan cannot.
 */
export function classifyExecutionQuality(input: ExecutionQualityInput): ExecutionQualityResult {
  const factors: ExecutionQualityFactor[] = [];
  let score = 100;
  let knowns = 0;
  const note =
    "Execution quality measures HOW the trade was executed against the plan — never the outcome. A losing trade with clean execution remains EXCELLENT; a winner that violated the plan cannot be.";
  const factor = (
    name: string,
    value: number | string | boolean | null,
    impact: ExecutionQualityFactor["impact"],
    points: number,
    detail: string,
    known: boolean,
  ): void => {
    factors.push({ factor: name, value, impact, points, detail });
    if (known) knowns++;
  };

  // Entry deviation (≤ 0.05% excellent, ≤ 0.15% acceptable, worse = deduct).
  if (input.entryDeviationPct != null) {
    const ad = Math.abs(input.entryDeviationPct);
    if (ad <= 0.05)
      factor(
        "Entry deviation",
        `${ad.toFixed(3)}%`,
        "POSITIVE",
        0,
        "within 5 bps of the planned entry",
        true,
      );
    else if (ad <= 0.15)
      factor(
        "Entry deviation",
        `${ad.toFixed(3)}%`,
        "NEUTRAL",
        -5,
        "moderate deviation from the planned entry",
        true,
      );
    else {
      factor(
        "Entry deviation",
        `${ad.toFixed(3)}%`,
        "NEGATIVE",
        -20,
        "large deviation from the planned entry",
        true,
      );
      score -= 20;
    }
  } else factor("Entry deviation", null, "NEUTRAL", 0, "no planned entry recorded", false);

  // Exit deviation vs planned target.
  if (input.exitDeviationPct != null) {
    const ad = Math.abs(input.exitDeviationPct);
    if (ad <= 0.1)
      factor(
        "Exit vs target",
        `${ad.toFixed(3)}%`,
        "POSITIVE",
        0,
        "closed at/near the planned target",
        true,
      );
    else if (input.takeProfitCompliant === false) {
      factor(
        "Exit vs target",
        `${ad.toFixed(3)}%`,
        "NEGATIVE",
        -15,
        "closed away from the planned target",
        true,
      );
      score -= 15;
    } else
      factor(
        "Exit vs target",
        `${ad.toFixed(3)}%`,
        "NEUTRAL",
        0,
        "exit differs from plan target (may be a valid management decision)",
        true,
      );
  } else factor("Exit vs target", null, "NEUTRAL", 0, "no planned target recorded", false);

  // Slippage.
  if (input.slippagePips != null) {
    if (input.slippagePips <= 1)
      factor("Slippage", `${input.slippagePips} pips`, "POSITIVE", 0, "low slippage", true);
    else if (input.slippagePips <= 3)
      factor("Slippage", `${input.slippagePips} pips`, "NEUTRAL", -5, "moderate slippage", true);
    else {
      factor(
        "Slippage",
        `${input.slippagePips} pips`,
        "NEGATIVE",
        -15,
        "high slippage (market conditions or broker)",
        true,
      );
      score -= 15;
    }
  } else factor("Slippage", null, "NEUTRAL", 0, "not recorded", false);

  // Spread vs the symbol's typical spread.
  if (input.spreadPips != null && input.typicalSpreadPips != null && input.typicalSpreadPips > 0) {
    const ratio = input.spreadPips / input.typicalSpreadPips;
    if (ratio <= 1.2)
      factor(
        "Spread",
        `${input.spreadPips} pips (typical ${input.typicalSpreadPips})`,
        "POSITIVE",
        0,
        "spread near typical levels",
        true,
      );
    else if (ratio <= 2)
      factor(
        "Spread",
        `${input.spreadPips} pips (typical ${input.typicalSpreadPips})`,
        "NEUTRAL",
        -5,
        "elevated spread",
        true,
      );
    else {
      factor(
        "Spread",
        `${input.spreadPips} pips (typical ${input.typicalSpreadPips})`,
        "NEGATIVE",
        -10,
        "spread far above typical — avoidable cost if discretionary",
        true,
      );
      score -= 10;
    }
  } else
    factor(
      "Spread",
      input.spreadPips != null ? `${input.spreadPips} pips` : null,
      "NEUTRAL",
      0,
      input.typicalSpreadPips == null
        ? "no typical-spread baseline for this symbol"
        : "not recorded",
      false,
    );

  // Compliance trio — the §8 core.
  if (input.stopLossCompliant != null) {
    if (!input.stopLossCompliant) {
      factor("Stop-loss compliance", false, "NEGATIVE", -25, "stop not respected as planned", true);
      score -= 25;
    } else factor("Stop-loss compliance", true, "POSITIVE", 0, "stop respected", true);
  } else factor("Stop-loss compliance", null, "NEUTRAL", 0, "no planned stop recorded", false);
  if (input.takeProfitCompliant != null && input.takeProfitCompliant === false) {
    factor(
      "Take-profit compliance",
      false,
      "NEGATIVE",
      -10,
      "planned target not followed (see exit factor)",
      true,
    );
    score -= 10;
  }
  if (input.sizeCompliant != null) {
    if (!input.sizeCompliant) {
      factor(
        "Position-size compliance",
        false,
        "NEGATIVE",
        -25,
        "risk exceeded the planned amount",
        true,
      );
      score -= 25;
    } else
      factor("Position-size compliance", true, "POSITIVE", 0, "size within the planned risk", true);
  } else factor("Position-size compliance", null, "NEUTRAL", 0, "no planned risk recorded", false);

  // Plan adherence (§4 score) as the holistic factor.
  if (input.planFollowed != null) {
    if (!input.planFollowed) {
      factor("Plan adherence", false, "NEGATIVE", -20, "trader deviated from the plan", true);
      score -= 20;
    } else factor("Plan adherence", true, "POSITIVE", 0, "plan followed", true);
  } else if (input.planAdherenceScore != null) {
    if (input.planAdherenceScore < 70) {
      factor(
        "Plan adherence",
        `${input.planAdherenceScore}%`,
        "NEGATIVE",
        -20,
        "several plan fields deviated",
        true,
      );
      score -= 20;
    } else
      factor(
        "Plan adherence",
        `${input.planAdherenceScore}%`,
        "POSITIVE",
        0,
        "most plan fields executed as planned",
        true,
      );
  } else factor("Plan adherence", null, "NEUTRAL", 0, "no plan linked to this trade", false);

  // INSUFFICIENT_DATA when almost nothing was known (§8/§21).
  if (knowns <= 1) {
    return {
      classification: "INSUFFICIENT_DATA",
      score: 0,
      factors,
      note: `${note} Not enough recorded execution data (plan links, slippage, compliance) — complete the journal fields for meaningful classification.`,
    };
  }
  score = Math.max(0, score);
  const classification: ExecutionQualityClass =
    score >= 90 ? "EXCELLENT" : score >= 75 ? "GOOD" : score >= 55 ? "ACCEPTABLE" : "POOR";
  return { classification, score, factors, note };
}

/** Aggregate execution-quality rows (§9 execution behavior). */
export function summarizeExecutionQuality(results: ExecutionQualityResult[]): {
  excellent: number;
  good: number;
  acceptable: number;
  poor: number;
  insufficient: number;
  averageScore: number | null;
  prematureExitRate: number | null;
} {
  const counts: {
    excellent: number;
    good: number;
    acceptable: number;
    poor: number;
    insufficient: number;
  } = { excellent: 0, good: 0, acceptable: 0, poor: 0, insufficient: 0 };
  const keyByClass: Record<string, keyof typeof counts> = {
    EXCELLENT: "excellent",
    GOOD: "good",
    ACCEPTABLE: "acceptable",
    POOR: "poor",
    INSUFFICIENT_DATA: "insufficient",
  };
  for (const r of results) counts[keyByClass[r.classification]]++;
  const scored = results
    .filter((r) => r.classification !== "INSUFFICIENT_DATA")
    .map((r) => r.score);
  return {
    ...counts,
    averageScore:
      scored.length > 0
        ? Math.round((scored.reduce((a, b) => a + b, 0) / scored.length) * 10) / 10
        : null,
    prematureExitRate:
      results.length > 0
        ? Math.round(
            (results.filter((r) =>
              r.factors.some((f) => f.factor === "Exit vs target" && f.impact === "NEGATIVE"),
            ).length /
              results.length) *
              1000,
          ) / 10
        : null,
  };
}
