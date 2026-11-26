/**
 * Phase 14 — Robustness analysis engine (spec §7/§9/§10/§11/§13/§15).
 * Pure + deterministic. Every classification/explanation is transparent and
 * explicitly NOT a probability of future profitability (§7/§9).
 */
import { z } from "zod";
import { mulberry32 } from "./rng";

// ─── §7 Overfitting detection ────────────────────────────────────────────────

export type RobustnessClass =
  "ROBUST" | "MODERATELY_ROBUST" | "FRAGILE" | "LIKELY_OVERFITTED" | "INSUFFICIENT_DATA";

export interface OverfitEvidence {
  code: string;
  severity: "SUPPORTS" | "NEUTRAL" | "CONCERN";
  weight: number; // points deducted from 100 when CONCERN
  message: string;
}

export interface OverfitInput {
  totalTrades: number;
  minTrades: number;
  /** In-sample (training) net return % (aggregate of training windows). */
  trainReturnPercent: number | null;
  /** Out-of-sample net return % (aggregate of untouched OOS windows). */
  oosReturnPercent: number | null;
  /** Std-dev of OOS win rates across windows (null when < 2 windows). */
  oosWinRateStability: number | null;
  /** Std-dev of OOS profit factors across windows. */
  oosProfitFactorStability: number | null;
  /** Share of profitable OOS windows 0..1 (null when no windows). */
  oosConsistency: number | null;
  /** Number of optimized parameters (0 = none). */
  optimizedParamCount: number;
  /** Mean neighbor-objective drop ratio from sensitivity (0..1; null when not run). */
  neighborDegradation: number | null;
  /** Max drawdown std across OOS windows (%). */
  oosMaxDdStability: number | null;
  /** Share of net profit produced by the top 3 trades (0..1). */
  topTradesProfitShare: number | null;
}

export interface OverfitResult {
  classification: RobustnessClass;
  score: number; // 0..100 transparent robustness score
  evidence: OverfitEvidence[];
  disclaimer: string;
}

/**
 * Transparent rule-based classification. HARD rules first (INSUFFICIENT_DATA,
 * gross train/OOS gap), then a weighted evidence score — high profit factor
 * alone can NEVER produce ROBUST (§7: evidence-driven, not PF-driven).
 */
export function classifyOverfit(input: OverfitInput): OverfitResult {
  const ev: OverfitEvidence[] = [];
  const add = (
    code: string,
    severity: OverfitEvidence["severity"],
    weight: number,
    message: string,
  ): void => {
    ev.push({ code, severity, weight, message });
  };
  const disclaimer =
    "The robustness score is a transparent rule-based research heuristic over historical windows. It is NOT a probability of future profitability.";

  // Hard gate 1 — sample size.
  if (input.totalTrades < input.minTrades) {
    add(
      "SMALL_SAMPLE",
      "CONCERN",
      100,
      `Only ${input.totalTrades} closed trades (minimum ${input.minTrades}) — statistics are unreliable.`,
    );
    return { classification: "INSUFFICIENT_DATA", score: 0, evidence: ev, disclaimer };
  }
  // Hard gate 2 — no OOS evidence at all.
  if (input.oosReturnPercent == null || input.oosConsistency == null) {
    add("NO_OOS", "CONCERN", 100, "No out-of-sample results — run walk-forward validation first.");
    return { classification: "INSUFFICIENT_DATA", score: 0, evidence: ev, disclaimer };
  }

  let score = 100;
  // Train/OOS gap (the classic overfitting signature).
  if (input.trainReturnPercent != null) {
    const gap =
      input.trainReturnPercent !== 0
        ? (input.trainReturnPercent - input.oosReturnPercent) / Math.abs(input.trainReturnPercent)
        : 0;
    if (gap >= 0.8) {
      add(
        "TRAIN_OOS_GAP",
        "CONCERN",
        45,
        `Out-of-sample return retains only ${(100 * (1 - Math.max(0, gap))).toFixed(0)}% of the in-sample return — strong curve-fitting signature.`,
      );
    } else if (gap >= 0.5) {
      add(
        "TRAIN_OOS_GAP",
        "CONCERN",
        25,
        `Out-of-sample retains ${(100 * (1 - Math.max(0, gap))).toFixed(0)}% of in-sample performance — moderate degradation.`,
      );
    } else {
      add(
        "TRAIN_OOS_GAP",
        "SUPPORTS",
        0,
        `Out-of-sample retains ${(100 * (1 - Math.max(0, Math.min(0, gap)))).toFixed(0)}%+ of in-sample performance.`,
      );
    }
  }
  // OOS consistency.
  if (input.oosConsistency < 0.5)
    add(
      "OOS_CONSISTENCY",
      "CONCERN",
      25,
      `Only ${(input.oosConsistency * 100).toFixed(0)}% of OOS windows were profitable.`,
    );
  else if (input.oosConsistency >= 0.7)
    add(
      "OOS_CONSISTENCY",
      "SUPPORTS",
      0,
      `${(input.oosConsistency * 100).toFixed(0)}% of OOS windows profitable.`,
    );
  // Instability of OOS statistics across windows.
  if (input.oosWinRateStability != null && input.oosWinRateStability > 15)
    add(
      "WIN_RATE_INSTABILITY",
      "CONCERN",
      15,
      `OOS win rate swings ±${input.oosWinRateStability}pp across windows.`,
    );
  if (input.oosProfitFactorStability != null && input.oosProfitFactorStability > 0.6)
    add(
      "PF_INSTABILITY",
      "CONCERN",
      15,
      `OOS profit factor varies by ±${input.oosProfitFactorStability} across windows.`,
    );
  // Parameter count + sensitivity.
  if (input.optimizedParamCount >= 4)
    add(
      "PARAM_COUNT",
      "CONCERN",
      12,
      `${input.optimizedParamCount} optimized parameters — high degrees of freedom.`,
    );
  else if (input.optimizedParamCount > 0)
    add("PARAM_COUNT", "NEUTRAL", 0, `${input.optimizedParamCount} optimized parameter(s).`);
  if (input.neighborDegradation != null) {
    if (input.neighborDegradation > 0.5)
      add(
        "PARAM_SENSITIVITY",
        "CONCERN",
        20,
        `Neighboring parameter values lose ${Math.round(input.neighborDegradation * 100)}% of the objective on average — knife-edge optimum.`,
      );
    else if (input.neighborDegradation <= 0.25)
      add(
        "PARAM_SENSITIVITY",
        "SUPPORTS",
        0,
        `Neighboring parameters retain ${Math.round((1 - input.neighborDegradation) * 100)}% of the objective — stable plateau.`,
      );
  }
  // Drawdown variation + performance concentration.
  if (input.oosMaxDdStability != null && input.oosMaxDdStability > 10)
    add(
      "DD_VARIATION",
      "CONCERN",
      10,
      `OOS max drawdown varies by ±${input.oosMaxDdStability}pp across windows.`,
    );
  if (
    input.topTradesProfitShare != null &&
    input.topTradesProfitShare > 0.8 &&
    input.trainReturnPercent != null &&
    input.trainReturnPercent > 0
  ) {
    add(
      "PROFIT_CONCENTRATION",
      "CONCERN",
      20,
      `Top 3 trades produce ${Math.round(input.topTradesProfitShare * 100)}% of net profit — performance concentrated in a few trades.`,
    );
  }

  const totalDeduction = ev
    .filter((e) => e.severity === "CONCERN")
    .reduce((s, e) => s + e.weight, 0);
  score = Math.max(0, 100 - totalDeduction);
  const hardGap = ev.find((e) => e.code === "TRAIN_OOS_GAP" && e.weight >= 45);
  let classification: RobustnessClass;
  if (score >= 85 && input.oosConsistency >= 0.6 && !hardGap) classification = "ROBUST";
  else if (score >= 70) classification = "MODERATELY_ROBUST";
  else if (score >= 45) classification = "FRAGILE";
  else classification = "LIKELY_OVERFITTED";
  return { classification, score, evidence: ev, disclaimer };
}

// ─── §9 Monte Carlo simulation (seeded, reproducible) ────────────────────────

export const MC_METHODS = ["RANDOM_SHUFFLE", "BOOTSTRAP", "BLOCK_BOOTSTRAP"] as const;
export type McMethod = (typeof MC_METHODS)[number];

export interface McConfig {
  method: McMethod;
  simulations: number; // capped
  seed: number;
  startEquity: number;
  /** Risk fraction per trade (fixed-fraction compounding of the R model). */
  riskFraction: number;
  /** Drawdown limit % for breach probability. */
  drawdownLimitPercent: number;
  blockSize: number; // for BLOCK_BOOTSTRAP
}

export const mcConfigSchema = z.object({
  method: z.enum(MC_METHODS),
  simulations: z.number().int().min(100).max(10_000).default(1000),
  seed: z
    .number()
    .int()
    .min(0)
    .max(2 ** 31 - 1),
  startEquity: z.number().min(100).max(100_000_000),
  riskFraction: z.number().min(0.001).max(0.2).default(0.01),
  drawdownLimitPercent: z.number().min(1).max(90).default(20),
  blockSize: z.number().int().min(2).max(50).default(10),
});

export interface McTradeInput {
  /** Realized R multiple of each historical trade. */
  rMultiple: number;
}

export interface McResult {
  config: McConfig;
  sampleSize: number;
  finalEquity: { p5: number; p25: number; p50: number; p75: number; p95: number };
  maxDrawdownPercent: { p5: number; p25: number; p50: number; p75: number; p95: number };
  longestLosingStreak: { p50: number; p95: number };
  longestRecoveryTrades: { p50: number; p95: number };
  breachProbabilityPercent: number;
  /** Profitable paths share. */
  profitablePathsPercent: number;
  disclaimer: string;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.round((p / 100) * (sorted.length - 1))));
  return Math.round(sorted[idx] * 100) / 100;
}

/** Monte Carlo over COMPLETED historical trade results (§9 — assumptions apply). */
export function runMonteCarlo(
  trades: McTradeInput[],
  rawConfig: unknown,
): McResult | { error: string } {
  const parsed = mcConfigSchema.safeParse(rawConfig);
  if (!parsed.success)
    return { error: parsed.error.issues[0]?.message ?? "Invalid Monte Carlo config" };
  const cfg = parsed.data;
  const disclaimer =
    "Monte Carlo results depend on the assumptions (fixed-fraction R sizing, resampled historical outcomes) and on the quality/length of the historical sample. They are NOT guarantees.";
  if (trades.length === 0)
    return { error: "No closed trades — Monte Carlo requires a completed trade history." };
  if (trades.length < 10)
    return {
      error: `Only ${trades.length} closed trades — a sample of at least 10 is required for meaningful resampling.`,
    };
  const rs = mulberry32(cfg.seed);
  const rs1 = (): number => rs();
  const rsInt = (n: number): number => Math.floor(rs1() * n);

  const finalEqs: number[] = [];
  const maxDds: number[] = [];
  const streaks: number[] = [];
  const recoveries: number[] = [];
  let breaches = 0;
  let profitablePaths = 0;
  const rValues = trades.map((t) => t.rMultiple);

  for (let sim = 0; sim < cfg.simulations; sim++) {
    // Build the resampled sequence.
    let seq: number[];
    if (cfg.method === "RANDOM_SHUFFLE") {
      seq = [...rValues];
      for (let i = seq.length - 1; i > 0; i--) {
        const j = rsInt(i + 1);
        [seq[i], seq[j]] = [seq[j], seq[i]];
      }
    } else if (cfg.method === "BOOTSTRAP") {
      seq = rValues.map(() => rValues[rsInt(rValues.length)]);
    } else {
      // Block bootstrap: sample overlapping blocks of trades, preserving short-term dependence.
      seq = [];
      while (seq.length < rValues.length) {
        const start = rsInt(Math.max(1, rValues.length - cfg.blockSize));
        for (let k = 0; k < cfg.blockSize && seq.length < rValues.length; k++)
          seq.push(rValues[Math.min(rValues.length - 1, start + k)]);
      }
    }
    // Walk the path with fixed-fraction risk compounding.
    let equity = cfg.startEquity;
    let peak = equity;
    let maxDd = 0;
    let streak = 0;
    let bestStreak = 0;
    let drawdownSince = 0; // trades underwater
    let bestRecovery = 0;
    for (const r of seq) {
      const pnl = equity * cfg.riskFraction * r;
      equity += pnl;
      if (equity > peak) {
        peak = equity;
        drawdownSince = 0;
      } else {
        drawdownSince++;
        bestRecovery = Math.max(bestRecovery, drawdownSince);
      }
      const dd = peak > 0 ? ((peak - equity) / peak) * 100 : 0;
      if (dd > maxDd) maxDd = dd;
      if (pnl < 0) {
        streak++;
        bestStreak = Math.max(bestStreak, streak);
      } else streak = 0;
    }
    if (maxDd >= cfg.drawdownLimitPercent) breaches++;
    if (equity > cfg.startEquity) profitablePaths++;
    finalEqs.push(equity);
    maxDds.push(maxDd);
    streaks.push(bestStreak);
    recoveries.push(bestRecovery);
  }
  const sortNums = (a: number[]): number[] => [...a].sort((x, y) => x - y);
  const fe = sortNums(finalEqs);
  const dd2 = sortNums(maxDds);
  const st = sortNums(streaks);
  const rc = sortNums(recoveries);
  return {
    config: cfg,
    sampleSize: trades.length,
    finalEquity: {
      p5: percentile(fe, 5),
      p25: percentile(fe, 25),
      p50: percentile(fe, 50),
      p75: percentile(fe, 75),
      p95: percentile(fe, 95),
    },
    maxDrawdownPercent: {
      p5: percentile(dd2, 5),
      p25: percentile(dd2, 25),
      p50: percentile(dd2, 50),
      p75: percentile(dd2, 75),
      p95: percentile(dd2, 95),
    },
    longestLosingStreak: { p50: percentile(st, 50), p95: percentile(st, 95) },
    longestRecoveryTrades: { p50: percentile(rc, 50), p95: percentile(rc, 95) },
    breachProbabilityPercent: Math.round((breaches / cfg.simulations) * 10000) / 100,
    profitablePathsPercent: Math.round((profitablePaths / cfg.simulations) * 10000) / 100,
    disclaimer,
  };
}

// ─── §11 Strategy correlation ────────────────────────────────────────────────

export interface DailyReturnSeries {
  strategyId: string;
  /** day-epoch → simple return (null = missing observation). */
  returns: Map<number, number | null>;
}

function pearson(xs: number[], ys: number[]): { r: number; n: number } | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 20) return null; // §11 — synchronized series with meaningful overlap
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let cov = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    cov += dx * dy;
    vx += dx * dx;
    vy += dy * dy;
  }
  if (vx === 0 || vy === 0) return null;
  return { r: Math.round((cov / Math.sqrt(vx * vy)) * 1000) / 1000, n };
}

export interface CorrelationPair {
  a: string;
  b: string;
  returnCorrelation: number | null;
  overlapDays: number;
  tradeOverlapPercent: number; // share of days where BOTH had an open trade
  sameDirectionOverlapPercent: number;
  oppositeDirectionOverlapPercent: number;
  signalJaccard: number; // entry-day co-occurrence
  verdict: string;
}

export interface CorrelationInput {
  series: DailyReturnSeries[];
  /** Open-trade day sets per strategy: day-epoch → set of directions open that day. */
  openDays: Map<string, Map<number, Set<"LONG" | "SHORT">>>;
  /** Entry-day sets per strategy. */
  entryDays: Map<string, Set<number>>;
  /** Minimum overlapping days for return correlation (§11). */
  minOverlapDays: number;
}

export function computeCorrelations(input: CorrelationInput): {
  pairs: CorrelationPair[];
  issues: string[];
} {
  const issues: string[] = [];
  const pairs: CorrelationPair[] = [];
  for (let i = 0; i < input.series.length; i++) {
    for (let j = i + 1; j < input.series.length; j++) {
      const A = input.series[i];
      const B = input.series[j];
      // Pairwise-complete observations over the INTERSECTION of days.
      const days = [...A.returns.keys()].filter((d) => B.returns.has(d));
      const xa: number[] = [];
      const yb: number[] = [];
      for (const d of days) {
        const va = A.returns.get(d);
        const vb = B.returns.get(d);
        if (va == null || vb == null) continue; // missing observations handled correctly (§11)
        xa.push(va);
        yb.push(vb);
      }
      const corr = xa.length >= input.minOverlapDays ? pearson(xa, yb) : null;
      if (corr == null && days.length > 0)
        issues.push(
          `${A.strategyId}/${B.strategyId}: only ${xa.length} synchronized daily observations (< ${input.minOverlapDays}) — return correlation unavailable.`,
        );
      const daysA = input.openDays.get(A.strategyId) ?? new Map();
      const daysB = input.openDays.get(B.strategyId) ?? new Map();
      const unionDays = new Set<number>([...daysA.keys(), ...daysB.keys()]);
      let both = 0;
      let same = 0;
      let opposite = 0;
      for (const d of unionDays) {
        const da = daysA.get(d);
        const db = daysB.get(d);
        if (da && db) {
          both++;
          const hasSame = [...da].some((x) => db.has(x));
          if (hasSame) same++;
          if ([...da].some((x) => db.has(x === "LONG" ? "SHORT" : "LONG"))) opposite++;
        }
      }
      const entriesA = input.entryDays.get(A.strategyId) ?? new Set();
      const entriesB = input.entryDays.get(B.strategyId) ?? new Set();
      const inter = [...entriesA].filter((d) => entriesB.has(d)).length;
      const union = new Set([...entriesA, ...entriesB]).size;
      const jaccard = union > 0 ? Math.round((inter / union) * 1000) / 1000 : 0;
      const tradeOverlapPct =
        unionDays.size > 0 ? Math.round((both / unionDays.size) * 1000) / 10 : 0;
      let verdict = "insufficient synchronized data";
      if (corr != null) {
        const r = corr.r;
        if (Math.abs(r) < 0.3) verdict = "low return correlation";
        else if (r >= 0.3 && r < 0.7) verdict = "moderate return correlation";
        else if (r >= 0.7) verdict = "HIGH return correlation — limited diversification";
        else verdict = "negative return correlation";
        // §11 honesty: differing trade directions do NOT imply diversification.
        if (tradeOverlapPct > 40 && Math.abs(r) < 0.3)
          verdict += ", but trade-time overlap is high — check shared-currency exposure";
      }
      pairs.push({
        a: A.strategyId,
        b: B.strategyId,
        returnCorrelation: corr?.r ?? null,
        overlapDays: xa.length,
        tradeOverlapPercent: tradeOverlapPct,
        sameDirectionOverlapPercent:
          unionDays.size > 0 ? Math.round((same / unionDays.size) * 1000) / 10 : 0,
        oppositeDirectionOverlapPercent:
          unionDays.size > 0 ? Math.round((opposite / unionDays.size) * 1000) / 10 : 0,
        signalJaccard: jaccard,
        verdict,
      });
    }
  }
  return { pairs, issues };
}

// ─── §10 Market regime analysis ──────────────────────────────────────────────

export const REGIME_LABELS = [
  "TREND_UP",
  "TREND_DOWN",
  "RANGE",
  "HIGH_VOL",
  "LOW_VOL",
  "NEWS_DAY",
  "NO_REGIME",
] as const;
export type RegimeLabel = (typeof REGIME_LABELS)[number];

export interface RegimeObservation {
  /** Day-epoch → regime labels for that day (a day can carry several: structure + vol + news). */
  byDay: Map<number, RegimeLabel[]>;
  /** Days excluded due to insufficient data — reported, never silently labeled. */
  excludedDays: number;
}

export interface RegimeTradeStat {
  regime: RegimeLabel;
  trades: number;
  wins: number;
  winRatePercent: number | null;
  profitFactor: number | null;
  netProfit: number;
  expectancy: number | null;
  averageR: number | null;
  maxDrawdownPercent: number | null;
}

export interface RegimeTrade {
  entryTime: number;
  netProfit: number;
  rMultiple: number | null;
  regimes: RegimeLabel[];
}

/** Aggregate per-regime stats from labeled trades. Trades labeled NO_REGIME
 *  (insufficient data at their entry) are reported separately — never invented. */
export function regimeStats(trades: RegimeTrade[]): {
  stats: RegimeTradeStat[];
  unlabeledTrades: number;
  issues: string[];
} {
  const issues: string[] = [];
  const unlabeled = trades.filter(
    (t) => t.regimes.length === 0 || t.regimes.every((r) => r === "NO_REGIME"),
  ).length;
  if (unlabeled > 0)
    issues.push(
      `${unlabeled} trade(s) could not be assigned a regime (insufficient market data at entry) and are excluded from regime rows.`,
    );
  const stats: RegimeTradeStat[] = [];
  for (const label of REGIME_LABELS) {
    if (label === "NO_REGIME") continue;
    const subset = trades.filter((t) => t.regimes.includes(label));
    if (subset.length === 0) continue;
    const wins = subset.filter((t) => t.netProfit > 0);
    const losses = subset.filter((t) => t.netProfit < 0);
    const grossWin = wins.reduce((s, t) => s + t.netProfit, 0);
    const grossLoss = Math.abs(losses.reduce((s, t) => s + t.netProfit, 0));
    const rVals = subset.map((t) => t.rMultiple).filter((r): r is number => r != null);
    let equity = 0;
    let peak = 0;
    let maxDd = 0;
    for (const t of [...subset].sort((a, b) => a.entryTime - b.entryTime)) {
      equity += t.netProfit;
      peak = Math.max(peak, equity);
      maxDd = Math.max(maxDd, peak - equity);
    }
    stats.push({
      regime: label,
      trades: subset.length,
      wins: wins.length,
      winRatePercent:
        subset.length > 0 ? Math.round((wins.length / subset.length) * 1000) / 10 : null,
      profitFactor: grossLoss > 0 ? Math.round((grossWin / grossLoss) * 100) / 100 : null,
      netProfit: Math.round(subset.reduce((s, t) => s + t.netProfit, 0) * 100) / 100,
      expectancy:
        subset.length > 0
          ? Math.round((subset.reduce((s, t) => s + t.netProfit, 0) / subset.length) * 100) / 100
          : null,
      averageR:
        rVals.length > 0
          ? Math.round((rVals.reduce((a, b) => a + b, 0) / rVals.length) * 1000) / 1000
          : null,
      maxDrawdownPercent: null, // currency-space; percent needs account context
    });
    void maxDd;
  }
  return { stats, unlabeledTrades: unlabeled, issues };
}

// ─── §13 Performance attribution ─────────────────────────────────────────────

export interface AttributionRow {
  key: string;
  trades: number;
  netProfit: number;
  grossProfit: number;
  fees: number; // commission + swap + spread + slippage
  winRatePercent: number | null;
  profitFactor: number | null;
  expectancy: number | null;
  averageR: number | null;
  maxDrawdown: number | null; // currency-space sub-curve drawdown
  recoveryFactor: number | null;
  sharpeRatio: number | null;
  sortinoRatio: number | null;
  /** Reliability note — never hide the sample size (§13/§14). */
  reliability: string;
}

export interface AttributionTrade {
  key: string;
  netProfit: number;
  grossProfit: number;
  fees: number;
  rMultiple: number | null;
  time: number;
}

export function attribute(trades: AttributionTrade[]): AttributionRow[] {
  const byKey = new Map<string, AttributionTrade[]>();
  for (const t of trades) {
    const arr = byKey.get(t.key) ?? [];
    arr.push(t);
    byKey.set(t.key, arr);
  }
  const rows: AttributionRow[] = [];
  for (const [key, arr] of byKey) {
    const wins = arr.filter((t) => t.netProfit > 0);
    const losses = arr.filter((t) => t.netProfit < 0);
    const grossWin = wins.reduce((s, t) => s + t.netProfit, 0);
    const grossLoss = Math.abs(losses.reduce((s, t) => s + t.netProfit, 0));
    const rVals = arr.map((t) => t.rMultiple).filter((r): r is number => r != null);
    let equity = 0;
    let peak = 0;
    let maxDd = 0;
    for (const t of [...arr].sort((a, b) => a.time - b.time)) {
      equity += t.netProfit;
      peak = Math.max(peak, equity);
      maxDd = Math.max(maxDd, peak - equity);
    }
    const daily = new Map<number, number>();
    for (const t of arr)
      daily.set(
        Math.floor(t.time / 86_400_000),
        (daily.get(Math.floor(t.time / 86_400_000)) ?? 0) + t.netProfit,
      );
    const net = arr.reduce((s, t) => s + t.netProfit, 0);
    rows.push({
      key,
      trades: arr.length,
      netProfit: Math.round(net * 100) / 100,
      grossProfit: Math.round(arr.reduce((s, t) => s + t.grossProfit, 0) * 100) / 100,
      fees: Math.round(arr.reduce((s, t) => s + t.fees, 0) * 100) / 100,
      winRatePercent: arr.length > 0 ? Math.round((wins.length / arr.length) * 1000) / 10 : null,
      profitFactor: grossLoss > 0 ? Math.round((grossWin / grossLoss) * 100) / 100 : null,
      expectancy: arr.length > 0 ? Math.round((net / arr.length) * 100) / 100 : null,
      averageR:
        rVals.length > 0
          ? Math.round((rVals.reduce((a, b) => a + b, 0) / rVals.length) * 1000) / 1000
          : null,
      maxDrawdown: maxDd > 0 ? Math.round(maxDd * 100) / 100 : null,
      recoveryFactor: maxDd > 0 && net > 0 ? Math.round((net / maxDd) * 100) / 100 : null,
      sharpeRatio: null, // daily-return Sharpe needs an equity curve; computed at portfolio level (§13)
      sortinoRatio: null,
      reliability:
        arr.length < 30
          ? `UNRELIABLE — only ${arr.length} trades (min 30 for stable statistics)`
          : `${arr.length} trades`,
    });
  }
  return rows.sort((a, b) => b.netProfit - a.netProfit);
}
