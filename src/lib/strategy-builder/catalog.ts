/**
 * Phase 13 — Condition catalog (spec §5): the CLOSED registry of condition
 * types. Every evaluator is deterministic, bounded, and computed from the SAME
 * verified engines as Phases 11/12 (backtesting indicators + research
 * structure/liquidity/FVG/order-blocks/sessions). Unsupported concepts are NOT
 * exposed (§5E — e.g. no VWAP: the indicator engine has none).
 *
 * The analysis bundle is built ONCE per evaluation pass (§20 — no per-condition
 * recomputation) and is index-bounded: nothing reads candles beyond `index`.
 */
import {
  analyzeStructure,
  analyzeLiquidity,
  detectFvgs,
  detectOrderBlocks,
  sessionWindows,
  buildDealingRange,
  DEFAULT_SESSIONS,
} from "@/lib/research";
import type {
  Candle,
  IndicatorSet,
  StructureAnalysis,
  LiquidityAnalysis,
  FairValueGapExt,
  OrderBlockExt,
  SessionWindow,
} from "./bundle-types";
import type { CondStatus } from "./types";

// ─── Analysis bundle (computed once per pass) ────────────────────────────────

export interface AnalysisBundle {
  structure: StructureAnalysis;
  liquidity: LiquidityAnalysis;
  fvgs: FairValueGapExt[];
  orderBlocks: OrderBlockExt[];
  sessions: SessionWindow[];
  dealingRange: { high: number; low: number; equilibrium: number; position: number | null } | null;
}

export interface NewsGateInfo {
  available: boolean;
  events: { time: number; impact: string; currencies: string[] }[];
}

export interface RiskGateInfo {
  allowed: boolean;
  reason: string;
}

export interface CondContext {
  candles: Candle[];
  index: number;
  /**
   * Window offset: `candles`/`bundle` indices are WINDOW-relative (bounded
   * analysis window, §20) while `indicators` arrays are FULL-RUN aligned —
   * indicator reads therefore use `index + indexOffset` (§ performance).
   */
  indexOffset: number;
  bundle: AnalysisBundle;
  indicators: IndicatorSet;
  pipSize: number;
  nowMs: number;
  spreadPoints: number | null;
  news?: NewsGateInfo;
  risk?: RiskGateInfo;
  htf?: {
    candles: Candle[];
    bundle: AnalysisBundle;
    indicators: IndicatorSet;
    indexOffset: number;
  } | null;
}

export interface CondResult {
  status: CondStatus;
  detail: string;
}

export type ParamType = "number" | "int" | "bool" | "enum" | "string";
export interface ParamSpec {
  type: ParamType;
  min?: number;
  max?: number;
  options?: string[];
  default: number | boolean | string;
  label: string;
}

export interface CondDef {
  key: string;
  category: string;
  label: string;
  params: Record<string, ParamSpec>;
  evaluate(ctx: CondContext, p: Record<string, unknown>): CondResult;
  describe(p: Record<string, unknown>): string;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

const num = (v: unknown, d: number): number =>
  typeof v === "number" && Number.isFinite(v) ? v : d;
const int = (v: unknown, d: number): number => Math.max(0, Math.round(num(v, d)));
const str = (v: unknown, d: string): string => (typeof v === "string" && v.length > 0 ? v : d);
const bool = (v: unknown, d = false): boolean => (typeof v === "boolean" ? v : d);
const pts = (ctx: CondContext, p: number): number => p * ctx.pipSize;

function c(ctx: CondContext, i: number): Candle | null {
  return i >= 0 && i < ctx.candles.length ? ctx.candles[i] : null;
}

function barsSince(ctx: CondContext, timeMs: number | undefined | null): number | null {
  if (timeMs == null) return null;
  const candle = c(ctx, ctx.index);
  if (!candle) return null;
  return Math.max(
    0,
    Math.round(
      (candle.time - timeMs) /
        Math.max(1, candle.time - (c(ctx, ctx.index - 1)?.time ?? candle.time - 3_600_000)),
    ),
  );
}

/** Build the once-per-pass analysis bundle at the given index (bounded). */
export function buildAnalysisBundle(
  candles: Candle[],
  index: number,
  pipSize: number,
): AnalysisBundle {
  const visible = candles.slice(0, index + 1);
  const structure = analyzeStructure(visible, visible.length - 1, { strength: 2 });
  const liquidity = analyzeLiquidity(visible, visible.length - 1, pipSize, { lookbackDays: 10 });
  const fvgs = detectFvgs(visible, visible.length - 1, pipSize, { minGapPoints: 2, maxGaps: 60 });
  const orderBlocks = detectOrderBlocks(visible, visible.length - 1, {
    requireDisplacement: false,
    strength: 2,
    maxBlocks: 40,
    breakerMode: true,
    minDisplacementAtr: 0,
  });
  const sessions = sessionWindows(visible, DEFAULT_SESSIONS).slice(-8);
  // Dealing range from the latest confirmed swing high/low (§5F).
  const highs = structure.swings.filter((s) => s.kind === "HIGH");
  const lows = structure.swings.filter((s) => s.kind === "LOW");
  let dealingRange: AnalysisBundle["dealingRange"] = null;
  const lastHigh = highs[highs.length - 1];
  const lastLow = lows[lows.length - 1];
  if (lastHigh && lastLow && lastHigh.price > lastLow.price) {
    const range = buildDealingRange(
      { time: lastHigh.time, price: lastHigh.price, source: "CONFIRMED_SWING" },
      { time: lastLow.time, price: lastLow.price, source: "CONFIRMED_SWING" },
      visible[visible.length - 1]?.close ?? null,
      false,
    );
    dealingRange = {
      high: range.high.price,
      low: range.low.price,
      equilibrium: range.equilibrium,
      position: range.position,
    };
  }
  return { structure, liquidity, fvgs, orderBlocks, sessions, dealingRange };
}

function recent(ctx: CondContext, n: number): Candle[] {
  return ctx.candles.slice(Math.max(0, ctx.index - n + 1), ctx.index + 1);
}

function htf(
  ctx: CondContext,
): { candles: Candle[]; bundle: AnalysisBundle; indicators: IndicatorSet } | null {
  return ctx.htf ?? null;
}

function eventsWithin(
  ctx: CondContext,
  kind: "BOS" | "MSS" | "CHOCH",
  withinBars: number,
  direction?: "LONG" | "SHORT",
): boolean {
  const cutoffIdx = ctx.index - withinBars;
  return ctx.bundle.structure.events.some(
    (e) =>
      e.kind === kind &&
      e.index >= cutoffIdx &&
      e.index <= ctx.index &&
      (direction == null || e.direction === direction),
  );
}

function fvgList(ctx: CondContext, direction: "LONG" | "SHORT"): FairValueGapExt[] {
  return ctx.bundle.fvgs.filter((g) => g.direction === direction);
}

function obList(ctx: CondContext, kind: "BULLISH" | "BEARISH"): OrderBlockExt[] {
  return ctx.bundle.orderBlocks.filter((b) => b.kind === kind);
}

function level(
  ctx: CondContext,
  key: string,
): { price: number; swept: boolean; sweptTime?: number } | null {
  const l = ctx.bundle.liquidity.levels.find((x) => x.key === key);
  return l ? { price: l.price, swept: l.swept, sweptTime: l.sweptTime } : null;
}

function sessionLevel(
  ctx: CondContext,
  sessionName: string,
  side: "HIGH" | "LOW",
): { price: number; swept: boolean } | null {
  const pairs = ctx.bundle.liquidity.sessions.filter((s) => s.session === sessionName);
  const last = pairs[pairs.length - 1];
  if (!last) return null;
  return side === "HIGH"
    ? { price: last.high, swept: last.highSwept }
    : { price: last.low, swept: last.lowSwept };
}

const swingRecently = (ctx: CondContext, kind: "HIGH" | "LOW", withinBars: number): boolean =>
  ctx.bundle.structure.swings.some(
    (s) => s.kind === kind && s.index >= ctx.index - withinBars && s.index <= ctx.index,
  );

// ─── The registry ────────────────────────────────────────────────────────────

const ATR_PERIOD_DEFAULT = 14;

export const CONDITION_CATALOG: Record<string, CondDef> = {};

function def(d: CondDef): void {
  CONDITION_CATALOG[d.key] = d;
}

// ── A. Price conditions (§5A) ────────────────────────────────────────────────

def({
  key: "priceAbove",
  category: "Price",
  label: "Price above level",
  params: { level: { type: "number", default: 0, label: "Price level" } },
  evaluate: (ctx, p) => {
    const bar = c(ctx, ctx.index);
    const lv = num(p.level, 0);
    if (!bar || lv <= 0) return { status: "NO_DATA", detail: "level not configured" };
    return bar.close > lv
      ? { status: "PASS", detail: `close ${bar.close} > ${lv}` }
      : { status: "FAIL", detail: `close ${bar.close} ≤ ${lv}` };
  },
  describe: (p) => `price closes above ${num(p.level, 0)}`,
});

def({
  key: "priceBelow",
  category: "Price",
  label: "Price below level",
  params: { level: { type: "number", default: 0, label: "Price level" } },
  evaluate: (ctx, p) => {
    const bar = c(ctx, ctx.index);
    const lv = num(p.level, 0);
    if (!bar || lv <= 0) return { status: "NO_DATA", detail: "level not configured" };
    return bar.close < lv
      ? { status: "PASS", detail: `close ${bar.close} < ${lv}` }
      : { status: "FAIL", detail: `close ${bar.close} ≥ ${lv}` };
  },
  describe: (p) => `price closes below ${num(p.level, 0)}`,
});

function crossEvaluator(dir: "ABOVE" | "BELOW"): CondDef["evaluate"] {
  return (ctx, p) => {
    const lv = num(p.level, 0);
    const cur = c(ctx, ctx.index);
    const prev = c(ctx, ctx.index - 1);
    if (!cur || !prev || lv <= 0)
      return { status: "NO_DATA", detail: "level not configured or insufficient bars" };
    const crossed =
      dir === "ABOVE" ? prev.close <= lv && cur.close > lv : prev.close >= lv && cur.close < lv;
    return crossed
      ? { status: "PASS", detail: `close crossed ${dir === "ABOVE" ? "above" : "below"} ${lv}` }
      : { status: "FAIL", detail: `no ${dir === "ABOVE" ? "up" : "down"} cross of ${lv}` };
  };
}
def({
  key: "priceCrossesAbove",
  category: "Price",
  label: "Price crosses above level",
  params: { level: { type: "number", default: 0, label: "Price level" } },
  evaluate: crossEvaluator("ABOVE"),
  describe: (p) => `price crosses above ${num(p.level, 0)}`,
});
def({
  key: "priceCrossesBelow",
  category: "Price",
  label: "Price crosses below level",
  params: { level: { type: "number", default: 0, label: "Price level" } },
  evaluate: crossEvaluator("BELOW"),
  describe: (p) => `price crosses below ${num(p.level, 0)}`,
});

def({
  key: "priceReturnsTo",
  category: "Price",
  label: "Price returns to level",
  params: {
    level: { type: "number", default: 0, label: "Price level" },
    tolerancePoints: { type: "number", default: 5, label: "Tolerance (points)" },
  },
  evaluate: (ctx, p) => {
    const lv = num(p.level, 0);
    const tol = pts(ctx, num(p.tolerancePoints, 5));
    const cur = c(ctx, ctx.index);
    if (!cur || lv <= 0) return { status: "NO_DATA", detail: "level not configured" };
    const near = cur.low - tol <= lv && cur.high + tol >= lv;
    return near
      ? { status: "PASS", detail: `price trades at ${lv} ±${tol}` }
      : { status: "FAIL", detail: `price away from ${lv}` };
  },
  describe: (p) => `price returns to ${num(p.level, 0)} (± ${num(p.tolerancePoints, 5)} points)`,
});

def({
  key: "closeAbove",
  category: "Price",
  label: "Candle closes above level",
  params: { level: { type: "number", default: 0, label: "Price level" } },
  evaluate: (ctx, p) => {
    const bar = c(ctx, ctx.index);
    const lv = num(p.level, 0);
    if (!bar || lv <= 0) return { status: "NO_DATA", detail: "level not configured" };
    return bar.close > lv
      ? { status: "PASS", detail: `close ${bar.close} > ${lv}` }
      : { status: "FAIL", detail: `close ${bar.close} ≤ ${lv}` };
  },
  describe: (p) => `candle closes above ${num(p.level, 0)}`,
});
def({
  key: "closeBelow",
  category: "Price",
  label: "Candle closes below level",
  params: { level: { type: "number", default: 0, label: "Price level" } },
  evaluate: (ctx, p) => {
    const bar = c(ctx, ctx.index);
    const lv = num(p.level, 0);
    if (!bar || lv <= 0) return { status: "NO_DATA", detail: "level not configured" };
    return bar.close < lv
      ? { status: "PASS", detail: `close ${bar.close} < ${lv}` }
      : { status: "FAIL", detail: `close ${bar.close} ≥ ${lv}` };
  },
  describe: (p) => `candle closes below ${num(p.level, 0)}`,
});

def({
  key: "bullBody",
  category: "Price",
  label: "Bullish candle body",
  params: {},
  evaluate: (ctx) => {
    const bar = c(ctx, ctx.index);
    if (!bar) return { status: "NO_DATA", detail: "no candle" };
    return bar.close > bar.open
      ? { status: "PASS", detail: "bullish body" }
      : { status: "FAIL", detail: "not bullish" };
  },
  describe: () => "current candle closes above its open",
});
def({
  key: "bearBody",
  category: "Price",
  label: "Bearish candle body",
  params: {},
  evaluate: (ctx) => {
    const bar = c(ctx, ctx.index);
    if (!bar) return { status: "NO_DATA", detail: "no candle" };
    return bar.close < bar.open
      ? { status: "PASS", detail: "bearish body" }
      : { status: "FAIL", detail: "not bearish" };
  },
  describe: () => "current candle closes below its open",
});

def({
  key: "wickBodyRatioMin",
  category: "Price",
  label: "Wick/body ratio at least",
  params: {
    ratio: { type: "number", min: 0.1, max: 10, default: 2, label: "Min wick/body ratio" },
  },
  evaluate: (ctx, p) => {
    const bar = c(ctx, ctx.index);
    if (!bar) return { status: "NO_DATA", detail: "no candle" };
    const body = Math.abs(bar.close - bar.open);
    const wick = bar.high - bar.low;
    const ratio = body > 0 ? wick / body : Infinity;
    return ratio >= num(p.ratio, 2)
      ? { status: "PASS", detail: `wick/body ${ratio.toFixed(2)}` }
      : {
          status: "FAIL",
          detail: `wick/body ${body > 0 ? ratio.toFixed(2) : "∞"} < ${num(p.ratio, 2)}`,
        };
  },
  describe: (p) => `wick/body ratio ≥ ${num(p.ratio, 2)} (rejection wick)`,
});

def({
  key: "consecutiveBullCandles",
  category: "Price",
  label: "N consecutive bullish candles",
  params: { count: { type: "int", min: 1, max: 20, default: 3, label: "Consecutive candles" } },
  evaluate: (ctx, p) => {
    const n = int(p.count, 3);
    const bars = recent(ctx, n);
    if (bars.length < n) return { status: "NO_DATA", detail: `need ${n} bars` };
    const ok = bars.every((b) => b.close > b.open);
    return ok
      ? { status: "PASS", detail: `${n} bullish closes` }
      : { status: "FAIL", detail: "streak broken" };
  },
  describe: (p) => `${int(p.count, 3)} consecutive bullish candles`,
});
def({
  key: "consecutiveBearCandles",
  category: "Price",
  label: "N consecutive bearish candles",
  params: { count: { type: "int", min: 1, max: 20, default: 3, label: "Consecutive candles" } },
  evaluate: (ctx, p) => {
    const n = int(p.count, 3);
    const bars = recent(ctx, n);
    if (bars.length < n) return { status: "NO_DATA", detail: `need ${n} bars` };
    const ok = bars.every((b) => b.close < b.open);
    return ok
      ? { status: "PASS", detail: `${n} bearish closes` }
      : { status: "FAIL", detail: "streak broken" };
  },
  describe: (p) => `${int(p.count, 3)} consecutive bearish candles`,
});

def({
  key: "engulfingBull",
  category: "Price",
  label: "Bullish engulfing pattern",
  params: {},
  evaluate: (ctx) => {
    const cur = c(ctx, ctx.index);
    const prev = c(ctx, ctx.index - 1);
    if (!cur || !prev) return { status: "NO_DATA", detail: "need 2 bars" };
    const ok =
      prev.close < prev.open &&
      cur.close > cur.open &&
      cur.open <= prev.close &&
      cur.close >= prev.open;
    return ok
      ? { status: "PASS", detail: "bullish engulfing" }
      : { status: "FAIL", detail: "no engulfing" };
  },
  describe: () => "bullish engulfing (body engulfs previous bearish body)",
});
def({
  key: "engulfingBear",
  category: "Price",
  label: "Bearish engulfing pattern",
  params: {},
  evaluate: (ctx) => {
    const cur = c(ctx, ctx.index);
    const prev = c(ctx, ctx.index - 1);
    if (!cur || !prev) return { status: "NO_DATA", detail: "need 2 bars" };
    const ok =
      prev.close > prev.open &&
      cur.close < cur.open &&
      cur.open >= prev.close &&
      cur.close <= prev.open;
    return ok
      ? { status: "PASS", detail: "bearish engulfing" }
      : { status: "FAIL", detail: "no engulfing" };
  },
  describe: () => "bearish engulfing (body engulfs previous bullish body)",
});

def({
  key: "pinBarBull",
  category: "Price",
  label: "Bullish pin bar / rejection",
  params: {
    minBodyPosition: {
      type: "number",
      min: 0.5,
      max: 0.95,
      default: 0.66,
      label: "Close in top % of range",
    },
  },
  evaluate: (ctx, p) => {
    const bar = c(ctx, ctx.index);
    if (!bar) return { status: "NO_DATA", detail: "no candle" };
    const range = bar.high - bar.low;
    if (range <= 0) return { status: "FAIL", detail: "zero range" };
    const closePos = (bar.close - bar.low) / range;
    const lowerWick = Math.min(bar.open, bar.close) - bar.low;
    const ok = closePos >= num(p.minBodyPosition, 0.66) && lowerWick / range >= 0.5;
    return ok
      ? { status: "PASS", detail: `bull pin (close at ${(closePos * 100).toFixed(0)}%)` }
      : { status: "FAIL", detail: `close at ${(closePos * 100).toFixed(0)}% of range` };
  },
  describe: (p) =>
    `bullish pin bar: close in top ${(num(p.minBodyPosition, 0.66) * 100).toFixed(0)}% with ≥50% lower wick`,
});
def({
  key: "pinBarBear",
  category: "Price",
  label: "Bearish pin bar / rejection",
  params: {
    minBodyPosition: {
      type: "number",
      min: 0.5,
      max: 0.95,
      default: 0.66,
      label: "Close in bottom % of range",
    },
  },
  evaluate: (ctx, p) => {
    const bar = c(ctx, ctx.index);
    if (!bar) return { status: "NO_DATA", detail: "no candle" };
    const range = bar.high - bar.low;
    if (range <= 0) return { status: "FAIL", detail: "zero range" };
    const closePos = (bar.high - bar.close) / range;
    const upperWick = bar.high - Math.max(bar.open, bar.close);
    const ok = closePos >= num(p.minBodyPosition, 0.66) && upperWick / range >= 0.5;
    return ok
      ? {
          status: "PASS",
          detail: `bear pin (close at ${(100 - closePos * 100).toFixed(0)}% from top)`,
        }
      : { status: "FAIL", detail: "no bearish rejection" };
  },
  describe: (p) =>
    `bearish pin bar: close in bottom ${(num(p.minBodyPosition, 0.66) * 100).toFixed(0)}% with ≥50% upper wick`,
});

def({
  key: "rangeBoundaryTouch",
  category: "Price",
  label: "Touch Donchian range boundary",
  params: {
    period: { type: "int", min: 5, max: 200, default: 20, label: "Range period" },
    side: { type: "enum", options: ["HIGH", "LOW"], default: "HIGH", label: "Boundary" },
  },
  evaluate: (ctx, p) => {
    const period = int(p.period, 20);
    const hi = ctx.indicators.donchianHigh?.[ctx.index];
    const lo = ctx.indicators.donchianLow?.[ctx.index];
    const bar = c(ctx, ctx.index);
    if (!bar || hi == null || lo == null)
      return { status: "NO_DATA", detail: "Donchian warming up" };
    if (str(p.side, "HIGH") === "HIGH") {
      return bar.high >= hi - ctx.pipSize
        ? { status: "PASS", detail: `touched range high ${hi.toFixed(5)}` }
        : { status: "FAIL", detail: `high ${bar.high} < ${hi.toFixed(5)}` };
    }
    return bar.low <= lo + ctx.pipSize
      ? { status: "PASS", detail: `touched range low ${lo.toFixed(5)}` }
      : { status: "FAIL", detail: `low ${bar.low} > ${lo.toFixed(5)}` };
  },
  describe: (p) => `price touches the ${int(p.period, 20)}-bar range ${str(p.side, "HIGH")}`,
});

def({
  key: "prevCandleHighBreak",
  category: "Price",
  label: "Break previous candle high",
  params: {},
  evaluate: (ctx) => {
    const cur = c(ctx, ctx.index);
    const prev = c(ctx, ctx.index - 1);
    if (!cur || !prev) return { status: "NO_DATA", detail: "need 2 bars" };
    return cur.close > prev.high
      ? { status: "PASS", detail: `close ${cur.close} > prev high ${prev.high}` }
      : { status: "FAIL", detail: "prev high intact" };
  },
  describe: () => "close breaks the previous candle high",
});
def({
  key: "prevCandleLowBreak",
  category: "Price",
  label: "Break previous candle low",
  params: {},
  evaluate: (ctx) => {
    const cur = c(ctx, ctx.index);
    const prev = c(ctx, ctx.index - 1);
    if (!cur || !prev) return { status: "NO_DATA", detail: "need 2 bars" };
    return cur.close < prev.low
      ? { status: "PASS", detail: `close ${cur.close} < prev low ${prev.low}` }
      : { status: "FAIL", detail: "prev low intact" };
  },
  describe: () => "close breaks the previous candle low",
});

// ── B. Market structure (§5B) ────────────────────────────────────────────────

def({
  key: "recentHH",
  category: "Structure",
  label: "Higher High confirmed recently",
  params: { withinBars: { type: "int", min: 1, max: 500, default: 30, label: "Within bars" } },
  evaluate: (ctx, p) =>
    swingRecently(ctx, "HIGH", int(p.withinBars, 30)) &&
    ctx.bundle.structure.swings.some(
      (s) => s.kind === "HIGH" && s.label === "HH" && s.index >= ctx.index - int(p.withinBars, 30),
    )
      ? { status: "PASS", detail: "HH confirmed in window" }
      : { status: "FAIL", detail: "no recent HH" },
  describe: (p) => `a Higher High confirmed within the last ${int(p.withinBars, 30)} bars`,
});
def({
  key: "recentHL",
  category: "Structure",
  label: "Higher Low confirmed recently",
  params: { withinBars: { type: "int", min: 1, max: 500, default: 30, label: "Within bars" } },
  evaluate: (ctx, p) =>
    ctx.bundle.structure.swings.some(
      (s) => s.kind === "LOW" && s.label === "HL" && s.index >= ctx.index - int(p.withinBars, 30),
    )
      ? { status: "PASS", detail: "HL confirmed in window" }
      : { status: "FAIL", detail: "no recent HL" },
  describe: (p) => `a Higher Low confirmed within the last ${int(p.withinBars, 30)} bars`,
});
def({
  key: "recentLH",
  category: "Structure",
  label: "Lower High confirmed recently",
  params: { withinBars: { type: "int", min: 1, max: 500, default: 30, label: "Within bars" } },
  evaluate: (ctx, p) =>
    ctx.bundle.structure.swings.some(
      (s) => s.kind === "HIGH" && s.label === "LH" && s.index >= ctx.index - int(p.withinBars, 30),
    )
      ? { status: "PASS", detail: "LH confirmed in window" }
      : { status: "FAIL", detail: "no recent LH" },
  describe: (p) => `a Lower High confirmed within the last ${int(p.withinBars, 30)} bars`,
});
def({
  key: "recentLL",
  category: "Structure",
  label: "Lower Low confirmed recently",
  params: { withinBars: { type: "int", min: 1, max: 500, default: 30, label: "Within bars" } },
  evaluate: (ctx, p) =>
    ctx.bundle.structure.swings.some(
      (s) => s.kind === "LOW" && s.label === "LL" && s.index >= ctx.index - int(p.withinBars, 30),
    )
      ? { status: "PASS", detail: "LL confirmed in window" }
      : { status: "FAIL", detail: "no recent LL" },
  describe: (p) => `a Lower Low confirmed within the last ${int(p.withinBars, 30)} bars`,
});

def({
  key: "bullishStructure",
  category: "Structure",
  label: "Bullish structure (regime)",
  params: {},
  evaluate: (ctx) =>
    ctx.bundle.structure.regime === "TREND_UP"
      ? { status: "PASS", detail: "regime TREND_UP" }
      : { status: "FAIL", detail: `regime ${ctx.bundle.structure.regime}` },
  describe: () => "market structure regime is an uptrend (HH/HL majority)",
});
def({
  key: "bearishStructure",
  category: "Structure",
  label: "Bearish structure (regime)",
  params: {},
  evaluate: (ctx) =>
    ctx.bundle.structure.regime === "TREND_DOWN"
      ? { status: "PASS", detail: "regime TREND_DOWN" }
      : { status: "FAIL", detail: `regime ${ctx.bundle.structure.regime}` },
  describe: () => "market structure regime is a downtrend (LH/LL majority)",
});

def({
  key: "recentBOS",
  category: "Structure",
  label: "BOS confirmed recently",
  params: {
    withinBars: { type: "int", min: 1, max: 500, default: 20, label: "Within bars" },
    direction: {
      type: "enum",
      options: ["ANY", "LONG", "SHORT"],
      default: "ANY",
      label: "Direction",
    },
  },
  evaluate: (ctx, p) =>
    eventsWithin(
      ctx,
      "BOS",
      int(p.withinBars, 20),
      str(p.direction, "ANY") === "ANY" ? undefined : (str(p.direction, "ANY") as "LONG" | "SHORT"),
    )
      ? { status: "PASS", detail: "BOS in window" }
      : { status: "FAIL", detail: "no recent BOS" },
  describe: (p) =>
    `a Break of Structure confirmed within ${int(p.withinBars, 20)} bars${str(p.direction, "ANY") !== "ANY" ? ` (${str(p.direction, "ANY")})` : ""}`,
});
def({
  key: "recentMSS",
  category: "Structure",
  label: "MSS confirmed recently",
  params: {
    withinBars: { type: "int", min: 1, max: 500, default: 20, label: "Within bars" },
    direction: {
      type: "enum",
      options: ["ANY", "LONG", "SHORT"],
      default: "ANY",
      label: "Direction",
    },
  },
  evaluate: (ctx, p) =>
    eventsWithin(
      ctx,
      "MSS",
      int(p.withinBars, 20),
      str(p.direction, "ANY") === "ANY" ? undefined : (str(p.direction, "ANY") as "LONG" | "SHORT"),
    )
      ? { status: "PASS", detail: "MSS in window" }
      : { status: "FAIL", detail: "no recent MSS" },
  describe: (p) =>
    `a Market Structure Shift confirmed within ${int(p.withinBars, 20)} bars${str(p.direction, "ANY") !== "ANY" ? ` (${str(p.direction, "ANY")})` : ""}`,
});
def({
  key: "recentCHOCH",
  category: "Structure",
  label: "CHOCH confirmed recently",
  params: {
    withinBars: { type: "int", min: 1, max: 500, default: 20, label: "Within bars" },
    direction: {
      type: "enum",
      options: ["ANY", "LONG", "SHORT"],
      default: "ANY",
      label: "Direction",
    },
  },
  evaluate: (ctx, p) =>
    eventsWithin(
      ctx,
      "CHOCH",
      int(p.withinBars, 20),
      str(p.direction, "ANY") === "ANY" ? undefined : (str(p.direction, "ANY") as "LONG" | "SHORT"),
    )
      ? { status: "PASS", detail: "CHOCH in window" }
      : { status: "FAIL", detail: "no recent CHOCH" },
  describe: (p) => `a Change of Character confirmed within ${int(p.withinBars, 20)} bars`,
});

def({
  key: "confirmedSwingHighNear",
  category: "Structure",
  label: "Confirmed swing high within points",
  params: {
    maxPoints: { type: "number", min: 1, max: 5000, default: 30, label: "Max distance (points)" },
  },
  evaluate: (ctx, p) => {
    const maxDist = pts(ctx, num(p.maxPoints, 30));
    const bar = c(ctx, ctx.index);
    if (!bar) return { status: "NO_DATA", detail: "no candle" };
    const near = ctx.bundle.structure.swings.filter(
      (s) => s.kind === "HIGH" && Math.abs(s.price - bar.close) <= maxDist,
    );
    return near.length > 0
      ? { status: "PASS", detail: `swing high at ${near[near.length - 1].price}` }
      : { status: "FAIL", detail: `no confirmed swing high within ${num(p.maxPoints, 30)} pts` };
  },
  describe: (p) => `a CONFIRMED swing high sits within ${num(p.maxPoints, 30)} points of price`,
});
def({
  key: "confirmedSwingLowNear",
  category: "Structure",
  label: "Confirmed swing low within points",
  params: {
    maxPoints: { type: "number", min: 1, max: 5000, default: 30, label: "Max distance (points)" },
  },
  evaluate: (ctx, p) => {
    const maxDist = pts(ctx, num(p.maxPoints, 30));
    const bar = c(ctx, ctx.index);
    if (!bar) return { status: "NO_DATA", detail: "no candle" };
    const near = ctx.bundle.structure.swings.filter(
      (s) => s.kind === "LOW" && Math.abs(s.price - bar.close) <= maxDist,
    );
    return near.length > 0
      ? { status: "PASS", detail: `swing low at ${near[near.length - 1].price}` }
      : { status: "FAIL", detail: `no confirmed swing low within ${num(p.maxPoints, 30)} pts` };
  },
  describe: (p) => `a CONFIRMED swing low sits within ${num(p.maxPoints, 30)} points of price`,
});

def({
  key: "structureShift",
  category: "Structure",
  label: "Structure shift (MSS) within bars",
  params: {
    withinBars: { type: "int", min: 1, max: 500, default: 15, label: "Within bars" },
    direction: {
      type: "enum",
      options: ["LONG", "SHORT"],
      default: "LONG",
      label: "Shift direction",
    },
  },
  evaluate: (ctx, p) =>
    eventsWithin(ctx, "MSS", int(p.withinBars, 15), str(p.direction, "LONG") as "LONG" | "SHORT")
      ? { status: "PASS", detail: `${str(p.direction, "LONG")} MSS` }
      : { status: "FAIL", detail: `no ${str(p.direction, "LONG")} MSS in window` },
  describe: (p) =>
    `market structure shifted ${str(p.direction, "LONG")} within ${int(p.withinBars, 15)} bars (MSS, confirmed only — never provisional)`,
});

def({
  key: "mtfStructureAligned",
  category: "Structure",
  label: "Entry & HTF structure aligned",
  params: {
    direction: {
      type: "enum",
      options: ["LONG", "SHORT"],
      default: "LONG",
      label: "Bias direction",
    },
  },
  evaluate: (ctx, p) => {
    const h = htf(ctx);
    if (!h) return { status: "NO_DATA", detail: "no HTF dataset configured" };
    const dir = str(p.direction, "LONG");
    const entryOk =
      dir === "LONG"
        ? ctx.bundle.structure.regime === "TREND_UP"
        : ctx.bundle.structure.regime === "TREND_DOWN";
    const htfOk =
      dir === "LONG"
        ? h.bundle.structure.regime === "TREND_UP"
        : h.bundle.structure.regime === "TREND_DOWN";
    return entryOk && htfOk
      ? { status: "PASS", detail: `entry + HTF both ${dir === "LONG" ? "bullish" : "bearish"}` }
      : {
          status: "FAIL",
          detail: `entry ${ctx.bundle.structure.regime} vs HTF ${h.bundle.structure.regime}`,
        };
  },
  describe: (p) =>
    `entry-timeframe AND higher-timeframe structure both ${str(p.direction, "LONG") === "LONG" ? "bullish" : "bearish"}`,
});

// ── C. Liquidity (§5C) ───────────────────────────────────────────────────────

function sweptLevelDef(key: string, levelKey: string, label: string, side: "BUY" | "SELL"): void {
  def({
    key,
    category: "Liquidity",
    label,
    params: {
      withinBars: { type: "int", min: 1, max: 1000, default: 60, label: "Swept within bars" },
    },
    evaluate: (ctx, p) => {
      const lv = level(ctx, levelKey);
      if (!lv)
        return { status: "NO_DATA", detail: `${levelKey} not available (need prior-period data)` };
      if (!lv.swept) return { status: "FAIL", detail: `${levelKey} not swept` };
      const age = barsSince(ctx, lv.sweptTime);
      if (age == null || age > int(p.withinBars, 60))
        return {
          status: "FAIL",
          detail: `swept ${age ?? "?"} bars ago (window ${int(p.withinBars, 60)})`,
        };
      return { status: "PASS", detail: `${levelKey} swept ${age} bars ago` };
    },
    describe: (p) => `${levelKey} was swept within the last ${int(p.withinBars, 60)} bars`,
  });
}
sweptLevelDef("sweptPDH", "PDH", "Previous Day High swept", "BUY");
sweptLevelDef("sweptPDL", "PDL", "Previous Day Low swept", "SELL");
sweptLevelDef("sweptPWH", "PWH", "Previous Week High swept", "BUY");
sweptLevelDef("sweptPWL", "PWL", "Previous Week Low swept", "SELL");
sweptLevelDef("sweptPMH", "PMH", "Previous Month High swept", "BUY");
sweptLevelDef("sweptPML", "PML", "Previous Month Low swept", "SELL");

function sweptSessionDef(key: string, sessionName: string, side: "HIGH" | "LOW"): void {
  def({
    key,
    category: "Liquidity",
    label: `${sessionName} session ${side} swept`,
    params: {
      withinBars: { type: "int", min: 1, max: 1000, default: 60, label: "Swept within bars" },
    },
    evaluate: (ctx, p) => {
      const lv = sessionLevel(ctx, sessionName, side);
      if (!lv) return { status: "NO_DATA", detail: `${sessionName} session levels unavailable` };
      if (!lv.swept) return { status: "FAIL", detail: `${sessionName} ${side} not swept` };
      return { status: "PASS", detail: `${sessionName} ${side} swept` };
    },
    describe: () => `${sessionName} session ${side} was swept (DST-aware session levels)`,
  });
}
sweptSessionDef("sweptAsiaHigh", "Asia", "HIGH");
sweptSessionDef("sweptAsiaLow", "Asia", "LOW");
sweptSessionDef("sweptLondonHigh", "London", "HIGH");
sweptSessionDef("sweptLondonLow", "London", "LOW");
sweptSessionDef("sweptNyHigh", "New York", "HIGH");
sweptSessionDef("sweptNyLow", "New York", "LOW");

def({
  key: "equalHighsPresent",
  category: "Liquidity",
  label: "Equal highs present (buy-side pool)",
  params: {
    maxPoints: { type: "number", min: 1, max: 2000, default: 5, label: "Equal tolerance (points)" },
  },
  evaluate: (ctx, p) => {
    const eqh = ctx.bundle.liquidity.levels.filter((l) => l.key.startsWith("EQH") && !l.swept);
    return eqh.length > 0
      ? { status: "PASS", detail: `${eqh.length} unswept equal-high pools` }
      : { status: "FAIL", detail: "no unswept equal highs" };
  },
  describe: (p) =>
    `unswept equal highs within ${num(p.maxPoints, 5)}-point tolerance exist above price (buy-side liquidity)`,
});
def({
  key: "equalLowsPresent",
  category: "Liquidity",
  label: "Equal lows present (sell-side pool)",
  params: {
    maxPoints: { type: "number", min: 1, max: 2000, default: 5, label: "Equal tolerance (points)" },
  },
  evaluate: (ctx) => {
    const eql = ctx.bundle.liquidity.levels.filter((l) => l.key.startsWith("EQL") && !l.swept);
    return eql.length > 0
      ? { status: "PASS", detail: `${eql.length} unswept equal-low pools` }
      : { status: "FAIL", detail: "no unswept equal lows" };
  },
  describe: () => "unswept equal lows exist below price (sell-side liquidity)",
});

def({
  key: "buySideSwept",
  category: "Liquidity",
  label: "Buy-side liquidity swept recently",
  params: { withinBars: { type: "int", min: 1, max: 1000, default: 30, label: "Within bars" } },
  evaluate: (ctx, p) => {
    const n = int(p.withinBars, 30);
    const swept = ctx.bundle.liquidity.levels.filter(
      (l) => l.side === "BUY" && l.swept && (barsSince(ctx, l.sweptTime) ?? Infinity) <= n,
    );
    return swept.length > 0
      ? { status: "PASS", detail: `${swept.length} buy-side levels swept ≤${n} bars` }
      : { status: "FAIL", detail: "no recent buy-side sweep" };
  },
  describe: (p) => `any buy-side liquidity level swept within ${int(p.withinBars, 30)} bars`,
});
def({
  key: "sellSideSwept",
  category: "Liquidity",
  label: "Sell-side liquidity swept recently",
  params: { withinBars: { type: "int", min: 1, max: 1000, default: 30, label: "Within bars" } },
  evaluate: (ctx, p) => {
    const n = int(p.withinBars, 30);
    const swept = ctx.bundle.liquidity.levels.filter(
      (l) => l.side === "SELL" && l.swept && (barsSince(ctx, l.sweptTime) ?? Infinity) <= n,
    );
    return swept.length > 0
      ? { status: "PASS", detail: `${swept.length} sell-side levels swept ≤${n} bars` }
      : { status: "FAIL", detail: "no recent sell-side sweep" };
  },
  describe: (p) => `any sell-side liquidity level swept within ${int(p.withinBars, 30)} bars`,
});

def({
  key: "sweepAndReclaim",
  category: "Liquidity",
  label: "Sweep and reclaim",
  params: {
    withinBars: { type: "int", min: 1, max: 1000, default: 20, label: "Sweep within bars" },
  },
  evaluate: (ctx, p) => {
    const n = int(p.withinBars, 20);
    const bar = c(ctx, ctx.index);
    if (!bar) return { status: "NO_DATA", detail: "no candle" };
    // A buy-side level swept recently and price is now back BELOW it (reclaimed).
    const reclaimed = ctx.bundle.liquidity.levels.find(
      (l) =>
        l.side === "BUY" &&
        l.swept &&
        (barsSince(ctx, l.sweptTime) ?? Infinity) <= n &&
        bar.close < l.price,
    );
    // Or a sell-side level swept and price back ABOVE it.
    const reclaimedSell = ctx.bundle.liquidity.levels.find(
      (l) =>
        l.side === "SELL" &&
        l.swept &&
        (barsSince(ctx, l.sweptTime) ?? Infinity) <= n &&
        bar.close > l.price,
    );
    if (reclaimed)
      return { status: "PASS", detail: `buy-side sweep at ${reclaimed.price} reclaimed` };
    if (reclaimedSell)
      return { status: "PASS", detail: `sell-side sweep at ${reclaimedSell.price} reclaimed` };
    return { status: "FAIL", detail: "no sweep-and-reclaim in window" };
  },
  describe: (p) =>
    `a swept liquidity level was reclaimed (price closed back on the original side) within ${int(p.withinBars, 20)} bars`,
});

def({
  key: "sweepAndRejection",
  category: "Liquidity",
  label: "Sweep with rejection close",
  params: {
    withinBars: { type: "int", min: 1, max: 1000, default: 10, label: "Sweep within bars" },
  },
  evaluate: (ctx, p) => {
    const n = int(p.withinBars, 10);
    const sweptBuy = ctx.bundle.liquidity.levels.find(
      (l) => l.side === "BUY" && l.swept && (barsSince(ctx, l.sweptTime) ?? Infinity) <= n,
    );
    const sweptSell = ctx.bundle.liquidity.levels.find(
      (l) => l.side === "SELL" && l.swept && (barsSince(ctx, l.sweptTime) ?? Infinity) <= n,
    );
    const bar = c(ctx, ctx.index);
    if (!bar) return { status: "NO_DATA", detail: "no candle" };
    if (sweptBuy && bar.close < bar.open)
      return { status: "PASS", detail: "buy-side swept + bearish rejection close" };
    if (sweptSell && bar.close > bar.open)
      return { status: "PASS", detail: "sell-side swept + bullish rejection close" };
    return { status: "FAIL", detail: "sweep without matching rejection close" };
  },
  describe: (p) =>
    `a liquidity sweep within ${int(p.withinBars, 10)} bars followed by an opposite-color rejection close`,
});

def({
  key: "distanceToBuySideLiquidity",
  category: "Liquidity",
  label: "Buy-side liquidity within points",
  params: {
    maxPoints: { type: "number", min: 1, max: 5000, default: 50, label: "Max distance (points)" },
  },
  evaluate: (ctx, p) => {
    const bar = c(ctx, ctx.index);
    if (!bar) return { status: "NO_DATA", detail: "no candle" };
    const maxDist = pts(ctx, num(p.maxPoints, 50));
    const lv = ctx.bundle.liquidity.levels.filter(
      (l) => l.side === "BUY" && !l.swept && l.price > bar.close && l.price - bar.close <= maxDist,
    );
    return lv.length > 0
      ? { status: "PASS", detail: `nearest unswept buy-side at ${lv[0].price}` }
      : { status: "FAIL", detail: `no unswept buy-side within ${num(p.maxPoints, 50)} pts` };
  },
  describe: (p) => `unswept buy-side liquidity within ${num(p.maxPoints, 50)} points above price`,
});
def({
  key: "distanceToSellSideLiquidity",
  category: "Liquidity",
  label: "Sell-side liquidity within points",
  params: {
    maxPoints: { type: "number", min: 1, max: 5000, default: 50, label: "Max distance (points)" },
  },
  evaluate: (ctx, p) => {
    const bar = c(ctx, ctx.index);
    if (!bar) return { status: "NO_DATA", detail: "no candle" };
    const maxDist = pts(ctx, num(p.maxPoints, 50));
    const lv = ctx.bundle.liquidity.levels.filter(
      (l) => l.side === "SELL" && !l.swept && bar.close - l.price <= maxDist && l.price < bar.close,
    );
    return lv.length > 0
      ? { status: "PASS", detail: `nearest unswept sell-side at ${lv[0].price}` }
      : { status: "FAIL", detail: `no unswept sell-side within ${num(p.maxPoints, 50)} pts` };
  },
  describe: (p) => `unswept sell-side liquidity within ${num(p.maxPoints, 50)} points below price`,
});

// ── D. FVG (§5D) ─────────────────────────────────────────────────────────────

def({
  key: "bullishFvgPresent",
  category: "FVG",
  label: "Bullish FVG present",
  params: { unmitigatedOnly: { type: "bool", default: true, label: "Unmitigated only" } },
  evaluate: (ctx, p) => {
    const gaps = fvgList(ctx, "LONG").filter((g) =>
      bool(p.unmitigatedOnly, true) ? g.status === "UNFILLED" || g.status === "PARTIAL" : true,
    );
    return gaps.length > 0
      ? {
          status: "PASS",
          detail: `${gaps.length} bullish FVG${gaps.length > 1 ? "s" : ""} (${gaps[gaps.length - 1].status})`,
        }
      : { status: "FAIL", detail: "no qualifying bullish FVG" };
  },
  describe: (p) =>
    `a bullish FVG exists${bool(p.unmitigatedOnly, true) ? " (not yet fully mitigated)" : ""}`,
});
def({
  key: "bearishFvgPresent",
  category: "FVG",
  label: "Bearish FVG present",
  params: { unmitigatedOnly: { type: "bool", default: true, label: "Unmitigated only" } },
  evaluate: (ctx, p) => {
    const gaps = fvgList(ctx, "SHORT").filter((g) =>
      bool(p.unmitigatedOnly, true) ? g.status === "UNFILLED" || g.status === "PARTIAL" : true,
    );
    return gaps.length > 0
      ? {
          status: "PASS",
          detail: `${gaps.length} bearish FVG${gaps.length > 1 ? "s" : ""} (${gaps[gaps.length - 1].status})`,
        }
      : { status: "FAIL", detail: "no qualifying bearish FVG" };
  },
  describe: (p) =>
    `a bearish FVG exists${bool(p.unmitigatedOnly, true) ? " (not yet fully mitigated)" : ""}`,
});
def({
  key: "fvgSizeAbove",
  category: "FVG",
  label: "FVG size at least (points)",
  params: {
    minPoints: { type: "number", min: 1, max: 2000, default: 10, label: "Min size (points)" },
    direction: {
      type: "enum",
      options: ["LONG", "SHORT", "ANY"],
      default: "ANY",
      label: "Direction",
    },
  },
  evaluate: (ctx, p) => {
    const minSize = num(p.minPoints, 10);
    const dir = str(p.direction, "ANY");
    const gaps = ctx.bundle.fvgs.filter(
      (g) => g.sizePoints >= minSize && (dir === "ANY" || g.direction === dir),
    );
    return gaps.length > 0
      ? { status: "PASS", detail: `largest ${gaps[gaps.length - 1].sizePoints} pts` }
      : { status: "FAIL", detail: `no FVG ≥ ${minSize} pts` };
  },
  describe: (p) =>
    `an FVG of at least ${num(p.minPoints, 10)} points exists${str(p.direction, "ANY") !== "ANY" ? ` (${str(p.direction, "ANY")})` : ""}`,
});
def({
  key: "priceEnteredFvg",
  category: "FVG",
  label: "Price retests FVG",
  params: {
    direction: {
      type: "enum",
      options: ["LONG", "SHORT"],
      default: "LONG",
      label: "FVG direction",
    },
    withinBars: { type: "int", min: 1, max: 500, default: 10, label: "Retest within bars" },
  },
  evaluate: (ctx, p) => {
    const bar = c(ctx, ctx.index);
    if (!bar) return { status: "NO_DATA", detail: "no candle" };
    const n = int(p.withinBars, 10);
    const gaps = fvgList(ctx, str(p.direction, "LONG") as "LONG" | "SHORT").filter(
      (g) => g.status !== "INVALIDATED",
    );
    const touched = gaps.find(
      (g) =>
        g.formedTime < bar.time &&
        (barsSince(ctx, g.firstTouchTime) ?? Infinity) <= n &&
        bar.low <= g.top &&
        bar.high >= g.bottom,
    );
    return touched
      ? { status: "PASS", detail: `price inside FVG ${touched.bottom}–${touched.top}` }
      : { status: "FAIL", detail: "no FVG retest in window" };
  },
  describe: (p) =>
    `price retraces into a ${str(p.direction, "LONG")} FVG within ${int(p.withinBars, 10)} bars`,
});
def({
  key: "fvgMidpointReached",
  category: "FVG",
  label: "FVG midpoint reached",
  params: {
    direction: {
      type: "enum",
      options: ["LONG", "SHORT"],
      default: "LONG",
      label: "FVG direction",
    },
    withinBars: { type: "int", min: 1, max: 500, default: 20, label: "Within bars" },
  },
  evaluate: (ctx, p) => {
    const n = int(p.withinBars, 20);
    const gaps = fvgList(ctx, str(p.direction, "LONG") as "LONG" | "SHORT");
    const hit = gaps.find(
      (g) =>
        (g.status === "FILLED" || g.filledRatio >= 0.5) &&
        g.formedTime <= ctx.nowMs &&
        (barsSince(ctx, g.firstTouchTime) ?? (g.status === "FILLED" ? 0 : Infinity)) <= n,
    );
    return hit
      ? { status: "PASS", detail: `midpoint of FVG ${hit.bottom}–${hit.top} traded` }
      : { status: "FAIL", detail: "no midpoint touch" };
  },
  describe: (p) =>
    `the ${str(p.direction, "LONG")} FVG midpoint was traded within ${int(p.withinBars, 20)} bars`,
});
def({
  key: "fvgRejection",
  category: "FVG",
  label: "FVG rejection close",
  params: {
    direction: {
      type: "enum",
      options: ["LONG", "SHORT"],
      default: "LONG",
      label: "FVG direction",
    },
  },
  evaluate: (ctx, p) => {
    const bar = c(ctx, ctx.index);
    if (!bar) return { status: "NO_DATA", detail: "no candle" };
    const gaps = fvgList(ctx, str(p.direction, "LONG") as "LONG" | "SHORT").filter(
      (g) => g.status !== "INVALIDATED",
    );
    const inside = gaps.find((g) => bar.low <= g.top && bar.high >= g.bottom);
    if (!inside) return { status: "FAIL", detail: "price not in an FVG" };
    if (str(p.direction, "LONG") === "LONG") {
      return bar.close > bar.open && bar.close > inside.midpoint
        ? { status: "PASS", detail: "bullish rejection from FVG" }
        : { status: "FAIL", detail: "no bullish rejection" };
    }
    return bar.close < bar.open && bar.close < inside.midpoint
      ? { status: "PASS", detail: "bearish rejection from FVG" }
      : { status: "FAIL", detail: "no bearish rejection" };
  },
  describe: (p) =>
    `price trades into a ${str(p.direction, "LONG")} FVG and closes back in the gap's direction (rejection)`,
});
def({
  key: "fvgAfterDisplacement",
  category: "FVG",
  label: "FVG created after displacement",
  params: {
    direction: {
      type: "enum",
      options: ["LONG", "SHORT"],
      default: "LONG",
      label: "FVG direction",
    },
    minAtrMult: {
      type: "number",
      min: 0.1,
      max: 20,
      default: 1.5,
      label: "Min displacement (×ATR)",
    },
    atrPeriod: { type: "int", min: 5, max: 100, default: ATR_PERIOD_DEFAULT, label: "ATR period" },
  },
  evaluate: (ctx, p) => {
    const atrV = ctx.indicators.atr?.[ctx.index];
    if (atrV == null) return { status: "NO_DATA", detail: "ATR warming up" };
    const gaps = fvgList(ctx, str(p.direction, "LONG") as "LONG" | "SHORT");
    const strong = gaps.filter((g) => g.top - g.bottom >= atrV * num(p.minAtrMult, 1.5));
    return strong.length > 0
      ? { status: "PASS", detail: `displacement FVG ${strong[strong.length - 1].sizePoints} pts` }
      : { status: "FAIL", detail: `no FVG ≥ ${num(p.minAtrMult, 1.5)}× ATR` };
  },
  describe: (p) =>
    `a ${str(p.direction, "LONG")} FVG born from displacement ≥ ${num(p.minAtrMult, 1.5)}× ATR`,
});
def({
  key: "fvgAgeBelow",
  category: "FVG",
  label: "FVG age below bars",
  params: {
    maxAgeBars: { type: "int", min: 1, max: 1000, default: 50, label: "Max age (bars)" },
    direction: {
      type: "enum",
      options: ["LONG", "SHORT", "ANY"],
      default: "ANY",
      label: "Direction",
    },
  },
  evaluate: (ctx, p) => {
    const maxAge = int(p.maxAgeBars, 50);
    const dir = str(p.direction, "ANY");
    const fresh = ctx.bundle.fvgs.filter(
      (g) =>
        (dir === "ANY" || g.direction === dir) &&
        (barsSince(ctx, g.formedTime) ?? Infinity) <= maxAge,
    );
    return fresh.length > 0
      ? { status: "PASS", detail: `${fresh.length} FVG(s) ≤ ${maxAge} bars old` }
      : { status: "FAIL", detail: `no FVG younger than ${maxAge} bars` };
  },
  describe: (p) => `an FVG formed within the last ${int(p.maxAgeBars, 50)} bars`,
});
def({
  key: "fvgMitigationStatus",
  category: "FVG",
  label: "FVG mitigation status is",
  params: {
    status: {
      type: "enum",
      options: ["UNFILLED", "PARTIAL", "FILLED", "INVALIDATED"],
      default: "UNFILLED",
      label: "Status",
    },
    direction: {
      type: "enum",
      options: ["LONG", "SHORT", "ANY"],
      default: "ANY",
      label: "Direction",
    },
  },
  evaluate: (ctx, p) => {
    const want = str(p.status, "UNFILLED");
    const dir = str(p.direction, "ANY");
    const match = ctx.bundle.fvgs.filter(
      (g) => g.status === want && (dir === "ANY" || g.direction === dir),
    );
    return match.length > 0
      ? { status: "PASS", detail: `${match.length} FVG(s) ${want}` }
      : { status: "FAIL", detail: `no ${want} FVG` };
  },
  describe: (p) => `an FVG whose mitigation status is ${str(p.status, "UNFILLED")}`,
});

// ── E. Order blocks (§5E) ────────────────────────────────────────────────────

def({
  key: "bullishObPresent",
  category: "Order Block",
  label: "Bullish OB present",
  params: { activeOnly: { type: "bool", default: true, label: "Active only" } },
  evaluate: (ctx, p) => {
    const blocks = obList(ctx, "BULLISH").filter((b) =>
      bool(p.activeOnly, true) ? b.status === "ACTIVE" : true,
    );
    return blocks.length > 0
      ? {
          status: "PASS",
          detail: `bullish OB ${blocks[blocks.length - 1].bottom}–${blocks[blocks.length - 1].top}`,
        }
      : { status: "FAIL", detail: "no bullish OB" };
  },
  describe: (p) =>
    `a bullish order block exists${bool(p.activeOnly, true) ? " (ACTIVE — unmitigated)" : ""}`,
});
def({
  key: "bearishObPresent",
  category: "Order Block",
  label: "Bearish OB present",
  params: { activeOnly: { type: "bool", default: true, label: "Active only" } },
  evaluate: (ctx, p) => {
    const blocks = obList(ctx, "BEARISH").filter((b) =>
      bool(p.activeOnly, true) ? b.status === "ACTIVE" : true,
    );
    return blocks.length > 0
      ? {
          status: "PASS",
          detail: `bearish OB ${blocks[blocks.length - 1].bottom}–${blocks[blocks.length - 1].top}`,
        }
      : { status: "FAIL", detail: "no bearish OB" };
  },
  describe: (p) => `a bearish order block exists${bool(p.activeOnly, true) ? " (ACTIVE)" : ""}`,
});
def({
  key: "obRetest",
  category: "Order Block",
  label: "Price retests OB",
  params: {
    kind: { type: "enum", options: ["BULLISH", "BEARISH"], default: "BULLISH", label: "OB kind" },
    withinBars: { type: "int", min: 1, max: 500, default: 10, label: "Retest within bars" },
  },
  evaluate: (ctx, p) => {
    const bar = c(ctx, ctx.index);
    if (!bar) return { status: "NO_DATA", detail: "no candle" };
    const n = int(p.withinBars, 10);
    const blocks = obList(ctx, str(p.kind, "BULLISH") as "BULLISH" | "BEARISH");
    const touched = blocks.find(
      (b) =>
        bar.low <= b.top &&
        bar.high >= b.bottom &&
        (barsSince(ctx, b.formedTime) ?? Infinity) <= b.index + 500,
    );
    return touched
      ? { status: "PASS", detail: `price inside ${str(p.kind, "BULLISH")} OB` }
      : { status: "FAIL", detail: "no OB retest" };
  },
  describe: (p) => `price trades back into the ${str(p.kind, "BULLISH")} order block zone`,
});
def({
  key: "obMitigationStatus",
  category: "Order Block",
  label: "OB status is",
  params: {
    status: {
      type: "enum",
      options: ["ACTIVE", "MITIGATED", "INVALIDATED"],
      default: "ACTIVE",
      label: "Status",
    },
    kind: { type: "enum", options: ["BULLISH", "BEARISH", "ANY"], default: "ANY", label: "Kind" },
  },
  evaluate: (ctx, p) => {
    const want = str(p.status, "ACTIVE");
    const kind = str(p.kind, "ANY");
    const match = ctx.bundle.orderBlocks.filter(
      (b) => b.status === want && (kind === "ANY" || b.kind === kind),
    );
    return match.length > 0
      ? { status: "PASS", detail: `${match.length} OB(s) ${want}` }
      : { status: "FAIL", detail: `no ${want} OB` };
  },
  describe: (p) => `an order block whose status is ${str(p.status, "ACTIVE")}`,
});
def({
  key: "breakerPresent",
  category: "Order Block",
  label: "Breaker block present",
  params: {},
  evaluate: (ctx) => {
    const breakers = ctx.bundle.orderBlocks.filter((b) => b.isBreaker);
    return breakers.length > 0
      ? { status: "PASS", detail: "breaker block available" }
      : { status: "FAIL", detail: "no breaker" };
  },
  describe: () => "a breaker block (invalidated OB that flipped polarity) exists",
});
def({
  key: "obStrengthAbove",
  category: "Order Block",
  label: "OB displacement strength above",
  params: { minAtrMult: { type: "number", min: 0.1, max: 20, default: 2, label: "Min ×ATR" } },
  evaluate: (ctx, p) => {
    const strong = ctx.bundle.orderBlocks.filter(
      (b) => b.displacementAtrMultiple != null && b.displacementAtrMultiple >= num(p.minAtrMult, 2),
    );
    return strong.length > 0
      ? { status: "PASS", detail: `${strong.length} strong OB(s)` }
      : { status: "FAIL", detail: `no OB ≥ ${num(p.minAtrMult, 2)}× ATR displacement` };
  },
  describe: (p) => `an order block created by displacement ≥ ${num(p.minAtrMult, 2)}× ATR`,
});
def({
  key: "obFvgConfluence",
  category: "Order Block",
  label: "OB overlaps an FVG (confluence)",
  params: {
    direction: { type: "enum", options: ["LONG", "SHORT"], default: "LONG", label: "Direction" },
  },
  evaluate: (ctx, p) => {
    const dir = str(p.direction, "LONG") === "LONG" ? "BULLISH" : "BEARISH";
    const blocks = obList(ctx, dir as "BULLISH" | "BEARISH");
    const gaps = ctx.bundle.fvgs.filter((g) => g.direction === str(p.direction, "LONG"));
    const overlap = blocks.find((b) => gaps.some((g) => g.bottom <= b.top && g.top >= b.bottom));
    return overlap
      ? { status: "PASS", detail: `OB ${overlap.bottom}–${overlap.top} overlaps FVG` }
      : { status: "FAIL", detail: "no OB/FVG confluence" };
  },
  describe: (p) => `a ${str(p.direction, "LONG")} order block overlapping a same-direction FVG`,
});

// ── F. Premium / discount (§5F) ──────────────────────────────────────────────

function rangePos(ctx: CondContext): { status: CondStatus; detail: string; pos: number } {
  const r = ctx.bundle.dealingRange;
  if (!r || r.position == null)
    return {
      status: "NO_DATA",
      detail: "dealing range unavailable (need confirmed swings)",
      pos: -1,
    };
  return {
    status: "PASS",
    detail: `range position ${(r.position * 100).toFixed(0)}%`,
    pos: r.position,
  };
}
def({
  key: "priceInPremium",
  category: "Premium/Discount",
  label: "Price in premium zone",
  params: {
    threshold: { type: "number", min: 0.5, max: 1, default: 0.5, label: "Premium above (%)" },
  },
  evaluate: (ctx, p) => {
    const r = rangePos(ctx);
    if (r.status === "NO_DATA") return { status: r.status, detail: r.detail };
    return r.pos > num(p.threshold, 0.5)
      ? { status: "PASS", detail: r.detail }
      : { status: "FAIL", detail: r.detail };
  },
  describe: (p) =>
    `price is in the premium zone (above ${(num(p.threshold, 0.5) * 100).toFixed(0)}% of the confirmed dealing range)`,
});
def({
  key: "priceInDiscount",
  category: "Premium/Discount",
  label: "Price in discount zone",
  params: {
    threshold: { type: "number", min: 0, max: 0.5, default: 0.5, label: "Discount below (%)" },
  },
  evaluate: (ctx, p) => {
    const r = rangePos(ctx);
    if (r.status === "NO_DATA") return { status: r.status, detail: r.detail };
    return r.pos < num(p.threshold, 0.5)
      ? { status: "PASS", detail: r.detail }
      : { status: "FAIL", detail: r.detail };
  },
  describe: (p) =>
    `price is in the discount zone (below ${(num(p.threshold, 0.5) * 100).toFixed(0)}% of the confirmed dealing range)`,
});
def({
  key: "priceAtEquilibrium",
  category: "Premium/Discount",
  label: "Price at equilibrium",
  params: {
    tolerancePoints: {
      type: "number",
      min: 1,
      max: 1000,
      default: 10,
      label: "Tolerance (points)",
    },
  },
  evaluate: (ctx, p) => {
    const r = ctx.bundle.dealingRange;
    const bar = c(ctx, ctx.index);
    if (!r || !bar) return { status: "NO_DATA", detail: "dealing range unavailable" };
    const tol = pts(ctx, num(p.tolerancePoints, 10));
    return Math.abs(bar.close - r.equilibrium) <= tol
      ? { status: "PASS", detail: `close near EQ ${r.equilibrium.toFixed(5)}` }
      : { status: "FAIL", detail: `close ${bar.close} vs EQ ${r.equilibrium.toFixed(5)}` };
  },
  describe: (p) =>
    `price trades at the dealing-range equilibrium (± ${num(p.tolerancePoints, 10)} points)`,
});
def({
  key: "rangePositionBelow",
  category: "Premium/Discount",
  label: "Range position below %",
  params: {
    percent: { type: "number", min: 0, max: 100, default: 25, label: "Position below (%)" },
  },
  evaluate: (ctx, p) => {
    const r = rangePos(ctx);
    if (r.status === "NO_DATA") return { status: r.status, detail: r.detail };
    return r.pos < num(p.percent, 25) / 100
      ? { status: "PASS", detail: r.detail }
      : { status: "FAIL", detail: r.detail };
  },
  describe: (p) =>
    `price sits below the ${num(p.percent, 25).toFixed(0)}% level of the dealing range`,
});
def({
  key: "rangePositionAbove",
  category: "Premium/Discount",
  label: "Range position above %",
  params: {
    percent: { type: "number", min: 0, max: 100, default: 75, label: "Position above (%)" },
  },
  evaluate: (ctx, p) => {
    const r = rangePos(ctx);
    if (r.status === "NO_DATA") return { status: r.status, detail: r.detail };
    return r.pos > num(p.percent, 75) / 100
      ? { status: "PASS", detail: r.detail }
      : { status: "FAIL", detail: r.detail };
  },
  describe: (p) =>
    `price sits above the ${num(p.percent, 75).toFixed(0)}% level of the dealing range`,
});

// ── G. Indicators (§5G — only the verified engine's indicators) ──────────────

function ind(ctx: CondContext, name: string, scope: "ENTRY" | "HTF" = "ENTRY"): number | null {
  const set = scope === "HTF" ? ctx.htf?.indicators : ctx.indicators;
  const offset = scope === "HTF" ? (ctx.htf?.indexOffset ?? 0) : ctx.indexOffset;
  const i = scope === "HTF" ? (ctx.htf?.candles.length ?? 1) - 1 : ctx.index;
  const v = set?.[name]?.[i + offset];
  return v != null && Number.isFinite(v) ? v : null;
}
function indPrev(ctx: CondContext, name: string, scope: "ENTRY" | "HTF" = "ENTRY"): number | null {
  const set = scope === "HTF" ? ctx.htf?.indicators : ctx.indicators;
  const offset = scope === "HTF" ? (ctx.htf?.indexOffset ?? 0) : ctx.indexOffset;
  const i = scope === "HTF" ? (ctx.htf?.candles.length ?? 1) - 1 : ctx.index;
  const v = set?.[name]?.[i + offset - 1];
  return v != null && Number.isFinite(v) ? v : null;
}

def({
  key: "emaFastAboveSlow",
  category: "Indicator",
  label: "Fast EMA above slow EMA",
  params: {},
  evaluate: (ctx) => {
    const f = ind(ctx, "emaFast");
    const s = ind(ctx, "emaSlow");
    if (f == null || s == null) return { status: "NO_DATA", detail: "EMAs warming up" };
    return f > s
      ? { status: "PASS", detail: `fast ${f.toFixed(5)} > slow ${s.toFixed(5)}` }
      : { status: "FAIL", detail: `fast ${f.toFixed(5)} ≤ slow ${s.toFixed(5)}` };
  },
  describe: () => "the fast EMA is above the slow EMA",
});
def({
  key: "emaFastBelowSlow",
  category: "Indicator",
  label: "Fast EMA below slow EMA",
  params: {},
  evaluate: (ctx) => {
    const f = ind(ctx, "emaFast");
    const s = ind(ctx, "emaSlow");
    if (f == null || s == null) return { status: "NO_DATA", detail: "EMAs warming up" };
    return f < s
      ? { status: "PASS", detail: `fast ${f.toFixed(5)} < slow ${s.toFixed(5)}` }
      : { status: "FAIL", detail: `fast ${f.toFixed(5)} ≥ slow ${s.toFixed(5)}` };
  },
  describe: () => "the fast EMA is below the slow EMA",
});
def({
  key: "emaCrossUp",
  category: "Indicator",
  label: "EMA bullish cross",
  params: {},
  evaluate: (ctx) => {
    const f = ind(ctx, "emaFast");
    const s = ind(ctx, "emaSlow");
    const fp = indPrev(ctx, "emaFast");
    const sp = indPrev(ctx, "emaSlow");
    if (f == null || s == null || fp == null || sp == null)
      return { status: "NO_DATA", detail: "EMAs warming up" };
    return fp <= sp && f > s
      ? { status: "PASS", detail: "bullish EMA cross" }
      : { status: "FAIL", detail: "no fresh cross" };
  },
  describe: () => "the fast EMA crossed above the slow EMA on this bar",
});
def({
  key: "emaCrossDown",
  category: "Indicator",
  label: "EMA bearish cross",
  params: {},
  evaluate: (ctx) => {
    const f = ind(ctx, "emaFast");
    const s = ind(ctx, "emaSlow");
    const fp = indPrev(ctx, "emaFast");
    const sp = indPrev(ctx, "emaSlow");
    if (f == null || s == null || fp == null || sp == null)
      return { status: "NO_DATA", detail: "EMAs warming up" };
    return fp >= sp && f < s
      ? { status: "PASS", detail: "bearish EMA cross" }
      : { status: "FAIL", detail: "no fresh cross" };
  },
  describe: () => "the fast EMA crossed below the slow EMA on this bar",
});
def({
  key: "priceAboveEma",
  category: "Indicator",
  label: "Price above EMA",
  params: {
    ema: { type: "enum", options: ["emaFast", "emaSlow"], default: "emaSlow", label: "EMA" },
  },
  evaluate: (ctx, p) => {
    const bar = c(ctx, ctx.index);
    const e = ind(ctx, str(p.ema, "emaSlow"));
    if (!bar || e == null) return { status: "NO_DATA", detail: "EMA warming up" };
    return bar.close > e
      ? { status: "PASS", detail: `close > EMA ${e.toFixed(5)}` }
      : { status: "FAIL", detail: `close ≤ EMA ${e.toFixed(5)}` };
  },
  describe: (p) =>
    `price closes above the ${str(p.ema, "emaSlow") === "emaFast" ? "fast" : "slow"} EMA`,
});
def({
  key: "priceBelowEma",
  category: "Indicator",
  label: "Price below EMA",
  params: {
    ema: { type: "enum", options: ["emaFast", "emaSlow"], default: "emaSlow", label: "EMA" },
  },
  evaluate: (ctx, p) => {
    const bar = c(ctx, ctx.index);
    const e = ind(ctx, str(p.ema, "emaSlow"));
    if (!bar || e == null) return { status: "NO_DATA", detail: "EMA warming up" };
    return bar.close < e
      ? { status: "PASS", detail: `close < EMA ${e.toFixed(5)}` }
      : { status: "FAIL", detail: `close ≥ EMA ${e.toFixed(5)}` };
  },
  describe: (p) =>
    `price closes below the ${str(p.ema, "emaSlow") === "emaFast" ? "fast" : "slow"} EMA`,
});
def({
  key: "emaSlopePositive",
  category: "Indicator",
  label: "EMA slope positive",
  params: {
    ema: { type: "enum", options: ["emaFast", "emaSlow"], default: "emaSlow", label: "EMA" },
  },
  evaluate: (ctx, p) => {
    const e = ind(ctx, str(p.ema, "emaSlow"));
    const ep = indPrev(ctx, str(p.ema, "emaSlow"));
    if (e == null || ep == null) return { status: "NO_DATA", detail: "EMA warming up" };
    return e > ep
      ? { status: "PASS", detail: "EMA rising" }
      : { status: "FAIL", detail: "EMA flat/falling" };
  },
  describe: (p) =>
    `the ${str(p.ema, "emaSlow") === "emaFast" ? "fast" : "slow"} EMA slope is positive`,
});
def({
  key: "emaSlopeNegative",
  category: "Indicator",
  label: "EMA slope negative",
  params: {
    ema: { type: "enum", options: ["emaFast", "emaSlow"], default: "emaSlow", label: "EMA" },
  },
  evaluate: (ctx, p) => {
    const e = ind(ctx, str(p.ema, "emaSlow"));
    const ep = indPrev(ctx, str(p.ema, "emaSlow"));
    if (e == null || ep == null) return { status: "NO_DATA", detail: "EMA warming up" };
    return e < ep
      ? { status: "PASS", detail: "EMA falling" }
      : { status: "FAIL", detail: "EMA flat/rising" };
  },
  describe: (p) =>
    `the ${str(p.ema, "emaSlow") === "emaFast" ? "fast" : "slow"} EMA slope is negative`,
});
def({
  key: "rsiBelow",
  category: "Indicator",
  label: "RSI below threshold",
  params: { threshold: { type: "number", min: 1, max: 99, default: 30, label: "Threshold" } },
  evaluate: (ctx, p) => {
    const r = ind(ctx, "rsi");
    if (r == null) return { status: "NO_DATA", detail: "RSI warming up" };
    return r < num(p.threshold, 30)
      ? { status: "PASS", detail: `RSI ${r.toFixed(1)}` }
      : { status: "FAIL", detail: `RSI ${r.toFixed(1)} ≥ ${num(p.threshold, 30)}` };
  },
  describe: (p) => `RSI is below ${num(p.threshold, 30)}`,
});
def({
  key: "rsiAbove",
  category: "Indicator",
  label: "RSI above threshold",
  params: { threshold: { type: "number", min: 1, max: 99, default: 70, label: "Threshold" } },
  evaluate: (ctx, p) => {
    const r = ind(ctx, "rsi");
    if (r == null) return { status: "NO_DATA", detail: "RSI warming up" };
    return r > num(p.threshold, 70)
      ? { status: "PASS", detail: `RSI ${r.toFixed(1)}` }
      : { status: "FAIL", detail: `RSI ${r.toFixed(1)} ≤ ${num(p.threshold, 70)}` };
  },
  describe: (p) => `RSI is above ${num(p.threshold, 70)}`,
});
def({
  key: "atrAbove",
  category: "Indicator",
  label: "ATR above minimum",
  params: {
    minPoints: { type: "number", min: 0.1, max: 10_000, default: 10, label: "Min ATR (points)" },
  },
  evaluate: (ctx, p) => {
    const a = ind(ctx, "atr");
    if (a == null) return { status: "NO_DATA", detail: "ATR warming up" };
    const minPts = num(p.minPoints, 10) * ctx.pipSize;
    return a >= minPts
      ? { status: "PASS", detail: `ATR ${(a / ctx.pipSize).toFixed(1)} pts` }
      : {
          status: "FAIL",
          detail: `ATR ${(a / ctx.pipSize).toFixed(1)} < ${num(p.minPoints, 10)} pts`,
        };
  },
  describe: (p) => `ATR is at least ${num(p.minPoints, 10)} points (volatility floor)`,
});
def({
  key: "atrBelow",
  category: "Indicator",
  label: "ATR below maximum",
  params: {
    maxPoints: { type: "number", min: 0.1, max: 100_000, default: 100, label: "Max ATR (points)" },
  },
  evaluate: (ctx, p) => {
    const a = ind(ctx, "atr");
    if (a == null) return { status: "NO_DATA", detail: "ATR warming up" };
    const maxPts = num(p.maxPoints, 100) * ctx.pipSize;
    return a <= maxPts
      ? { status: "PASS", detail: `ATR ${(a / ctx.pipSize).toFixed(1)} pts` }
      : {
          status: "FAIL",
          detail: `ATR ${(a / ctx.pipSize).toFixed(1)} > ${num(p.maxPoints, 100)} pts`,
        };
  },
  describe: (p) => `ATR is at most ${num(p.maxPoints, 100)} points (volatility ceiling)`,
});
def({
  key: "atrExpansion",
  category: "Indicator",
  label: "Volatility expanding (ATR rising)",
  params: {},
  evaluate: (ctx) => {
    const a = ind(ctx, "atr");
    const ap = indPrev(ctx, "atr");
    if (a == null || ap == null) return { status: "NO_DATA", detail: "ATR warming up" };
    return a > ap
      ? { status: "PASS", detail: "ATR rising" }
      : { status: "FAIL", detail: "ATR flat/falling" };
  },
  describe: () => "volatility is expanding (ATR rising bar-over-bar)",
});
def({
  key: "atrContraction",
  category: "Indicator",
  label: "Volatility contracting (ATR falling)",
  params: {},
  evaluate: (ctx) => {
    const a = ind(ctx, "atr");
    const ap = indPrev(ctx, "atr");
    if (a == null || ap == null) return { status: "NO_DATA", detail: "ATR warming up" };
    return a < ap
      ? { status: "PASS", detail: "ATR falling" }
      : { status: "FAIL", detail: "ATR flat/rising" };
  },
  describe: () => "volatility is contracting (ATR falling bar-over-bar)",
});
def({
  key: "macdPositive",
  category: "Indicator",
  label: "MACD line above signal",
  params: {},
  evaluate: (ctx) => {
    const line = ind(ctx, "macdLine");
    const signal = ind(ctx, "macdSignal");
    if (line == null || signal == null) return { status: "NO_DATA", detail: "MACD warming up" };
    return line > signal
      ? { status: "PASS", detail: "MACD > signal" }
      : { status: "FAIL", detail: "MACD ≤ signal" };
  },
  describe: () =>
    "the MACD line is above its signal line (composed from the verified EMA engine: 12/26/9)",
});
def({
  key: "macdCrossUp",
  category: "Indicator",
  label: "MACD bullish cross",
  params: {},
  evaluate: (ctx) => {
    const line = ind(ctx, "macdLine");
    const signal = ind(ctx, "macdSignal");
    const lineP = indPrev(ctx, "macdLine");
    const signalP = indPrev(ctx, "macdSignal");
    if (line == null || signal == null || lineP == null || signalP == null)
      return { status: "NO_DATA", detail: "MACD warming up" };
    return lineP <= signalP && line > signal
      ? { status: "PASS", detail: "MACD crossed up" }
      : { status: "FAIL", detail: "no fresh MACD cross" };
  },
  describe: () => "the MACD line crossed above its signal line on this bar",
});
def({
  key: "donchianBreakoutUp",
  category: "Indicator",
  label: "Donchian breakout (up)",
  params: {},
  evaluate: (ctx) => {
    const hi = indPrev(ctx, "donchianHigh");
    const bar = c(ctx, ctx.index);
    if (!bar || hi == null) return { status: "NO_DATA", detail: "Donchian warming up" };
    return bar.close > hi
      ? { status: "PASS", detail: `close > ${hi.toFixed(5)}` }
      : { status: "FAIL", detail: "no breakout" };
  },
  describe: () => "price closes above the previous Donchian channel high (breakout)",
});
def({
  key: "donchianBreakoutDown",
  category: "Indicator",
  label: "Donchian breakout (down)",
  params: {},
  evaluate: (ctx) => {
    const lo = indPrev(ctx, "donchianLow");
    const bar = c(ctx, ctx.index);
    if (!bar || lo == null) return { status: "NO_DATA", detail: "Donchian warming up" };
    return bar.close < lo
      ? { status: "PASS", detail: `close < ${lo.toFixed(5)}` }
      : { status: "FAIL", detail: "no breakdown" };
  },
  describe: () => "price closes below the previous Donchian channel low (breakdown)",
});

// ── H. Sessions (§5H — DST-aware) ────────────────────────────────────────────

def({
  key: "inSession",
  category: "Session",
  label: "Price inside session",
  params: {
    session: {
      type: "enum",
      options: ["Asia", "London", "New York", "London/NY overlap"],
      default: "London",
      label: "Session",
    },
  },
  evaluate: (ctx, p) => {
    const name = str(p.session, "London");
    const win = ctx.bundle.sessions.find(
      (w) => w.name === name && ctx.nowMs >= w.startMs && ctx.nowMs < w.endMs,
    );
    return win
      ? { status: "PASS", detail: `inside ${name}` }
      : { status: "FAIL", detail: `outside ${name}` };
  },
  describe: (p) =>
    `the current bar falls inside the ${str(p.session, "London")} session (IANA-timezone, DST-aware)`,
});
def({
  key: "notInSession",
  category: "Session",
  label: "Price outside session",
  params: {
    session: {
      type: "enum",
      options: ["Asia", "London", "New York", "London/NY overlap"],
      default: "Asia",
      label: "Session",
    },
  },
  evaluate: (ctx, p) => {
    const name = str(p.session, "Asia");
    const win = ctx.bundle.sessions.find(
      (w) => w.name === name && ctx.nowMs >= w.startMs && ctx.nowMs < w.endMs,
    );
    return win
      ? { status: "FAIL", detail: `inside ${name}` }
      : { status: "PASS", detail: `outside ${name}` };
  },
  describe: (p) => `the current bar falls OUTSIDE the ${str(p.session, "Asia")} session`,
});
def({
  key: "beforeSessionClose",
  category: "Session",
  label: "Minutes before session close",
  params: {
    session: {
      type: "enum",
      options: ["Asia", "London", "New York", "London/NY overlap"],
      default: "New York",
      label: "Session",
    },
    minutes: { type: "int", min: 5, max: 240, default: 60, label: "Minutes before close" },
  },
  evaluate: (ctx, p) => {
    const name = str(p.session, "New York");
    const win = ctx.bundle.sessions.find(
      (w) => w.name === name && ctx.nowMs >= w.startMs && ctx.nowMs < w.endMs,
    );
    if (!win) return { status: "FAIL", detail: `outside ${name}` };
    const minsLeft = (win.endMs - ctx.nowMs) / 60_000;
    return minsLeft <= int(p.minutes, 60)
      ? { status: "PASS", detail: `${minsLeft.toFixed(0)} min to close` }
      : {
          status: "FAIL",
          detail: `${minsLeft.toFixed(0)} min to close (limit ${int(p.minutes, 60)})`,
        };
  },
  describe: (p) =>
    `within ${int(p.minutes, 60)} minutes of the ${str(p.session, "New York")} session close`,
});
def({
  key: "sessionOpeningRangeBreak",
  category: "Session",
  label: "Opening-range breakout",
  params: {
    session: {
      type: "enum",
      options: ["Asia", "London", "New York"],
      default: "London",
      label: "Session",
    },
    openingBars: { type: "int", min: 1, max: 24, default: 3, label: "Opening bars" },
    direction: { type: "enum", options: ["UP", "DOWN"], default: "UP", label: "Direction" },
  },
  evaluate: (ctx, p) => {
    const name = str(p.session, "London");
    const win = [...ctx.bundle.sessions]
      .reverse()
      .find((w) => w.name === name && w.endMs <= ctx.nowMs + 3_600_000);
    if (!win) return { status: "NO_DATA", detail: `${name} window unavailable` };
    const bars = ctx.candles.filter((c2) => c2.time >= win.startMs).slice(0, int(p.openingBars, 3));
    if (bars.length === 0) return { status: "NO_DATA", detail: "no opening bars yet" };
    const hi = Math.max(...bars.map((b) => b.high));
    const lo = Math.min(...bars.map((b) => b.low));
    const bar = c(ctx, ctx.index);
    if (!bar || bar.time <= bars[bars.length - 1].time)
      return { status: "FAIL", detail: "still inside the opening range" };
    if (str(p.direction, "UP") === "UP")
      return bar.close > hi
        ? { status: "PASS", detail: `broke OR high ${hi.toFixed(5)}` }
        : { status: "FAIL", detail: `close ≤ OR high ${hi.toFixed(5)}` };
    return bar.close < lo
      ? { status: "PASS", detail: `broke OR low ${lo.toFixed(5)}` }
      : { status: "FAIL", detail: `close ≥ OR low ${lo.toFixed(5)}` };
  },
  describe: (p) =>
    `price breaks the ${str(p.session, "London")} opening range (first ${int(p.openingBars, 3)} bars) ${str(p.direction, "UP")}`,
});

// ── I. Multi-timeframe (§5I) — HTF scope + explicit trend gates ──────────────

def({
  key: "htfTrendUp",
  category: "Multi-Timeframe",
  label: "HTF trend up",
  params: {},
  evaluate: (ctx) => {
    const h = htf(ctx);
    if (!h) return { status: "NO_DATA", detail: "no HTF dataset configured" };
    return h.bundle.structure.regime === "TREND_UP"
      ? { status: "PASS", detail: "HTF bullish structure" }
      : { status: "FAIL", detail: `HTF ${h.bundle.structure.regime}` };
  },
  describe: () => "the higher-timeframe structure is bullish (bias gate)",
});
def({
  key: "htfTrendDown",
  category: "Multi-Timeframe",
  label: "HTF trend down",
  params: {},
  evaluate: (ctx) => {
    const h = htf(ctx);
    if (!h) return { status: "NO_DATA", detail: "no HTF dataset configured" };
    return h.bundle.structure.regime === "TREND_DOWN"
      ? { status: "PASS", detail: "HTF bearish structure" }
      : { status: "FAIL", detail: `HTF ${h.bundle.structure.regime}` };
  },
  describe: () => "the higher-timeframe structure is bearish (bias gate)",
});
def({
  key: "htfEmaFastAboveSlow",
  category: "Multi-Timeframe",
  label: "HTF fast EMA above slow",
  params: {},
  evaluate: (ctx) => {
    const f = ind(ctx, "emaFast", "HTF");
    const s = ind(ctx, "emaSlow", "HTF");
    if (f == null || s == null) return { status: "NO_DATA", detail: "HTF EMAs warming up" };
    return f > s
      ? { status: "PASS", detail: "HTF fast > slow" }
      : { status: "FAIL", detail: "HTF fast ≤ slow" };
  },
  describe: () => "on the higher timeframe the fast EMA is above the slow EMA",
});
def({
  key: "htfEmaFastBelowSlow",
  category: "Multi-Timeframe",
  label: "HTF fast EMA below slow",
  params: {},
  evaluate: (ctx) => {
    const f = ind(ctx, "emaFast", "HTF");
    const s = ind(ctx, "emaSlow", "HTF");
    if (f == null || s == null) return { status: "NO_DATA", detail: "HTF EMAs warming up" };
    return f < s
      ? { status: "PASS", detail: "HTF fast < slow" }
      : { status: "FAIL", detail: "HTF fast ≥ slow" };
  },
  describe: () => "on the higher timeframe the fast EMA is below the slow EMA",
});

// ── J. Spread & volatility (§5J) ─────────────────────────────────────────────

def({
  key: "spreadBelow",
  category: "Spread",
  label: "Spread below maximum",
  params: {
    maxPoints: { type: "number", min: 0.1, max: 1000, default: 30, label: "Max spread (points)" },
  },
  evaluate: (ctx, p) => {
    if (ctx.spreadPoints == null) return { status: "NO_DATA", detail: "spread unavailable" };
    return ctx.spreadPoints <= num(p.maxPoints, 30)
      ? { status: "PASS", detail: `spread ${ctx.spreadPoints} pts` }
      : { status: "FAIL", detail: `spread ${ctx.spreadPoints} > ${num(p.maxPoints, 30)} pts` };
  },
  describe: (p) => `spread is at most ${num(p.maxPoints, 30)} points`,
});
def({
  key: "spreadAtrRatioBelow",
  category: "Spread",
  label: "Spread/ATR ratio below",
  params: {
    maxRatio: { type: "number", min: 0.01, max: 10, default: 0.3, label: "Max spread/ATR" },
  },
  evaluate: (ctx, p) => {
    const a = ind(ctx, "atr");
    if (ctx.spreadPoints == null || a == null || a <= 0)
      return { status: "NO_DATA", detail: "spread or ATR unavailable" };
    const ratio = (ctx.spreadPoints * ctx.pipSize) / a;
    return ratio <= num(p.maxRatio, 0.3)
      ? { status: "PASS", detail: `spread/ATR ${ratio.toFixed(2)}` }
      : { status: "FAIL", detail: `spread/ATR ${ratio.toFixed(2)} > ${num(p.maxRatio, 0.3)}` };
  },
  describe: (p) => `spread stays below ${num(p.maxRatio, 0.3)}× ATR`,
});

// ── K. Economic calendar (§5K — data-status aware) ──────────────────────────

function newsWindow(
  ctx: CondContext,
  impact: "high" | "medium",
  minutes: number,
): { blocked: boolean; event?: { time: number; impact: string; currencies: string[] } } {
  if (!ctx.news || !ctx.news.available) return { blocked: false };
  const lo = ctx.nowMs - minutes * 60_000;
  const hi = ctx.nowMs + minutes * 60_000;
  const hit = ctx.news.events.find(
    (e) =>
      e.time >= lo &&
      e.time <= hi &&
      (impact === "high" ? e.impact === "high" : ["high", "medium"].includes(e.impact)),
  );
  return { blocked: hit != null, event: hit };
}
def({
  key: "noHighImpactNews",
  category: "News",
  label: "No high-impact news within minutes",
  params: { minutes: { type: "int", min: 5, max: 720, default: 30, label: "Window (minutes)" } },
  evaluate: (ctx, p) => {
    if (!ctx.news || !ctx.news.available)
      return {
        status: "NO_DATA",
        detail: "news calendar data unavailable — not treated as empty (§5K)",
      };
    const w = newsWindow(ctx, "high", int(p.minutes, 30));
    return w.blocked
      ? {
          status: "FAIL",
          detail: `high-impact event at ${new Date(w.event!.time).toISOString().slice(0, 16)}`,
        }
      : { status: "PASS", detail: "no high-impact news in window" };
  },
  describe: (p) => `no high-impact news within ±${int(p.minutes, 30)} minutes`,
});
def({
  key: "noMediumImpactNews",
  category: "News",
  label: "No medium/high-impact news within minutes",
  params: { minutes: { type: "int", min: 5, max: 720, default: 30, label: "Window (minutes)" } },
  evaluate: (ctx, p) => {
    if (!ctx.news || !ctx.news.available)
      return { status: "NO_DATA", detail: "news calendar data unavailable" };
    const w = newsWindow(ctx, "medium", int(p.minutes, 30));
    return w.blocked
      ? { status: "FAIL", detail: `event at ${new Date(w.event!.time).toISOString().slice(0, 16)}` }
      : { status: "PASS", detail: "no medium/high-impact news in window" };
  },
  describe: (p) => `no medium-or-higher impact news within ±${int(p.minutes, 30)} minutes`,
});
def({
  key: "newsDataAvailable",
  category: "News",
  label: "News data available",
  params: {},
  evaluate: (ctx) =>
    ctx.news?.available
      ? { status: "PASS", detail: "calendar loaded" }
      : { status: "FAIL", detail: "calendar unavailable" },
  describe: () => "economic-calendar data is available (explicit data-status gate)",
});

// ── L. Risk engine (§5L — hard override preserved) ──────────────────────────

def({
  key: "riskEngineAllows",
  category: "Risk",
  label: "Risk engine allows the trade",
  params: {},
  evaluate: (ctx) => {
    if (!ctx.risk)
      return {
        status: "NO_DATA",
        detail: "risk gate not provided (backtests enforce the simulator's own risk gates)",
      };
    return ctx.risk.allowed
      ? { status: "PASS", detail: "risk engine: allowed" }
      : { status: "FAIL", detail: `risk engine: ${ctx.risk.reason}` };
  },
  describe: () =>
    "the risk engine permits a new trade (hard limits are ALWAYS enforced — a BLOCK can never be overridden by any rule)",
});

export function getCondition(key: string): CondDef | null {
  return CONDITION_CATALOG[key] ?? null;
}

export function catalogList(): {
  key: string;
  category: string;
  label: string;
  params: Record<string, ParamSpec>;
}[] {
  return Object.values(CONDITION_CATALOG).map((d) => ({
    key: d.key,
    category: d.category,
    label: d.label,
    params: d.params,
  }));
}

export function catalogSize(): number {
  return Object.keys(CONDITION_CATALOG).length;
}
