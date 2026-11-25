/**
 * Phase 5 — Equity curve & drawdown analytics (spec §10).
 *
 * All curves are per-ACCOUNT (single currency — mixing currencies happens
 * ONLY in the portfolio layer with explicit conversion, never here):
 *
 *   - Realized balance curve: chronological cumulative NET P&L of CLOSED
 *     trades (starting at `startBalance` when supplied).
 *   - Equity curve: the realized curve PLUS unrealized P&L of open
 *     positions AT EACH POINT WHEN A PRICE EXISTS. Phase 5 has no live
 *     prices → the equity curve equals the realized curve and carries an
 *     explicit `equityIsRealizedOnly` disclosure instead of a fabricated
 *     extension.
 *   - Daily P&L: closed-trade net P&L grouped by calendar day in the USER's
 *     timezone (device-clock independent; Intl-based).
 *   - Drawdown: peak-to-current on the realized curve, in currency and %.
 */
import { tzOffsetMs } from "@/lib/forex-risk/daily-loss";

export interface CurveTrade {
  tradeId: string;
  closedAt: Date;
  netPnl: number;
}

export interface EquityPoint {
  /** Cumulative realized balance after this trade. */
  balance: number;
  /** Cumulative net P&L (excluding startBalance). */
  cumulativePnl: number;
  /** ISO timestamp of the closing trade (chronological order preserved). */
  at: string;
  tradeId: string;
}

export interface DailyPnlPoint {
  /** YYYY-MM-DD in the USER timezone. */
  day: string;
  pnl: number;
  trades: number;
}

export interface EquityCurveResult {
  points: EquityPoint[];
  /** Peak of the realized balance curve. */
  peakBalance: number;
  /** Last point's balance (current realized balance). */
  currentBalance: number;
  /** Worst peak-to-trough drop on the curve (currency). */
  maxDrawdown: number;
  /** Worst drop as % of the running peak (null when peak ≤ 0). */
  maxDrawdownPercent: number | null;
  /** Current drawdown from the peak (currency). */
  currentDrawdown: number;
  dailyPnl: DailyPnlPoint[];
  equityIsRealizedOnly: boolean;
  notes: string[];
}

/** Realized balance curve + drawdown + daily P&L (user timezone aware). */
export function computeEquityCurve(
  trades: readonly CurveTrade[],
  opts: { startBalance?: number; userTimeZone?: string } = {},
): EquityCurveResult {
  const notes: string[] = [];
  const ordered = [...trades].sort((a, b) => a.closedAt.getTime() - b.closedAt.getTime());
  const start = opts.startBalance ?? 0;

  const points: EquityPoint[] = [];
  let balance = start;
  let peak = start;
  let maxDD = 0;
  let maxDDPct: number | null = null;
  for (const t of ordered) {
    balance += t.netPnl;
    if (balance > peak) peak = balance;
    const dd = peak - balance;
    if (dd > maxDD) {
      maxDD = dd;
      maxDDPct = peak > 0 ? (dd / peak) * 100 : null;
    }
    points.push({
      balance,
      cumulativePnl: balance - start,
      at: t.closedAt.toISOString(),
      tradeId: t.tradeId,
    });
  }

  const dayMap = new Map<string, { pnl: number; trades: number }>();
  const tz = opts.userTimeZone ?? "UTC";
  for (const t of ordered) {
    const day = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(t.closedAt);
    const d = dayMap.get(day) ?? { pnl: 0, trades: 0 };
    d.pnl += t.netPnl;
    d.trades += 1;
    dayMap.set(day, d);
  }
  const dailyPnl: DailyPnlPoint[] = [...dayMap.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([day, v]) => ({ day, pnl: v.pnl, trades: v.trades }));

  if (ordered.length === 0)
    notes.push("No closed trades — curves are empty until positions close.");
  notes.push(
    "Equity curve is REALIZED-ONLY: no live prices exist in Phase 5, so unrealized P&L of open positions is NOT drawn (disclosed, not fabricated).",
  );

  return {
    points,
    peakBalance: peak,
    currentBalance: balance,
    maxDrawdown: ordered.length > 0 ? maxDD : 0,
    maxDrawdownPercent: ordered.length > 0 ? maxDDPct : null,
    currentDrawdown: peak - balance,
    dailyPnl,
    equityIsRealizedOnly: true,
    notes,
  };
}

export { tzOffsetMs };
