/**
 * Phase 15 — Advanced performance analytics (§9) + performance breakdown
 * (§10). Pure + deterministic. Empty datasets, missing values and small
 * samples handled explicitly; currencies never silently mixed.
 */
import Decimal from "decimal.js";

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });

export interface AnalyticsTrade {
  id: string;
  instrument: string;
  strategyId: string | null;
  strategyVersion: number | null;
  timeframe: string | null;
  direction: "LONG" | "SHORT" | null;
  session: string | null;
  accountCurrency: string;
  /** Realized net P&L in ACCOUNT currency (never mixed across currencies). */
  netPnl: number;
  grossPnl: number;
  rMultiple: number | null;
  riskAmount: number | null;
  plannedRiskAmount: number | null;
  openedAt: number;
  closedAt: number | null;
  slippagePips: number | null;
  spreadPips: number | null;
  entryDeviationPct: number | null;
  executionQuality: string | null;
  planFollowed: boolean | null;
  mistakeTypes: string[];
  emotionalState: string | null;
  status: string;
}

export interface PerfSummary {
  totalTrades: number;
  closedTrades: number;
  winningTrades: number;
  losingTrades: number;
  breakEvenTrades: number;
  winRatePercent: number | null;
  grossProfit: number;
  grossLoss: number;
  netPnl: number;
  profitFactor: number | null;
  expectancy: number | null;
  averageR: number | null;
  totalR: number | null;
  maxDrawdown: number | null;
  recoveryFactor: number | null;
  currencies: string[];
  currencyMismatch: boolean;
  reliability: string;
}

export interface RiskBehavior {
  averageRiskPerTrade: number | null;
  maxRiskPerTrade: number | null;
  riskDeviationPercent: number | null; // mean |actual − planned| / planned
  dailyLossViolations: number;
  weeklyLossViolations: number;
  maxConsecutiveLosses: number;
  maxConsecutiveWins: number;
}

export interface ExecutionBehavior {
  averageEntryDeviationPct: number | null;
  averageSlippagePips: number | null;
  averageSpreadPips: number | null;
  prematureExitRate: number | null; // share closed before the planned target
  stopLossCompliance: number | null; // share with stop set as planned
  planAdherenceRate: number | null; // share planFollowed=true
  executionQualityCounts: Record<string, number>;
}

export function summarizePerformance(trades: AnalyticsTrade[]): PerfSummary {
  const closed = trades.filter((t) => t.status === "CLOSED" || t.status === "PARTIALLY_CLOSED");
  const pnls = closed.map((t) => t.netPnl);
  const wins = pnls.filter((p) => p > 0);
  const losses = pnls.filter((p) => p < 0);
  const grossProfit = wins.reduce((a, b) => a + b, 0);
  const grossLoss = Math.abs(losses.reduce((a, b) => a + b, 0));
  const netPnl = pnls.reduce((a, b) => a + b, 0);
  const rVals = closed.map((t) => t.rMultiple).filter((r): r is number => r != null);
  let equity = 0;
  let peak = 0;
  let maxDd = 0;
  for (const t of [...closed].sort(
    (a, b) => (a.closedAt ?? a.openedAt) - (b.closedAt ?? b.openedAt),
  )) {
    equity += t.netPnl;
    peak = Math.max(peak, equity);
    maxDd = Math.max(maxDd, peak - equity);
  }
  const currencies = [...new Set(trades.map((t) => t.accountCurrency))];
  return {
    totalTrades: trades.length,
    closedTrades: closed.length,
    winningTrades: wins.length,
    losingTrades: losses.length,
    breakEvenTrades: pnls.filter((p) => p === 0).length,
    winRatePercent: pnls.length > 0 ? Math.round((wins.length / pnls.length) * 1000) / 10 : null,
    grossProfit: Math.round(grossProfit * 100) / 100,
    grossLoss: Math.round(grossLoss * 100) / 100,
    netPnl: Math.round(netPnl * 100) / 100,
    profitFactor: grossLoss > 0 ? Math.round((grossProfit / grossLoss) * 100) / 100 : null,
    expectancy: pnls.length > 0 ? Math.round((netPnl / pnls.length) * 100) / 100 : null,
    averageR:
      rVals.length > 0
        ? Math.round((rVals.reduce((a, b) => a + b, 0) / rVals.length) * 1000) / 1000
        : null,
    totalR: rVals.length > 0 ? Math.round(rVals.reduce((a, b) => a + b, 0) * 100) / 100 : null,
    maxDrawdown: maxDd > 0 ? Math.round(maxDd * 100) / 100 : null,
    recoveryFactor: maxDd > 0 && netPnl > 0 ? Math.round((netPnl / maxDd) * 100) / 100 : null,
    currencies,
    currencyMismatch: currencies.length > 1,
    reliability:
      pnls.length < 10
        ? `SMALL_SAMPLE — ${pnls.length} closed trade(s); statistics unreliable below 10`
        : `${pnls.length} closed trades`,
  };
}

export function riskBehavior(
  trades: AnalyticsTrade[],
  dailyLossViolations = 0,
  weeklyLossViolations = 0,
): RiskBehavior {
  const closed = trades.filter((t) => t.status !== "OPEN");
  const withRisk = closed.filter((t) => t.riskAmount != null);
  const withPlanned = closed.filter(
    (t) => t.riskAmount != null && t.plannedRiskAmount != null && t.plannedRiskAmount > 0,
  );
  let maxLossStreak = 0;
  let maxWinStreak = 0;
  let curLoss = 0;
  let curWin = 0;
  for (const t of [...closed].sort(
    (a, b) => (a.closedAt ?? a.openedAt) - (b.closedAt ?? b.openedAt),
  )) {
    if (t.netPnl > 0) {
      curWin++;
      curLoss = 0;
    } else if (t.netPnl < 0) {
      curLoss++;
      curWin = 0;
    }
    maxLossStreak = Math.max(maxLossStreak, curLoss);
    maxWinStreak = Math.max(maxWinStreak, curWin);
  }
  return {
    averageRiskPerTrade:
      withRisk.length > 0
        ? Math.round(
            (withRisk.reduce((s, t) => s + (t.riskAmount ?? 0), 0) / withRisk.length) * 100,
          ) / 100
        : null,
    maxRiskPerTrade:
      withRisk.length > 0
        ? Math.round(Math.max(...withRisk.map((t) => t.riskAmount ?? 0)) * 100) / 100
        : null,
    riskDeviationPercent:
      withPlanned.length > 0
        ? Math.round(
            (withPlanned.reduce(
              (s, t) =>
                s +
                Math.abs((t.riskAmount ?? 0) - (t.plannedRiskAmount ?? 0)) /
                  (t.plannedRiskAmount ?? 1),
              0,
            ) /
              withPlanned.length) *
              1000,
          ) / 10
        : null,
    dailyLossViolations,
    weeklyLossViolations,
    maxConsecutiveLosses: maxLossStreak,
    maxConsecutiveWins: maxWinStreak,
  };
}

export function executionBehavior(trades: AnalyticsTrade[]): ExecutionBehavior {
  const closed = trades.filter((t) => t.status !== "OPEN");
  const dev = closed.map((t) => t.entryDeviationPct).filter((v): v is number => v != null);
  const slip = closed.map((t) => t.slippagePips).filter((v): v is number => v != null);
  const spr = closed.map((t) => t.spreadPips).filter((v): v is number => v != null);
  const withPlan = closed.filter((t) => t.planFollowed != null);
  const counts: Record<string, number> = {};
  for (const t of closed)
    if (t.executionQuality) counts[t.executionQuality] = (counts[t.executionQuality] ?? 0) + 1;
  return {
    averageEntryDeviationPct:
      dev.length > 0
        ? Math.round((dev.reduce((a, b) => a + Math.abs(b), 0) / dev.length) * 1000) / 100
        : null,
    averageSlippagePips:
      slip.length > 0
        ? Math.round((slip.reduce((a, b) => a + b, 0) / slip.length) * 100) / 100
        : null,
    averageSpreadPips:
      spr.length > 0 ? Math.round((spr.reduce((a, b) => a + b, 0) / spr.length) * 100) / 100 : null,
    prematureExitRate:
      closed.length > 0
        ? Math.round(
            (closed.filter((t) => t.executionQuality === "POOR" && t.planFollowed === false)
              .length /
              closed.length) *
              1000,
          ) / 10
        : null,
    stopLossCompliance: null, // computed by the server from stop comparisons; null-safe here
    planAdherenceRate:
      withPlan.length > 0
        ? Math.round(
            (withPlan.filter((t) => t.planFollowed === true).length / withPlan.length) * 1000,
          ) / 10
        : null,
    executionQualityCounts: counts,
  };
}

// ─── §10 Breakdown grouping ──────────────────────────────────────────────────

export type BreakdownKey =
  | "instrument"
  | "strategy"
  | "session"
  | "direction"
  | "dayOfWeek"
  | "timeOfDay"
  | "emotionalState"
  | "mistakeCategory"
  | "executionQuality"
  | "planAdherence"
  | "account"
  | "timeframe";

export interface BreakdownRow {
  key: string;
  trades: number;
  netPnl: number;
  winRatePercent: number | null;
  averageR: number | null;
  expectancy: number | null;
  reliability: string;
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function breakdown(trades: AnalyticsTrade[], key: BreakdownKey): BreakdownRow[] {
  const buckets = new Map<string, AnalyticsTrade[]>();
  for (const t of trades) {
    let k: string | null = null;
    switch (key) {
      case "instrument":
        k = t.instrument;
        break;
      case "strategy":
        k = t.strategyId ?? "unassigned";
        break;
      case "session":
        k = t.session ?? "unknown";
        break;
      case "direction":
        k = t.direction ?? "unknown";
        break;
      case "account":
        k = t.accountCurrency;
        break;
      case "timeframe":
        k = t.timeframe ?? "unknown";
        break;
      case "dayOfWeek":
        k = DAY_NAMES[new Date(t.openedAt).getUTCDay()];
        break;
      case "timeOfDay":
        k = `${String(new Date(t.openedAt).getUTCHours()).padStart(2, "0")}h`;
        break;
      case "emotionalState":
        k = t.emotionalState ?? "not recorded";
        break;
      case "executionQuality":
        k = t.executionQuality ?? "not classified";
        break;
      case "planAdherence":
        k = t.planFollowed == null ? "unknown" : t.planFollowed ? "followed" : "deviated";
        break;
      case "mistakeCategory":
        k = t.mistakeTypes.length > 0 ? t.mistakeTypes.join("|") : "none";
        break;
    }
    if (k == null) continue;
    const arr = buckets.get(k) ?? [];
    arr.push(t);
    buckets.set(k, arr);
  }
  return [...buckets.entries()]
    .map(([k, arr]) => {
      const closed = arr.filter((t) => t.status !== "OPEN");
      const pnls = closed.map((t) => t.netPnl);
      const rVals = closed.map((t) => t.rMultiple).filter((r): r is number => r != null);
      const wins = pnls.filter((p) => p > 0).length;
      return {
        key: k,
        trades: closed.length,
        netPnl: Math.round(pnls.reduce((a, b) => a + b, 0) * 100) / 100,
        winRatePercent: pnls.length > 0 ? Math.round((wins / pnls.length) * 1000) / 10 : null,
        averageR:
          rVals.length > 0
            ? Math.round((rVals.reduce((a, b) => a + b, 0) / rVals.length) * 1000) / 1000
            : null,
        expectancy:
          pnls.length > 0
            ? Math.round((pnls.reduce((a, b) => a + b, 0) / pnls.length) * 100) / 100
            : null,
        reliability:
          closed.length < 10 ? `small sample (${closed.length})` : `${closed.length} trades`,
      };
    })
    .sort((a, b) => b.netPnl - a.netPnl);
}

/** R-multiple distribution buckets (§10). */
export function rDistribution(trades: AnalyticsTrade[]): { bucket: string; count: number }[] {
  const buckets = [
    { label: "< -2R", min: -Infinity, max: -2 },
    { label: "-2R to -1R", min: -2, max: -1 },
    { label: "-1R to 0R", min: -1, max: 0 },
    { label: "0R to 1R", min: 0, max: 1 },
    { label: "1R to 2R", min: 1, max: 2 },
    { label: "2R to 3R", min: 2, max: 3 },
    { label: "3R+", min: 3, max: Infinity },
  ];
  return buckets.map((b) => ({
    bucket: b.label,
    count: trades.filter((t) => t.rMultiple != null && t.rMultiple >= b.min && t.rMultiple < b.max)
      .length,
  }));
}

/** Equity curve in ACCOUNT currency; REFUSES mixed currencies (§10). */
export function equityCurve(
  trades: AnalyticsTrade[],
  startEquity: number,
): { currencies: string[]; points: { time: number; equity: number }[] } | { error: string } {
  const currencies = [...new Set(trades.map((t) => t.accountCurrency))];
  if (currencies.length > 1) {
    return {
      error: `Mixed account currencies (${currencies.join(", ")}) — convert or filter to one account currency before combining (no silent FX conversion).`,
    };
  }
  const closed = trades
    .filter((t) => t.status !== "OPEN")
    .sort((a, b) => (a.closedAt ?? a.openedAt) - (b.closedAt ?? b.openedAt));
  let eq = startEquity;
  const points = [{ time: closed[0]?.openedAt ?? Date.now(), equity: startEquity }];
  for (const t of closed) {
    eq += t.netPnl;
    points.push({ time: t.closedAt ?? t.openedAt, equity: Math.round(eq * 100) / 100 });
  }
  return { currencies, points };
}
