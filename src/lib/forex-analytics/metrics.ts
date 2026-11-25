/**
 * Phase 5 — Forex core performance metrics (spec §8).
 *
 * Pure + deterministic. Formulas are EXPLICITLY defined (docs/analytics/
 * PERFORMANCE_METRICS.md); zero denominators and insufficient data return
 * null + an explicit note — never a fabricated number.
 *
 * Definitions pinned here:
 *   - CLOSED trades only enter realized metrics; open positions are counted
 *     (`openPositions`) and EXCLUDED from every rate/expectancy formula.
 *   - Break-even: |netPnl| < breakEvenEpsilon (default 0.005 account units).
 *     BE trades count toward `closed` but NOT toward win/loss rates
 *     (`winRate = wins ÷ (wins + losses) × 100`; the variant including BE
 *     in the denominator is exposed as `winRateIncludingBE`).
 *   - Profit Factor = grossProfit ÷ grossLoss; grossLoss = 0 with ≥ 1 win →
 *     null + `profitFactorInfinite` flag (division by zero is NOT reported
 *     as 0).
 *   - Expectancy (money) = winRate×avgWin − lossRate×avgLoss over
 *     wins+losses. R-based expectancy = mean of RECORDED R-multiples
 *     (trades without an R-multiple are excluded and counted).
 *   - Max drawdown = worst peak-to-trough on the cumulative NET P&L curve
 *     (chronological by closedAt; realized only).
 */
export interface AnalyticsTradeInput {
  tradeId: string;
  /** Signed net P&L (account currency) — REQUIRED for closed trades. */
  netPnl: number;
  /** Recorded R-multiple (may be null — planned risk not set or lost). */
  rMultiple?: number | null;
  /** Risk % of the basis at entry (0-100). */
  riskPct?: number | null;
  openedAt: Date;
  closedAt: Date | null;
  /** Volume in lots. */
  lots?: number | null;
  /** Realized pips (may be null). */
  pips?: number | null;
}

export interface CoreMetrics {
  /** Closed trades used for realized metrics. */
  sampleSize: number;
  openPositions: number;
  wins: number;
  losses: number;
  breakEven: number;
  winRate: number | null;
  winRateIncludingBE: number | null;
  grossProfit: number;
  grossLoss: number;
  netProfit: number;
  avgWin: number | null;
  avgLoss: number | null;
  largestWin: number | null;
  largestLoss: number | null;
  /** Σ of positive net P&L ÷ Σ|negative net P&L|. null when no losses. */
  profitFactor: number | null;
  profitFactorInfinite: boolean;
  expectancyPerTrade: number | null;
  /** Mean of recorded R-multiples (null when none recorded). */
  averageR: number | null;
  /** Σ of recorded R-multiples. */
  totalR: number | null;
  /** Trades excluded from R stats (no recorded R-multiple). */
  rMissingCount: number;
  /** R-based expectancy = averageR. */
  expectancyInR: number | null;
  maxDrawdown: number | null;
  /** Max drawdown as % of the running peak (null when peak ≤ 0). */
  maxDrawdownPercent: number | null;
  recoveryFactor: number | null;
  avgRiskPct: number | null;
  avgHoldingMinutes: number | null;
  longestHoldingMinutes: number | null;
  shortestHoldingMinutes: number | null;
  longestWinStreak: number;
  longestLossStreak: number;
  /** Mean closed trades per ACTIVE trading day (days with ≥ 1 close). */
  tradesPerActiveDay: number | null;
  activeDays: number;
  totalLots: number | null;
  averagePips: number | null;
  totalPips: number | null;
  notes: string[];
}

const DEFAULT_BE_EPSILON = 0.005;

export function computeForexMetrics(
  trades: readonly AnalyticsTradeInput[],
  opts: { breakEvenEpsilon?: number } = {},
): CoreMetrics {
  const eps = opts.breakEvenEpsilon ?? DEFAULT_BE_EPSILON;
  const notes: string[] = [];

  const closed = trades.filter((t) => t.closedAt !== null && Number.isFinite(t.netPnl));
  const open = trades.length - closed.length;
  if (open > 0)
    notes.push(
      `${open} open position(s) excluded from all realized metrics (never treated as closed).`,
    );

  const wins = closed.filter((t) => t.netPnl > eps);
  const losses = closed.filter((t) => t.netPnl < -eps);
  const be = closed.length - wins.length - losses.length;

  const grossProfit = wins.reduce((a, t) => a + t.netPnl, 0);
  const grossLoss = Math.abs(losses.reduce((a, t) => a + t.netPnl, 0));
  const netProfit = grossProfit - grossLoss;

  const winRate =
    wins.length + losses.length > 0 ? (wins.length / (wins.length + losses.length)) * 100 : null;
  const winRateIncludingBE = closed.length > 0 ? (wins.length / closed.length) * 100 : null;
  if (be > 0)
    notes.push(
      `${be} break-even trade(s) (|P&L| < ${eps}) excluded from win/loss rates and expectancy.`,
    );

  const avgWin = wins.length > 0 ? grossProfit / wins.length : null;
  const avgLoss = losses.length > 0 ? grossLoss / losses.length : null;
  const largestWin = wins.length > 0 ? Math.max(...wins.map((t) => t.netPnl)) : null;
  const largestLoss = losses.length > 0 ? Math.min(...losses.map((t) => t.netPnl)) : null;

  let profitFactor: number | null = null;
  let profitFactorInfinite = false;
  if (grossLoss > 0 && grossProfit >= 0) profitFactor = grossProfit / grossLoss;
  else if (grossLoss === 0 && grossProfit > 0) {
    profitFactorInfinite = true;
    notes.push(
      "Profit factor undefined: no losing trades (gross loss is zero) — reported as infinite, never as 0.",
    );
  }

  const wr = winRate !== null ? winRate / 100 : null;
  const lr = wr !== null ? 1 - wr : null;
  const expectancyPerTrade =
    wr !== null && avgWin !== null && avgLoss !== null ? wr * avgWin - lr! * avgLoss : null;

  const withR = closed.filter((t) => t.rMultiple != null && Number.isFinite(t.rMultiple));
  const rMissingCount = closed.length - withR.length;
  const totalR = withR.length > 0 ? withR.reduce((a, t) => a + (t.rMultiple as number), 0) : null;
  const averageR = withR.length > 0 ? (totalR as number) / withR.length : null;
  if (rMissingCount > 0) {
    notes.push(
      `${rMissingCount} closed trade(s) have no recorded R-multiple (planned risk unknown) — excluded from R statistics.`,
    );
  }

  // ── Drawdown on the cumulative net P&L curve (chronological) ──────────────
  const ordered = [...closed].sort(
    (a, b) => (a.closedAt as Date).getTime() - (b.closedAt as Date).getTime(),
  );
  let running = 0;
  let peak = 0;
  let maxDD = 0;
  let maxDDPct: number | null = null;
  let peakAbs = 0;
  for (const t of ordered) {
    running += t.netPnl;
    if (running > peak) {
      peak = running;
      peakAbs = peak;
    }
    const dd = peak - running;
    if (dd > maxDD) {
      maxDD = dd;
      maxDDPct = peak > 0 ? (dd / peak) * 100 : null;
    }
  }
  const recoveryFactor = maxDD > 0 ? netProfit / maxDD : null;

  const withRisk = closed.filter((t) => t.riskPct != null && Number.isFinite(t.riskPct));
  const avgRiskPct =
    withRisk.length > 0
      ? withRisk.reduce((a, t) => a + (t.riskPct as number), 0) / withRisk.length
      : null;

  // ── Holding time + streaks + activity ─────────────────────────────────────
  const holding = closed
    .filter((t) => t.closedAt !== null && t.closedAt.getTime() >= t.openedAt.getTime())
    .map((t) => (t.closedAt as Date).getTime() - t.openedAt.getTime());
  const avgHolding =
    holding.length > 0 ? holding.reduce((a, b) => a + b, 0) / holding.length / 60_000 : null;
  const longestHolding = holding.length > 0 ? Math.max(...holding) / 60_000 : null;
  const shortestHolding = holding.length > 0 ? Math.min(...holding) / 60_000 : null;

  let longestWinStreak = 0;
  let longestLossStreak = 0;
  let curWin = 0;
  let curLoss = 0;
  for (const t of ordered) {
    if (t.netPnl > eps) {
      curWin++;
      curLoss = 0;
    } else if (t.netPnl < -eps) {
      curLoss++;
      curWin = 0;
    } else {
      curWin = 0;
      curLoss = 0;
    }
    longestWinStreak = Math.max(longestWinStreak, curWin);
    longestLossStreak = Math.max(longestLossStreak, curLoss);
  }

  const dayKeys = new Set(ordered.map((t) => (t.closedAt as Date).toISOString().slice(0, 10)));
  const activeDays = dayKeys.size;
  const tradesPerActiveDay = activeDays > 0 ? closed.length / activeDays : null;

  const withLots = closed.filter((t) => t.lots != null && Number.isFinite(t.lots));
  const totalLots =
    withLots.length > 0 ? withLots.reduce((a, t) => a + (t.lots as number), 0) : null;
  const withPips = closed.filter((t) => t.pips != null && Number.isFinite(t.pips));
  const totalPips =
    withPips.length > 0 ? withPips.reduce((a, t) => a + (t.pips as number), 0) : null;
  const averagePips = withPips.length > 0 ? (totalPips as number) / withPips.length : null;

  if (closed.length === 0)
    notes.push("No closed trades yet — every rate-based metric is null rather than zero.");

  return {
    sampleSize: closed.length,
    openPositions: open,
    wins: wins.length,
    losses: losses.length,
    breakEven: be,
    winRate,
    winRateIncludingBE,
    grossProfit,
    grossLoss,
    netProfit,
    avgWin,
    avgLoss,
    largestWin,
    largestLoss,
    profitFactor,
    profitFactorInfinite,
    expectancyPerTrade,
    averageR,
    totalR,
    rMissingCount,
    expectancyInR: averageR,
    maxDrawdown: ordered.length > 0 ? maxDD : null,
    maxDrawdownPercent: ordered.length > 0 ? maxDDPct : null,
    recoveryFactor,
    avgRiskPct,
    avgHoldingMinutes: avgHolding,
    longestHoldingMinutes: longestHolding,
    shortestHoldingMinutes: shortestHolding,
    longestWinStreak,
    longestLossStreak,
    tradesPerActiveDay,
    activeDays,
    totalLots,
    averagePips,
    totalPips,
    notes,
  };
}
