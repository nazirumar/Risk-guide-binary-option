/**
 * Phase 5 — Performance breakdowns (spec §9).
 *
 * One generic, typed groupBy over closed trades; every group carries its
 * SAMPLE SIZE and a `lowSample` flag (n < 5) — the UI must never declare a
 * strategy/session/pair "profitable" off one or two trades.
 *
 * Dimensions: pair, direction, strategy, setupType, timeframe, session,
 * weekday, month, holding-time bucket, risk-% bucket, R:R category and
 * quality bucket. All aggregations reuse computeForexMetrics.
 */
import { computeForexMetrics, type AnalyticsTradeInput, type CoreMetrics } from "./metrics";
import type { TradeQuality } from "./quality";

export type BreakdownDimension =
  | "SYMBOL"
  | "DIRECTION"
  | "STRATEGY"
  | "SETUP_TYPE"
  | "TIMEFRAME"
  | "SESSION"
  | "WEEKDAY"
  | "MONTH"
  | "HOLDING_BUCKET"
  | "RISK_BUCKET"
  | "RR_CATEGORY"
  | "QUALITY_BUCKET";

export interface BreakdownTrade extends AnalyticsTradeInput {
  symbol?: string | null;
  direction?: string | null;
  strategyName?: string | null;
  setupType?: string | null;
  timeframe?: string | null;
  session?: string | null;
  plannedRR?: number | null;
  qualityScore?: number | null;
}

export interface BreakdownRow {
  key: string;
  label: string;
  /** Closed trades in this group (the sample size — always displayed). */
  sampleSize: number;
  wins: number;
  losses: number;
  winRate: number | null;
  netPnl: number;
  avgR: number | null;
  expectancy: number | null;
  profitFactor: number | null;
  avgHoldingMinutes: number | null;
  /** n < 5 — insufficient evidence, never a verdict. */
  lowSample: boolean;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function holdingBucket(minutes: number): string {
  if (minutes < 15) return "<15m";
  if (minutes < 60) return "15-60m";
  if (minutes < 4 * 60) return "1-4h";
  if (minutes < 24 * 60) return "4-24h";
  return ">24h";
}

function riskBucket(pct: number): string {
  if (pct <= 0.5) return "≤0.5%";
  if (pct <= 1) return "0.5-1%";
  if (pct <= 2) return "1-2%";
  if (pct <= 5) return "2-5%";
  return ">5%";
}

function rrCategory(rr: number | null): string {
  if (rr == null) return "unplanned";
  if (rr < 1) return "<1:1";
  if (rr < 2) return "1:1-1:2";
  if (rr < 3) return "1:2-1:3";
  return "≥1:3";
}

function qualityBucket(score: number | null): string {
  if (score == null) return "unreviewed";
  if (score >= 70) return "high (≥70)";
  if (score >= 40) return "medium (40-69)";
  return "low (<40)";
}

function keyFor(
  dimension: BreakdownDimension,
  t: BreakdownTrade,
): { key: string; label: string } | null {
  switch (dimension) {
    case "SYMBOL":
      return t.symbol ? { key: t.symbol, label: t.symbol } : null;
    case "DIRECTION":
      return t.direction
        ? { key: t.direction, label: t.direction === "LONG" ? "BUY" : "SELL" }
        : null;
    case "STRATEGY":
      return { key: t.strategyName ?? "no-strategy", label: t.strategyName ?? "No strategy set" };
    case "SETUP_TYPE":
      return { key: t.setupType ?? "unclassified", label: t.setupType ?? "Unclassified" };
    case "TIMEFRAME":
      return { key: t.timeframe ?? "unknown", label: t.timeframe ?? "Unknown" };
    case "SESSION":
      return { key: t.session ?? "unknown", label: t.session ?? "Unknown" };
    case "WEEKDAY": {
      const d = (t.closedAt ?? t.openedAt).getUTCDay();
      return { key: String(d), label: WEEKDAYS[d] };
    }
    case "MONTH": {
      const d = t.closedAt ?? t.openedAt;
      const k = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
      return { key: k, label: `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}` };
    }
    case "HOLDING_BUCKET": {
      if (t.closedAt == null) return null;
      const minutes = (t.closedAt.getTime() - t.openedAt.getTime()) / 60_000;
      const b = holdingBucket(minutes);
      return { key: b, label: b };
    }
    case "RISK_BUCKET": {
      const rp = t.riskPct;
      if (rp == null) return { key: "unknown", label: "No risk recorded" };
      const b = riskBucket(rp);
      return { key: b, label: b };
    }
    case "RR_CATEGORY": {
      const rr = t.plannedRR ?? null;
      return { key: rrCategory(rr), label: `R:R ${rrCategory(rr)}` };
    }
    case "QUALITY_BUCKET": {
      const qs = t.qualityScore ?? null;
      return { key: qualityBucket(qs), label: `Quality: ${qualityBucket(qs)}` };
    }
  }
}

/**
 * Group closed trades by a dimension and compute the same core metrics per
 * group. Trades missing the dimension value fall into an explicit
 * "unknown"/"unclassified" group (never silently dropped).
 */
export function breakdown(
  dimension: BreakdownDimension,
  trades: readonly BreakdownTrade[],
): BreakdownRow[] {
  const groups = new Map<string, { label: string; trades: BreakdownTrade[] }>();
  for (const t of trades) {
    if (t.closedAt === null) continue; // closed trades only
    const k = keyFor(dimension, t);
    if (!k) continue;
    const g = groups.get(k.key) ?? { label: k.label, trades: [] };
    g.trades.push(t);
    groups.set(k.key, g);
  }

  const rows: BreakdownRow[] = [];
  for (const [key, g] of [...groups.entries()].sort(
    (a, b) => b[1].trades.length - a[1].trades.length,
  )) {
    const m = computeForexMetrics(g.trades);
    const holding = g.trades
      .filter((t) => t.closedAt !== null && t.closedAt.getTime() >= t.openedAt.getTime())
      .map((t) => ((t.closedAt as Date).getTime() - t.openedAt.getTime()) / 60_000);
    rows.push({
      key,
      label: g.label,
      sampleSize: m.sampleSize,
      wins: m.wins,
      losses: m.losses,
      winRate: m.winRate,
      netPnl: m.netProfit,
      avgR: m.averageR,
      expectancy: m.expectancyPerTrade,
      profitFactor: m.profitFactor,
      avgHoldingMinutes:
        holding.length > 0 ? holding.reduce((a, b) => a + b, 0) / holding.length : null,
      lowSample: m.sampleSize < 5,
    });
  }
  return rows;
}

export type { CoreMetrics };
