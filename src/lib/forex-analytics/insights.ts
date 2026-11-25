/**
 * Phase 5 — Data-driven insights (spec §13 "Insights").
 *
 * Every insight is derived from actual computed rows. With insufficient
 * data the insight is OMITTED (never manufactured) and the note explains
 * what is missing. Minimum sample: ≥ 5 closed trades for "best/weakest"
 * claims; ≥ 10 for "recurring pattern" claims.
 */
import type { BreakdownRow } from "./breakdowns";
import type { CoreMetrics } from "./metrics";
import type { QualityReport } from "./quality";

export interface InsightRow {
  kind:
    | "BEST_STRATEGY"
    | "WEAKEST_STRATEGY"
    | "BEST_SESSION"
    | "MOST_TRADED_PAIR"
    | "LARGEST_RECURRING_LOSS"
    | "AVG_RISK";
  title: string;
  detail: string;
  sampleSize: number;
}

const MIN_SAMPLE = 5;
const MIN_PATTERN_SAMPLE = 10;

export function generateInsights(args: {
  metrics: CoreMetrics;
  byStrategy: readonly BreakdownRow[];
  bySession: readonly BreakdownRow[];
  bySymbol: readonly BreakdownRow[];
  quality?: QualityReport | null;
  avgRiskPct?: number | null;
}): { insights: InsightRow[]; notes: string[] } {
  const insights: InsightRow[] = [];
  const notes: string[] = [];

  const rankable = (rows: readonly BreakdownRow[]) =>
    rows.filter((r) => r.sampleSize >= MIN_SAMPLE);

  // Best / weakest strategy — by net P&L among rankable groups.
  const strategies = rankable(args.byStrategy);
  if (strategies.length >= 2) {
    const sorted = [...strategies].sort((a, b) => b.netPnl - a.netPnl);
    const best = sorted[0];
    const worst = sorted[sorted.length - 1];
    insights.push({
      kind: "BEST_STRATEGY",
      title: `Best-performing strategy: ${best.label}`,
      detail: `${best.sampleSize} trades, net ${best.netPnl.toFixed(2)}, win rate ${best.winRate?.toFixed(1) ?? "—"}%.`,
      sampleSize: best.sampleSize,
    });
    insights.push({
      kind: "WEAKEST_STRATEGY",
      title: `Weakest-performing strategy: ${worst.label}`,
      detail: `${worst.sampleSize} trades, net ${worst.netPnl.toFixed(2)}, win rate ${worst.winRate?.toFixed(1) ?? "—"}%.`,
      sampleSize: worst.sampleSize,
    });
  } else {
    notes.push(
      `Strategy insights need ≥ 2 strategies with ≥ ${MIN_SAMPLE} closed trades each — not enough data yet.`,
    );
  }

  const sessions = rankable(args.bySession);
  if (sessions.length >= 1) {
    const best = [...sessions].sort((a, b) => b.netPnl - a.netPnl)[0];
    insights.push({
      kind: "BEST_SESSION",
      title: `Best-performing session: ${best.label}`,
      detail: `${best.sampleSize} trades, net ${best.netPnl.toFixed(2)}, avg R ${best.avgR?.toFixed(2) ?? "—"}.`,
      sampleSize: best.sampleSize,
    });
  } else {
    notes.push(
      `Session insights need ≥ ${MIN_SAMPLE} closed trades per session — not enough data yet.`,
    );
  }

  const symbols = [...args.bySymbol].sort((a, b) => b.sampleSize - a.sampleSize);
  if (symbols.length >= 1 && symbols[0].sampleSize > 0) {
    insights.push({
      kind: "MOST_TRADED_PAIR",
      title: `Most traded instrument: ${symbols[0].label}`,
      detail: `${symbols[0].sampleSize} of ${args.metrics.sampleSize} closed trades.`,
      sampleSize: symbols[0].sampleSize,
    });
  }

  // Largest recurring loss pattern: canonical violations ordered by cost.
  const patterns =
    args.quality?.recurringPatterns.filter((p) => p.count >= 3 && (p.netPnlWhenPresent ?? 0) < 0) ??
    [];
  if (patterns.length > 0) {
    const worst = [...patterns].sort(
      (a, b) => (a.netPnlWhenPresent as number) - (b.netPnlWhenPresent as number),
    )[0];
    insights.push({
      kind: "LARGEST_RECURRING_LOSS",
      title: `Largest recurring loss pattern: ${worst.violation}`,
      detail: `Present on ${worst.count} trades; combined net P&L when present: ${(worst.netPnlWhenPresent as number).toFixed(2)}.`,
      sampleSize: worst.count,
    });
  } else if (args.metrics.sampleSize >= MIN_PATTERN_SAMPLE) {
    notes.push(
      "No recurring loss pattern yet (needs ≥ 3 occurrences of a rule violation with negative net P&L).",
    );
  }

  if (args.avgRiskPct != null) {
    insights.push({
      kind: "AVG_RISK",
      title: `Average risk per trade: ${args.avgRiskPct.toFixed(2)}%`,
      detail: `Over ${args.metrics.rMissingCount === 0 ? "all" : `${args.metrics.sampleSize - args.metrics.rMissingCount} of ${args.metrics.sampleSize}`} closed trades with a recorded risk.`,
      sampleSize: args.metrics.sampleSize,
    });
  }

  return { insights, notes };
}
