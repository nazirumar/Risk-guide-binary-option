/**
 * Phase 5 — Trade quality & discipline analytics (spec §12).
 *
 * THE central principle: trade quality and financial outcome are SEPARATE
 * axes. A winning trade can be low quality (rule violations, impulsive
 * entry); a losing trade can be high quality (plan followed, rules kept).
 * The cross-tab below makes that visible; nothing maps outcome → quality.
 *
 * Quality inputs travel on the trade row:
 *   - followedPlan (spine, boolean)
 *   - setupQuality / executionQuality (1-5 scales)
 *   - disciplineScore (0-100)
 *   - ruleViolations: canonical keys below (free-form strings allowed and
 *     preserved, but only canonical keys score).
 */
export const CANONICAL_VIOLATIONS = [
  "IMPULSIVE_ENTRY",
  "REVENGE_TRADING",
  "OVERTRADING",
  "EARLY_EXIT",
  "MOVED_STOP",
  "OUTSIDE_SESSION",
  "NO_STOP_LOSS",
  "OVERSIZED_POSITION",
] as const;

export type CanonicalViolation = (typeof CANONICAL_VIOLATIONS)[number];

export interface QualityTradeInput {
  tradeId: string;
  followedPlan?: boolean | null;
  setupQuality?: number | null; // 1-5
  executionQuality?: number | null; // 1-5
  disciplineScore?: number | null; // 0-100
  ruleViolations?: readonly string[];
  netPnl?: number | null;
}

export interface QualityWeights {
  /** Weight of setup quality (1-5 → 0-100 scale). */
  setup: number;
  execution: number;
  discipline: number;
  /** Penalty per canonical violation (points). */
  violationPenalty: number;
  /** Penalty when the plan was NOT followed (points). */
  planPenalty: number;
}

export const DEFAULT_QUALITY_WEIGHTS: QualityWeights = {
  setup: 30,
  execution: 30,
  discipline: 25,
  violationPenalty: 8,
  planPenalty: 15,
};

export interface TradeQuality {
  tradeId: string;
  /** 0-100 composite (null when no quality inputs exist at all). */
  score: number | null;
  violations: string[];
  followedPlan: boolean | null;
  setupQuality: number | null;
  executionQuality: number | null;
  disciplineScore: number | null;
  /** Outcome bucket (reported SEPARATELY from the score). */
  outcome: "WIN" | "LOSS" | "BREAK_EVEN" | "OPEN" | "UNKNOWN";
}

export interface QualityReport {
  trades: TradeQuality[];
  avgScore: number | null;
  avgSetupQuality: number | null;
  avgExecutionQuality: number | null;
  avgDiscipline: number | null;
  /** % of reviewed trades that followed the plan. */
  planAdherenceRate: number | null;
  violationCounts: Record<string, number>;
  /** Cross-tab proving quality ≠ outcome. */
  qualityVsOutcome: {
    highQualityWinners: number;
    highQualityLosers: number;
    lowQualityWinners: number;
    lowQualityLosers: number;
  };
  recurringPatterns: { violation: string; count: number; netPnlWhenPresent: number | null }[];
  notes: string[];
}

const HIGH_QUALITY_THRESHOLD = 70;
const WIN_EPSILON = 0.005;

function outcomeOf(netPnl: number | null | undefined, closed: boolean): TradeQuality["outcome"] {
  if (!closed || netPnl == null || !Number.isFinite(netPnl)) return "OPEN";
  if (netPnl > WIN_EPSILON) return "WIN";
  if (netPnl < -WIN_EPSILON) return "LOSS";
  return "BREAK_EVEN";
}

/** Composite 0-100 score from the configured weights. Null without inputs. */
export function scoreTrade(
  trade: QualityTradeInput & { closed?: boolean },
  weights: QualityWeights = DEFAULT_QUALITY_WEIGHTS,
): TradeQuality {
  const canonical = (trade.ruleViolations ?? []).filter((v): v is CanonicalViolation =>
    (CANONICAL_VIOLATIONS as readonly string[]).includes(v),
  );
  const hasInputs =
    trade.setupQuality != null ||
    trade.executionQuality != null ||
    trade.disciplineScore != null ||
    trade.followedPlan != null ||
    canonical.length > 0;

  let score: number | null = null;
  if (hasInputs) {
    let s = 0;
    let totalWeight = 0;
    if (trade.setupQuality != null) {
      s += ((trade.setupQuality - 1) / 4) * 100 * weights.setup;
      totalWeight += weights.setup;
    }
    if (trade.executionQuality != null) {
      s += ((trade.executionQuality - 1) / 4) * 100 * weights.execution;
      totalWeight += weights.execution;
    }
    if (trade.disciplineScore != null) {
      s += trade.disciplineScore * weights.discipline;
      totalWeight += weights.discipline;
    }
    score = totalWeight > 0 ? s / totalWeight : 50;
    score -= canonical.length * weights.violationPenalty;
    if (trade.followedPlan === false) score -= weights.planPenalty;
    score = Math.max(0, Math.min(100, score));
  }

  return {
    tradeId: trade.tradeId,
    score,
    violations: [...(trade.ruleViolations ?? [])],
    followedPlan: trade.followedPlan ?? null,
    setupQuality: trade.setupQuality ?? null,
    executionQuality: trade.executionQuality ?? null,
    disciplineScore: trade.disciplineScore ?? null,
    outcome: outcomeOf(trade.netPnl, trade.closed ?? true),
  };
}

export function computeQualityReport(
  trades: readonly (QualityTradeInput & { closed?: boolean })[],
  weights: QualityWeights = DEFAULT_QUALITY_WEIGHTS,
): QualityReport {
  const scored = trades.map((t) => scoreTrade(t, weights));
  const withScore = scored.filter((t) => t.score !== null);
  const notes: string[] = [];

  const avg = (vals: number[]) =>
    vals.length > 0 ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  const reviewed = scored.filter((t) => t.followedPlan !== null);
  const planAdherenceRate =
    reviewed.length > 0
      ? (reviewed.filter((t) => t.followedPlan === true).length / reviewed.length) * 100
      : null;

  const violationCounts: Record<string, number> = {};
  for (const t of scored)
    for (const v of t.violations) violationCounts[v] = (violationCounts[v] ?? 0) + 1;

  const high = (t: TradeQuality) => t.score !== null && t.score >= HIGH_QUALITY_THRESHOLD;
  const low = (t: TradeQuality) => t.score !== null && t.score < HIGH_QUALITY_THRESHOLD;
  const isWin = (t: TradeQuality) => t.outcome === "WIN";
  const isLoss = (t: TradeQuality) => t.outcome === "LOSS";

  const qualityVsOutcome = {
    highQualityWinners: scored.filter((t) => high(t) && isWin(t)).length,
    highQualityLosers: scored.filter((t) => high(t) && isLoss(t)).length,
    lowQualityWinners: scored.filter((t) => low(t) && isWin(t)).length,
    lowQualityLosers: scored.filter((t) => low(t) && isLoss(t)).length,
  };
  if (qualityVsOutcome.lowQualityWinners > 0) {
    notes.push(
      `${qualityVsOutcome.lowQualityWinners} profitable trade(s) scored low on quality — wins are not proof of process.`,
    );
  }
  if (qualityVsOutcome.highQualityLosers > 0) {
    notes.push(
      `${qualityVsOutcome.highQualityLosers} losing trade(s) scored high on quality — losses are not proof of bad process.`,
    );
  }

  const recurringPatterns = Object.entries(violationCounts)
    .map(([violation, count]) => {
      const tradesWithIt = trades.filter(
        (t) => (t.ruleViolations ?? []).includes(violation) && t.netPnl != null,
      );
      return {
        violation,
        count,
        netPnlWhenPresent:
          tradesWithIt.length > 0
            ? tradesWithIt.reduce((a, t) => a + (t.netPnl as number), 0)
            : null,
      };
    })
    .sort((a, b) => b.count - a.count);
  if (scored.length === 0) notes.push("No reviewed trades yet.");
  else if (withScore.length === 0)
    notes.push(
      "No quality inputs recorded on any trade yet — scores activate as reviews are filled in.",
    );

  return {
    trades: scored,
    avgScore: avg(withScore.map((t) => t.score as number)),
    avgSetupQuality: avg(scored.map((t) => t.setupQuality).filter((v): v is number => v != null)),
    avgExecutionQuality: avg(
      scored.map((t) => t.executionQuality).filter((v): v is number => v != null),
    ),
    avgDiscipline: avg(scored.map((t) => t.disciplineScore).filter((v): v is number => v != null)),
    planAdherenceRate,
    violationCounts,
    qualityVsOutcome,
    recurringPatterns,
    notes,
  };
}
