/**
 * Phase 11 — Performance analytics engine (spec §12).
 *
 * Pure + deterministic. Every metric documents its definition; UNDEFINED
 * metrics return null (never 0) and the UI renders "n/a" — zero denominators,
 * insufficient samples and missing data are explicit (§12 statistical caution).
 * Observed performance is reported with sample-size caveats; no statistical
 * confidence is implied.
 */
import type { SimTradeRecord, SimulationOutput, EquityPoint } from "./types";

export interface CoreMetrics {
  totalTrades: number;
  closedTrades: number;
  winningTrades: number;
  losingTrades: number;
  breakEvenTrades: number;
  winRatePercent: number | null;
  netProfit: number;
  grossProfit: number;
  grossLoss: number;
  profitFactor: number | null; // gross profit ÷ |gross loss|; null when no losses
  averageWin: number | null;
  averageLoss: number | null;
  largestWin: number | null;
  largestLoss: number | null;
  expectancy: number | null; // per closed trade, in currency
  averageR: number | null;
  totalR: number | null;
  maxDrawdownPercent: number;
  averageDrawdownPercent: number | null;
  recoveryFactor: number | null; // net profit ÷ max drawdown (currency)
  sharpeRatio: number | null; // annualized from DAILY equity returns
  sortinoRatio: number | null;
  returnOnInitialCapitalPercent: number | null;
  averageHoldingMs: number | null;
  openPositionsAtEnd: number;
}

export interface BehaviorMetrics {
  maxConsecutiveWins: number;
  maxConsecutiveLosses: number;
  averageWinningStreak: number | null;
  averageLosingStreak: number | null;
  tradesPerDay: number | null;
  tradesPerWeek: number | null;
  tradesPerMonth: number | null;
}

export interface BreakdownBucket {
  key: string;
  trades: number;
  netProfit: number;
  winRatePercent: number | null;
  totalR: number | null;
}

export interface AnalyticsResult {
  core: CoreMetrics;
  behavior: BehaviorMetrics;
  monthlyReturns: { month: string; returnPercent: number }[];
  rDistribution: { bucket: string; count: number }[];
  pnlDistribution: { bucket: string; count: number }[];
  breakdowns: {
    direction: BreakdownBucket[];
    dayOfWeek: BreakdownBucket[];
    month: BreakdownBucket[];
    session: BreakdownBucket[];
    setup: BreakdownBucket[];
    duration: BreakdownBucket[];
  };
  costSummary: {
    commission: number;
    swap: number;
    spread: number;
    slippage: number;
    total: number;
  };
  diagnostics: {
    skippedTrades: number;
    skipsByReason: { reason: string; count: number }[];
    ambiguousSlTpCount: number;
    haltedReason: string | null;
  };
  sampleSizeWarning: string | null;
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function pct(part: number, whole: number): number | null {
  if (whole === 0) return null;
  return Math.round((part / whole) * 1000) / 10;
}

function bucketize(
  trades: SimTradeRecord[],
  keyOf: (t: SimTradeRecord) => string | null,
): BreakdownBucket[] {
  const map = new Map<
    string,
    { trades: number; net: number; wins: number; rSum: number; rCount: number }
  >();
  for (const t of trades) {
    const key = keyOf(t);
    if (key == null) continue;
    const b = map.get(key) ?? { trades: 0, net: 0, wins: 0, rSum: 0, rCount: 0 };
    b.trades++;
    b.net += t.profit;
    if (t.profit > 0) b.wins++;
    if (t.rMultiple != null) {
      b.rSum += t.rMultiple;
      b.rCount++;
    }
    map.set(key, b);
  }
  return [...map.entries()]
    .map(([key, b]) => ({
      key,
      trades: b.trades,
      netProfit: Math.round(b.net * 100) / 100,
      winRatePercent: pct(b.wins, b.trades),
      totalR: b.rCount > 0 ? Math.round((b.rSum / b.rCount) * 100) / 100 : null,
    }))
    .sort((a, b) => b.trades - a.trades);
}

function sessionOf(t: SimTradeRecord): string {
  const h = new Date(t.entryTime).getUTCHours();
  // Rough UTC sessions for FX (documented approximation).
  if (h >= 0 && h < 7) return "Asia (00-07)";
  if (h >= 7 && h < 12) return "London (07-12)";
  if (h >= 12 && h < 17) return "London/NY overlap (12-17)";
  if (h >= 17 && h < 21) return "NY (17-21)";
  return "Late (21-24)";
}

function durationBucket(ms: number | null): string | null {
  if (ms == null) return null;
  const hours = ms / 3_600_000;
  if (hours < 1) return "< 1h";
  if (hours < 4) return "1-4h";
  if (hours < 24) return "4-24h";
  if (hours < 72) return "1-3d";
  return "> 3d";
}

/** Equity-curve drawdown series from the running peak. */
export function drawdownSeries(curve: EquityPoint[]): { time: number; ddPercent: number }[] {
  let peak = curve.length ? curve[0].equity : 0;
  return curve.map((p) => {
    peak = Math.max(peak, p.equity);
    return {
      time: p.time,
      ddPercent: peak > 0 ? Math.round(((peak - p.equity) / peak) * 10000) / 100 : 0,
    };
  });
}

export function computeAnalytics(run: SimulationOutput, initialBalance: number): AnalyticsResult {
  const closed = run.trades.filter((t) => t.status === "CLOSED" && t.exitTime != null);
  const wins = closed.filter((t) => t.profit > 0);
  const losses = closed.filter((t) => t.profit < 0);
  const breakEven = closed.filter((t) => t.profit === 0);
  const netProfit = run.trades.reduce((s, t) => s + t.profit, 0);
  const grossProfit = wins.reduce((s, t) => s + t.profit, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.profit, 0));
  const rs = closed.map((t) => t.rMultiple).filter((r): r is number => r != null);

  // Streaks (closed trades in chronological order).
  let maxWinsStreak = 0;
  let maxLossStreak = 0;
  const winStreaks: number[] = [];
  const lossStreaks: number[] = [];
  let curWin = 0;
  let curLoss = 0;
  for (const t of closed) {
    if (t.profit > 0) {
      curWin++;
      if (curLoss > 0) {
        lossStreaks.push(curLoss);
        curLoss = 0;
      }
      maxWinsStreak = Math.max(maxWinsStreak, curWin);
    } else if (t.profit < 0) {
      curLoss++;
      if (curWin > 0) {
        winStreaks.push(curWin);
        curWin = 0;
      }
      maxLossStreak = Math.max(maxLossStreak, curLoss);
    }
  }
  if (curWin > 0) winStreaks.push(curWin);
  if (curLoss > 0) lossStreaks.push(curLoss);
  const avg = (arr: number[]) =>
    arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 100) / 100 : null;

  // Trades per period (activity days spanned by the equity curve).
  let tradesPerDay: number | null = null;
  let tradesPerWeek: number | null = null;
  let tradesPerMonth: number | null = null;
  if (run.equityCurve.length >= 2) {
    const spanMs = run.equityCurve[run.equityCurve.length - 1].time - run.equityCurve[0].time;
    if (spanMs > 0) {
      const days = spanMs / 86_400_000;
      tradesPerDay = Math.round((closed.length / days) * 100) / 100;
      tradesPerWeek = days >= 7 ? Math.round((closed.length / (days / 7)) * 100) / 100 : null;
      tradesPerMonth = days >= 28 ? Math.round((closed.length / (days / 30)) * 100) / 100 : null;
    }
  }

  // Sharpe/Sortino from DAILY equity returns (annualized ×√252). Undefined
  // (null) with < 10 daily observations or zero variance — never fake 0.
  let sharpe: number | null = null;
  let sortino: number | null = null;
  const daily = new Map<string, { first: number; last: number }>();
  for (const p of run.equityCurve) {
    const day = new Date(p.time).toISOString().slice(0, 10);
    const d = daily.get(day);
    if (!d) daily.set(day, { first: p.equity, last: p.equity });
    else d.last = p.equity;
  }
  const days = [...daily.entries()];
  if (days.length >= 10) {
    const returns: number[] = [];
    let prevEod = days[0][1].first;
    for (const [, d] of days) {
      if (prevEod > 0) returns.push((d.last - prevEod) / prevEod);
      prevEod = d.last;
    }
    if (returns.length >= 10) {
      const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
      const variance = returns.reduce((s, r) => s + (r - mean) ** 2, 0) / returns.length;
      const sd = Math.sqrt(variance);
      const downside = returns.filter((r) => r < 0);
      const dsd = downside.length
        ? Math.sqrt(downside.reduce((s, r) => s + r ** 2, 0) / returns.length)
        : null;
      if (sd > 0) sharpe = Math.round((mean / sd) * Math.sqrt(252) * 100) / 100;
      if (dsd != null && dsd > 0) sortino = Math.round((mean / dsd) * Math.sqrt(252) * 100) / 100;
    }
  }

  // Monthly returns from the equity curve (month-end vs month-start equity).
  const monthlyMap = new Map<string, { first: number; last: number }>();
  for (const p of run.equityCurve) {
    const month = new Date(p.time).toISOString().slice(0, 7);
    const m = monthlyMap.get(month);
    if (!m) monthlyMap.set(month, { first: p.equity, last: p.equity });
    else m.last = p.equity;
  }
  const monthlyReturns = [...monthlyMap.entries()].map(([month, m]) => ({
    month,
    returnPercent: m.first > 0 ? Math.round(((m.last - m.first) / m.first) * 1000) / 10 : 0,
  }));

  // Distributions.
  const rBuckets = ["≤ -2R", "-2R..-1R", "-1R..0", "0..1R", "1R..2R", "2R..3R", "> 3R"];
  const rCounts = new Array(rBuckets.length).fill(0);
  for (const r of rs) {
    const idx = r <= -2 ? 0 : r <= -1 ? 1 : r <= 0 ? 2 : r <= 1 ? 3 : r <= 2 ? 4 : r <= 3 ? 5 : 6;
    rCounts[idx]++;
  }
  const pnlBuckets = [
    "≤ -100",
    "-100..-50",
    "-50..0",
    "0",
    "0..50",
    "50..100",
    "100..250",
    "250..500",
    "> 500",
  ];
  const pnlCounts = new Array(pnlBuckets.length).fill(0);
  for (const t of closed) {
    const p = t.profit;
    const idx =
      p < -100
        ? 0
        : p < -50
          ? 1
          : p < 0
            ? 2
            : p === 0
              ? 3
              : p <= 50
                ? 4
                : p <= 100
                  ? 5
                  : p <= 250
                    ? 6
                    : p <= 500
                      ? 7
                      : 8;
    pnlCounts[idx]++;
  }

  const costSummary = {
    commission: Math.round(run.trades.reduce((s, t) => s + t.commission, 0) * 100) / 100,
    swap: Math.round(run.trades.reduce((s, t) => s + t.swap, 0) * 100) / 100,
    spread: Math.round(run.trades.reduce((s, t) => s + t.spreadCost, 0) * 100) / 100,
    slippage: Math.round(run.trades.reduce((s, t) => s + t.slippageCost, 0) * 100) / 100,
    total: 0,
  };
  costSummary.total =
    Math.round(
      (costSummary.commission + costSummary.swap + costSummary.spread + costSummary.slippage) * 100,
    ) / 100;

  const skipsByReason = new Map<string, number>();
  for (const s of run.skipped) skipsByReason.set(s.reason, (skipsByReason.get(s.reason) ?? 0) + 1);

  const holdingMs = closed.map((t) => t.durationMs ?? 0).filter((ms) => ms > 0);
  const ddValues = drawdownSeries(run.equityCurve).map((d) => d.ddPercent);
  const averageDrawdown = ddValues.length
    ? Math.round((ddValues.reduce((a, b) => a + b, 0) / ddValues.length) * 100) / 100
    : null;
  const maxDdCurrency = initialBalance > 0 ? (run.maxDrawdownPercent / 100) * initialBalance : null;

  const sampleSizeWarning =
    closed.length < 30
      ? `Only ${closed.length} closed trade(s) — the sample is too small for statistical confidence. Observed results are NOT evidence of an edge.`
      : closed.length < 100
        ? `${closed.length} closed trades — limited sample; treat metrics as indicative only.`
        : null;

  return {
    core: {
      totalTrades: run.trades.length,
      closedTrades: closed.length,
      winningTrades: wins.length,
      losingTrades: losses.length,
      breakEvenTrades: breakEven.length,
      winRatePercent: pct(wins.length, closed.length),
      netProfit: Math.round(netProfit * 100) / 100,
      grossProfit: Math.round(grossProfit * 100) / 100,
      grossLoss: Math.round(grossLoss * 100) / 100,
      profitFactor: grossLoss > 0 ? Math.round((grossProfit / grossLoss) * 100) / 100 : null,
      averageWin: wins.length ? Math.round((grossProfit / wins.length) * 100) / 100 : null,
      averageLoss: losses.length ? Math.round((grossLoss / losses.length) * 100) / 100 : null,
      largestWin: wins.length
        ? Math.round(Math.max(...wins.map((t) => t.profit)) * 100) / 100
        : null,
      largestLoss: losses.length
        ? Math.round(Math.min(...losses.map((t) => t.profit)) * 100) / 100
        : null,
      expectancy: closed.length ? Math.round((netProfit / closed.length) * 100) / 100 : null,
      averageR: rs.length
        ? Math.round((rs.reduce((a, b) => a + b, 0) / rs.length) * 100) / 100
        : null,
      totalR: rs.length ? Math.round(rs.reduce((a, b) => a + b, 0) * 100) / 100 : null,
      maxDrawdownPercent: run.maxDrawdownPercent,
      averageDrawdownPercent: averageDrawdown,
      recoveryFactor:
        maxDdCurrency != null && maxDdCurrency > 0
          ? Math.round((netProfit / maxDdCurrency) * 100) / 100
          : null,
      sharpeRatio: sharpe,
      sortinoRatio: sortino,
      returnOnInitialCapitalPercent:
        initialBalance > 0 ? Math.round((netProfit / initialBalance) * 1000) / 10 : null,
      averageHoldingMs: holdingMs.length
        ? Math.round(holdingMs.reduce((a, b) => a + b, 0) / holdingMs.length)
        : null,
      openPositionsAtEnd: run.trades.filter((t) => t.status === "OPEN").length,
    },
    behavior: {
      maxConsecutiveWins: maxWinsStreak,
      maxConsecutiveLosses: maxLossStreak,
      averageWinningStreak: avg(winStreaks),
      averageLosingStreak: avg(lossStreaks),
      tradesPerDay,
      tradesPerWeek,
      tradesPerMonth,
    },
    monthlyReturns,
    rDistribution: rBuckets.map((bucket, i) => ({ bucket, count: rCounts[i] })),
    pnlDistribution: pnlBuckets.map((bucket, i) => ({ bucket, count: pnlCounts[i] })),
    breakdowns: {
      direction: bucketize(closed, (t) => t.direction),
      dayOfWeek: bucketize(closed, (t) => DAY_NAMES[new Date(t.entryTime).getUTCDay()]),
      month: bucketize(closed, (t) => new Date(t.entryTime).toISOString().slice(0, 7)),
      session: bucketize(closed, (t) => sessionOf(t)),
      setup: bucketize(closed, (t) => t.setupTag ?? null),
      duration: bucketize(closed, (t) => durationBucket(t.durationMs)),
    },
    costSummary,
    diagnostics: {
      skippedTrades: run.skipped.length,
      skipsByReason: [...skipsByReason.entries()]
        .map(([reason, count]) => ({ reason, count }))
        .sort((a, b) => b.count - a.count),
      ambiguousSlTpCount: run.ambiguousSlTpCount,
      haltedReason: run.haltedReason,
    },
    sampleSizeWarning,
  };
}

/** CSV export with injection protection (§19: cells starting =+-@ are escaped). */
export function tradesToCsv(trades: SimTradeRecord[]): string {
  const esc = (v: unknown): string => {
    const s = String(v ?? "");
    return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s.replace(/"/g, '""');
  };
  const header =
    "seq,ticket,direction,volumeLots,entryTime,entryPrice,exitTime,exitPrice,stopLoss,takeProfit,profit,grossProfit,commission,swap,spreadCost,slippageCost,rMultiple,status,entryReason,exitReason,setupTag";
  const rows = trades.map((t) =>
    [
      t.seq,
      t.ticket,
      t.direction,
      t.volumeLots,
      new Date(t.entryTime).toISOString(),
      t.entryPrice,
      t.exitTime ? new Date(t.exitTime).toISOString() : "",
      t.exitPrice ?? "",
      t.stopLoss ?? "",
      t.takeProfit ?? "",
      t.profit,
      t.grossProfit,
      t.commission,
      t.swap,
      t.spreadCost,
      t.slippageCost,
      t.rMultiple ?? "",
      t.status,
      esc(t.entryReason),
      esc(t.exitReason ?? ""),
      esc(t.setupTag ?? ""),
    ].join(","),
  );
  return [header, ...rows].join("\n");
}
