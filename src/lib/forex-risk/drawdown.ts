/**
 * Phase 4 — Drawdown protection engine (spec §8).
 *
 * Reference points are EXPLICIT and documented:
 *   - Daily/weekly/monthly drawdown: the PEAK WITHIN the period window →
 *     current value, as a % of that peak.
 *   - Account (peak-to-current) drawdown: the ALL-TIME peak → current, % of
 *     the peak.
 *   - Maximum historical drawdown: the worst (peak − value)/peak over the
 *     whole supplied snapshot series.
 *
 * The peak reference comes from the AccountEquitySnapshot series (written by
 * the risk engine and risk center) — historical equity is NEVER reconstructed
 * from trade rows and passed off as exact (§8 rule).
 *
 * Balance-based vs equity-based is the profile's `drawdownBasis` policy; the
 * same math runs on either series.
 *
 * Zero/missing values are safe: a peak ≤ 0 yields a null drawdown (not a
 * divide-by-zero, not a fabricated percentage) and an explicit assumption.
 */
import { startOfDayUtc, startOfWeekUtc, startOfMonthUtc } from "./daily-loss";
import { resolveRuleAction, type ForexRiskProfileConfig } from "./risk-profile";
import type { RuleEvaluation } from "./decision";

export interface EquitySnapshotInput {
  at: Date;
  /** Value per the selected basis (equity or balance — caller maps). */
  value: number;
}

export interface PeriodDrawdown {
  /** Peak value within the window (null when the window has no positive value). */
  peak: number | null;
  /** Current value at evaluation time. */
  current: number;
  /** (peak − current)/peak × 100. Null when the peak is not computable. */
  drawdownPercent: number | null;
  /** Peak timestamp (disclosure). */
  peakAt: Date | null;
}

export interface DrawdownResult {
  daily: PeriodDrawdown;
  weekly: PeriodDrawdown;
  monthly: PeriodDrawdown;
  /** Peak-to-current over the WHOLE series. */
  account: PeriodDrawdown;
  /** Worst historical drawdown over the whole series (null when unknowable). */
  maxHistoricalDrawdownPercent: number | null;
  evaluations: RuleEvaluation[];
  assumptions: string[];
}

/** Peak-within-window → current drawdown. */
function periodDrawdown(
  series: readonly EquitySnapshotInput[],
  windowStart: Date,
  current: number,
): PeriodDrawdown {
  const inWindow = series.filter((s) => s.at >= windowStart && s.value > 0);
  if (inWindow.length === 0) {
    return { peak: null, current, drawdownPercent: null, peakAt: null };
  }
  let peak = inWindow[0];
  for (const s of inWindow) if (s.value > peak.value) peak = s;
  return {
    peak: peak.value,
    current,
    drawdownPercent: peak.value > 0 ? ((peak.value - current) / peak.value) * 100 : null,
    peakAt: peak.at,
  };
}

/** Worst peak-to-trough drawdown over the whole series (running peak). */
function maxHistoricalDrawdown(series: readonly EquitySnapshotInput[]): number | null {
  let runningPeak = -Infinity;
  let worst: number | null = null;
  for (const s of series) {
    if (!Number.isFinite(s.value) || s.value <= 0) continue;
    if (s.value > runningPeak) runningPeak = s.value;
    const dd = ((runningPeak - s.value) / runningPeak) * 100;
    if (worst === null || dd > worst) worst = dd;
  }
  return worst;
}

export function evaluateDrawdown(
  series: readonly EquitySnapshotInput[],
  args: {
    config: ForexRiskProfileConfig;
    /** Current value per the profile's drawdownBasis (equity or balance). */
    currentValue: number;
    now: Date;
    timeZone: string;
  },
): DrawdownResult {
  const { config } = args;
  const assumptions: string[] = [];
  const evaluations: RuleEvaluation[] = [];

  const daily = periodDrawdown(series, startOfDayUtc(args.now, args.timeZone), args.currentValue);
  const weekly = periodDrawdown(series, startOfWeekUtc(args.now, args.timeZone), args.currentValue);
  const monthly = periodDrawdown(
    series,
    startOfMonthUtc(args.now, args.timeZone),
    args.currentValue,
  );
  const account = periodDrawdown(series, new Date(0), args.currentValue);
  const maxHistorical = maxHistoricalDrawdown(series);

  const checks: {
    code:
      | "DAILY_DRAWDOWN_LIMIT"
      | "WEEKLY_DRAWDOWN_LIMIT"
      | "MONTHLY_DRAWDOWN_LIMIT"
      | "MAX_DRAWDOWN_LIMIT";
    limit: number | null;
    dd: PeriodDrawdown;
    label: string;
  }[] = [
    {
      code: "DAILY_DRAWDOWN_LIMIT",
      limit: config.maxDailyDrawdownPercent,
      dd: daily,
      label: "Daily",
    },
    {
      code: "WEEKLY_DRAWDOWN_LIMIT",
      limit: config.maxWeeklyDrawdownPercent,
      dd: weekly,
      label: "Weekly",
    },
    {
      code: "MONTHLY_DRAWDOWN_LIMIT",
      limit: config.maxMonthlyDrawdownPercent,
      dd: monthly,
      label: "Monthly",
    },
    {
      code: "MAX_DRAWDOWN_LIMIT",
      limit: config.maxDrawdownPercent,
      dd: account,
      label: "Account peak-to-current",
    },
  ];

  for (const { code, limit, dd, label } of checks) {
    if (limit === null) continue;
    if (dd.drawdownPercent === null) {
      assumptions.push(
        `${label} drawdown not computable (no positive peak in the snapshot window) — the limit is not evaluated rather than guessed.`,
      );
      continue;
    }
    if (dd.drawdownPercent >= limit) {
      const act = resolveRuleAction(config, code);
      evaluations.push({
        code,
        action: act.action,
        fired: true,
        message: `${label} drawdown ${dd.drawdownPercent.toFixed(2)}% reached the configured limit ${limit}%.`,
        details: {
          drawdownPercent: dd.drawdownPercent.toFixed(2),
          limitPercent: String(limit),
          peak: dd.peak?.toFixed(2) ?? "—",
          current: dd.current.toFixed(2),
          peakAt: dd.peakAt?.toISOString() ?? "—",
        },
      });
    }
  }

  assumptions.push(
    `Drawdown basis: ${config.drawdownBasis}; peaks come from the AccountEquitySnapshot series (${series.length} snapshots supplied).`,
  );
  if (series.length === 0) {
    assumptions.push(
      "No snapshots supplied yet — period drawdowns will activate as the risk center records equity points.",
    );
  }

  return {
    daily,
    weekly,
    monthly,
    account,
    maxHistoricalDrawdownPercent: maxHistorical,
    evaluations,
    assumptions,
  };
}
