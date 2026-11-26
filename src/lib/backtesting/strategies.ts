/**
 * Phase 11 — Strategy framework & built-in strategies (spec §7).
 *
 * Strategies are PURE functions of the context the ENGINE gives them: they
 * receive ONLY candles up to the current bar (no look-ahead is possible by
 * construction) and return structured decisions validated by the execution and
 * risk engines. Every rule below is deterministic and documented — these are
 * ENGINEERING EXAMPLES, not claims of profitable edge.
 *
 * Custom strategies: implement StrategyDefinition and register — no DB/UI/broker
 * coupling, no user-submitted code execution (§19).
 */
import { z } from "zod";
import type { StrategyContext, StrategyDecision, StrategyDefinition } from "./types";
import { atr as atrCalc, donchianHigh, donchianLow, ema, rsi } from "./indicators";

const num = (v: unknown, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;

/** Shared helper: ATR-based protective levels. */
function atrLevels(
  ctx: StrategyContext,
  slAtrMult: number,
  rr: number,
  minPips: number,
): { sl: number; tp: number } | null {
  const atrArr = ctx.indicators.atr;
  const a = atrArr?.[ctx.index];
  if (a == null || a <= 0) return null;
  const price = ctx.candles[ctx.index].close;
  const slDist = Math.max(a * slAtrMult, minPips * ctx.instrument.pipSize);
  return { sl: slDist, tp: slDist * rr };
}

// ─── 1. Moving Average Trend (EMA cross + trend filter) ─────────────────────

const maTrendSchema = z.object({
  fastPeriod: z.number().int().min(2).max(200).default(12),
  slowPeriod: z.number().int().min(3).max(400).default(30),
  rsiPeriod: z.number().int().min(2).max(100).default(14),
  rsiFilter: z.boolean().default(true),
  slAtrMult: z.number().min(0.1).max(10).default(1.5),
  takeProfitRr: z.number().min(0.5).max(20).default(2),
  minStopPips: z.number().min(0.5).max(100).default(5),
});

export const maTrendStrategy: StrategyDefinition = {
  key: "ma-trend",
  name: "Moving Average Trend",
  description:
    "Long when EMA(fast) crosses above EMA(slow) (short on cross below), optionally gated by RSI momentum; SL = ATR×mult, TP = SL×RR.",
  version: "1.0.0",
  paramsSchema: maTrendSchema,
  indicators: ["emaFast", "emaSlow", "rsi", "atr"],
  defaultParams: maTrendSchema.parse({}),
  decide(ctx: StrategyContext): StrategyDecision {
    const p = maTrendSchema.parse(ctx.params);
    if (ctx.openPositions.length > 0)
      return { action: "NO_ACTION", reason: "position already open" };
    const fast = ctx.indicators.emaFast?.[ctx.index];
    const slow = ctx.indicators.emaSlow?.[ctx.index];
    const fastPrev = ctx.index > 0 ? ctx.indicators.emaFast?.[ctx.index - 1] : null;
    const slowPrev = ctx.index > 0 ? ctx.indicators.emaSlow?.[ctx.index - 1] : null;
    if (fast == null || slow == null || fastPrev == null || slowPrev == null) {
      return { action: "NO_ACTION", reason: "indicators warming up" };
    }
    const rsiV = ctx.indicators.rsi?.[ctx.index];
    const crossedUp = fastPrev <= slowPrev && fast > slow;
    const crossedDown = fastPrev >= slowPrev && fast < slow;
    const rsiOkLong = !p.rsiFilter || (rsiV != null && rsiV > 50);
    const rsiOkShort = !p.rsiFilter || (rsiV != null && rsiV < 50);
    const levels = atrLevels(ctx, p.slAtrMult, p.takeProfitRr, p.minStopPips);
    if (crossedUp && rsiOkLong && levels) {
      return {
        action: "ENTER_LONG",
        reason: `EMA${p.fastPeriod} crossed above EMA${p.slowPeriod}`,
        stopLoss: ctx.candles[ctx.index].close - levels.sl,
        takeProfit: ctx.candles[ctx.index].close + levels.tp,
        setupTag: "ema-cross-up",
      };
    }
    if (crossedDown && rsiOkShort && levels) {
      return {
        action: "ENTER_SHORT",
        reason: `EMA${p.fastPeriod} crossed below EMA${p.slowPeriod}`,
        stopLoss: ctx.candles[ctx.index].close + levels.sl,
        takeProfit: ctx.candles[ctx.index].close - levels.tp,
        setupTag: "ema-cross-down",
      };
    }
    return { action: "NO_ACTION", reason: "no cross" };
  },
};

// ─── 2. Donchian Breakout ────────────────────────────────────────────────────

const breakoutSchema = z.object({
  channelPeriod: z.number().int().min(5).max(500).default(20),
  slAtrMult: z.number().min(0.1).max(10).default(2),
  takeProfitRr: z.number().min(0.5).max(20).default(3),
  minStopPips: z.number().min(0.5).max(100).default(10),
});

export const breakoutStrategy: StrategyDefinition = {
  key: "breakout",
  name: "Donchian Channel Breakout",
  description:
    "Close above the N-bar highest high → long (close below N-bar lowest low → short). Classic trend-following entry.",
  version: "1.0.0",
  paramsSchema: breakoutSchema,
  indicators: ["donchianHigh", "donchianLow", "atr"],
  defaultParams: breakoutSchema.parse({}),
  decide(ctx: StrategyContext): StrategyDecision {
    const p = breakoutSchema.parse(ctx.params);
    if (ctx.openPositions.length > 0)
      return { action: "NO_ACTION", reason: "position already open" };
    const dHigh = ctx.indicators.donchianHigh?.[ctx.index];
    const dLow = ctx.indicators.donchianLow?.[ctx.index];
    const prevHigh = ctx.index > 0 ? ctx.indicators.donchianHigh?.[ctx.index - 1] : null;
    const prevLow = ctx.index > 0 ? ctx.indicators.donchianLow?.[ctx.index - 1] : null;
    if (dHigh == null || dLow == null || prevHigh == null || prevLow == null) {
      return { action: "NO_ACTION", reason: "channel warming up" };
    }
    const close = ctx.candles[ctx.index].close;
    const levels = atrLevels(ctx, p.slAtrMult, p.takeProfitRr, p.minStopPips);
    // Breakout = close beyond the PREVIOUS channel extreme (excludes the
    // current bar, so the breakout is a genuine new extreme).
    if (close > prevHigh && levels) {
      return {
        action: "ENTER_LONG",
        reason: `close broke ${p.channelPeriod}-bar high ${prevHigh}`,
        stopLoss: close - levels.sl,
        takeProfit: close + levels.tp,
        setupTag: "breakout-long",
      };
    }
    if (close < prevLow && levels) {
      return {
        action: "ENTER_SHORT",
        reason: `close broke ${p.channelPeriod}-bar low ${prevLow}`,
        stopLoss: close + levels.sl,
        takeProfit: close - levels.tp,
        setupTag: "breakout-short",
      };
    }
    return { action: "NO_ACTION", reason: "no breakout" };
  },
};

// ─── 3. Range Reversal (RSI extremes at range edges) ────────────────────────

const rangeSchema = z.object({
  rangePeriod: z.number().int().min(10).max(500).default(40),
  rsiPeriod: z.number().int().min(2).max(100).default(14),
  oversold: z.number().min(5).max(45).default(30),
  overbought: z.number().min(55).max(95).default(70),
  slAtrMult: z.number().min(0.1).max(10).default(1.5),
  minStopPips: z.number().min(0.5).max(100).default(5),
});

export const rangeReversalStrategy: StrategyDefinition = {
  key: "range-reversal",
  name: "Range Reversal",
  description:
    "Mean reversion: near the N-bar low with RSI oversold → long to the range midpoint; near the N-bar high with RSI overbought → short to the midpoint. SL = ATR×mult beyond the extreme.",
  version: "1.0.0",
  paramsSchema: rangeSchema,
  indicators: ["donchianHigh", "donchianLow", "rsi", "atr"],
  defaultParams: rangeSchema.parse({}),
  decide(ctx: StrategyContext): StrategyDecision {
    const p = rangeSchema.parse(ctx.params);
    if (ctx.openPositions.length > 0)
      return { action: "NO_ACTION", reason: "position already open" };
    const dHigh = ctx.indicators.donchianHigh?.[ctx.index];
    const dLow = ctx.indicators.donchianLow?.[ctx.index];
    const rsiV = ctx.indicators.rsi?.[ctx.index];
    const atrV = ctx.indicators.atr?.[ctx.index];
    if (dHigh == null || dLow == null || rsiV == null || atrV == null || atrV <= 0) {
      return { action: "NO_ACTION", reason: "indicators warming up" };
    }
    const close = ctx.candles[ctx.index].close;
    const mid = (dHigh + dLow) / 2;
    const rangeSize = dHigh - dLow;
    // Only trade when there IS a tradeable range.
    if (rangeSize <= atrV) return { action: "NO_ACTION", reason: "range too narrow" };
    const nearLow = close - dLow <= rangeSize * 0.2;
    const nearHigh = dHigh - close <= rangeSize * 0.2;
    if (nearLow && rsiV <= p.oversold) {
      const slDist = Math.max(atrV * p.slAtrMult, p.minStopPips * ctx.instrument.pipSize);
      return {
        action: "ENTER_LONG",
        reason: `near range low with RSI ${rsiV.toFixed(1)} ≤ ${p.oversold}`,
        stopLoss: close - slDist,
        takeProfit: mid,
        setupTag: "range-reversal-long",
      };
    }
    if (nearHigh && rsiV >= p.overbought) {
      const slDist = Math.max(atrV * p.slAtrMult, p.minStopPips * ctx.instrument.pipSize);
      return {
        action: "ENTER_SHORT",
        reason: `near range high with RSI ${rsiV.toFixed(1)} ≥ ${p.overbought}`,
        stopLoss: close + slDist,
        takeProfit: mid,
        setupTag: "range-reversal-short",
      };
    }
    return { action: "NO_ACTION", reason: "no range edge + RSI extreme" };
  },
};

// ─── 4. Liquidity Sweep Reversal ─────────────────────────────────────────────

const sweepSchema = z.object({
  swingStrength: z.number().int().min(1).max(10).default(2),
  maxSweepAgeBars: z.number().int().min(1).max(100).default(3),
  slAtrMult: z.number().min(0.1).max(10).default(1.5),
  takeProfitRr: z.number().min(0.5).max(20).default(2),
  minStopPips: z.number().min(0.5).max(100).default(5),
});

export const liquiditySweepStrategy: StrategyDefinition = {
  key: "liquidity-sweep",
  name: "Liquidity Sweep Reversal",
  description:
    "A wick beyond the last confirmed opposite swing that CLOSES back inside (stop hunt) → enter against the sweep. Sweep of a high → short; sweep of a low → long.",
  version: "1.0.0",
  paramsSchema: sweepSchema,
  indicators: ["atr"],
  defaultParams: sweepSchema.parse({}),
  decide(ctx: StrategyContext): StrategyDecision {
    const p = sweepSchema.parse(ctx.params);
    if (ctx.openPositions.length > 0)
      return { action: "NO_ACTION", reason: "position already open" };
    // Detect the sweep ON THIS BAR using confirmed swings (strictly past data).
    const atrArr = ctx.indicators.atr;
    const atrV = atrArr?.[ctx.index];
    if (atrV == null || atrV <= 0) return { action: "NO_ACTION", reason: "atr warming up" };
    const strength = Math.round(p.swingStrength);
    let lastConfirmedHigh: { price: number; index: number } | null = null;
    let lastConfirmedLow: { price: number; index: number } | null = null;
    for (let i = ctx.index - strength; i >= strength; i--) {
      const c = ctx.candles[i];
      let isHigh = true;
      let isLow = true;
      for (let j = i - strength; j <= i + strength && (isHigh || isLow); j++) {
        if (j === i || j < 0 || j >= ctx.candles.length) continue;
        if (ctx.candles[j].high >= c.high) isHigh = false;
        if (ctx.candles[j].low <= c.low) isLow = false;
      }
      if (isHigh && !lastConfirmedHigh) lastConfirmedHigh = { price: c.high, index: i };
      if (isLow && !lastConfirmedLow) lastConfirmedLow = { price: c.low, index: i };
      if (lastConfirmedHigh && lastConfirmedLow) break;
    }
    const cur = ctx.candles[ctx.index];
    const levels = atrLevels(ctx, p.slAtrMult, p.takeProfitRr, p.minStopPips);
    if (
      levels &&
      lastConfirmedHigh &&
      cur.high > lastConfirmedHigh.price &&
      cur.close < lastConfirmedHigh.price &&
      ctx.index - lastConfirmedHigh.index <= p.maxSweepAgeBars + strength
    ) {
      return {
        action: "ENTER_SHORT",
        reason: `swept swing high ${lastConfirmedHigh.price} then closed back inside`,
        stopLoss: cur.close + levels.sl,
        takeProfit: cur.close - levels.tp,
        setupTag: "sweep-short",
      };
    }
    if (
      levels &&
      lastConfirmedLow &&
      cur.low < lastConfirmedLow.price &&
      cur.close > lastConfirmedLow.price &&
      ctx.index - lastConfirmedLow.index <= p.maxSweepAgeBars + strength
    ) {
      return {
        action: "ENTER_LONG",
        reason: `swept swing low ${lastConfirmedLow.price} then closed back inside`,
        stopLoss: cur.close - levels.sl,
        takeProfit: cur.close + levels.tp,
        setupTag: "sweep-long",
      };
    }
    return { action: "NO_ACTION", reason: "no sweep close-back" };
  },
};

// ─── 5. MSS/BOS Confirmation ────────────────────────────────────────────────

const mssSchema = z.object({
  swingStrength: z.number().int().min(1).max(10).default(2),
  slAtrMult: z.number().min(0.1).max(10).default(1.5),
  takeProfitRr: z.number().min(0.5).max(20).default(2),
  minStopPips: z.number().min(0.5).max(100).default(5),
  maxEventAgeBars: z.number().int().min(1).max(50).default(5),
});

export const mssBosStrategy: StrategyDefinition = {
  key: "mss-bos",
  name: "MSS/BOS Confirmation",
  description:
    "Structure-continuation entry: after a BOS/MSS break, enter in the break direction on the first pullback close back toward the broken level within the age window.",
  version: "1.0.0",
  paramsSchema: mssSchema,
  indicators: ["atr"],
  defaultParams: mssSchema.parse({}),
  decide(ctx: StrategyContext): StrategyDecision {
    const p = mssSchema.parse(ctx.params);
    if (ctx.openPositions.length > 0)
      return { action: "NO_ACTION", reason: "position already open" };
    const atrV = ctx.indicators.atr?.[ctx.index];
    if (atrV == null || atrV <= 0) return { action: "NO_ACTION", reason: "atr warming up" };
    // Find the most recent structure event using ONLY candles ≤ index.
    const strength = Math.round(p.swingStrength);
    const events: { index: number; direction: "LONG" | "SHORT"; level: number }[] = [];
    let prevHigh: { price: number; index: number } | null = null;
    let prevLow: { price: number; index: number } | null = null;
    for (let i = strength; i <= ctx.index; i++) {
      const c = ctx.candles[i];
      let isHigh = true;
      let isLow = true;
      for (let j = i - strength; j <= i + strength; j++) {
        if (j === i || j < 0 || j >= ctx.candles.length) continue;
        if (ctx.candles[j].high >= c.high) isHigh = false;
        if (ctx.candles[j].low <= c.low) isLow = false;
      }
      if (isHigh) prevHigh = { price: c.high, index: i };
      if (isLow) prevLow = { price: c.low, index: i };
      if (prevHigh && c.close > prevHigh.price && i > prevHigh.index) {
        events.push({ index: i, direction: "LONG", level: prevHigh.price });
        prevHigh = null;
      } else if (prevLow && c.close < prevLow.price && i > prevLow.index) {
        events.push({ index: i, direction: "SHORT", level: prevLow.price });
        prevLow = null;
      }
    }
    const recent = events.filter(
      (e) => ctx.index - e.index <= p.maxEventAgeBars && e.index < ctx.index,
    );
    if (recent.length === 0) return { action: "NO_ACTION", reason: "no recent structure event" };
    const ev = recent[recent.length - 1];
    const close = ctx.candles[ctx.index].close;
    const levels = atrLevels(ctx, p.slAtrMult, p.takeProfitRr, p.minStopPips);
    if (!levels) return { action: "NO_ACTION", reason: "no levels" };
    // Pullback: price back near the broken level but still on the break side.
    if (ev.direction === "LONG" && close > ev.level && close - ev.level <= atrV * 1.5) {
      return {
        action: "ENTER_LONG",
        reason: `pullback toward broken high ${ev.level}`,
        stopLoss: close - levels.sl,
        takeProfit: close + levels.tp,
        setupTag: "mss-long",
      };
    }
    if (ev.direction === "SHORT" && close < ev.level && ev.level - close <= atrV * 1.5) {
      return {
        action: "ENTER_SHORT",
        reason: `pullback toward broken low ${ev.level}`,
        stopLoss: close + levels.sl,
        takeProfit: close - levels.tp,
        setupTag: "mss-short",
      };
    }
    return { action: "NO_ACTION", reason: "no pullback" };
  },
};

// ─── Registry ────────────────────────────────────────────────────────────────

export const STRATEGY_REGISTRY: Record<string, StrategyDefinition> = {
  [maTrendStrategy.key]: maTrendStrategy,
  [breakoutStrategy.key]: breakoutStrategy,
  [rangeReversalStrategy.key]: rangeReversalStrategy,
  [liquiditySweepStrategy.key]: liquiditySweepStrategy,
  [mssBosStrategy.key]: mssBosStrategy,
};

export function getStrategy(key: string): StrategyDefinition | null {
  return STRATEGY_REGISTRY[key] ?? null;
}

/**
 * Indicator precomputation by name (called ONCE per run — fast, deterministic).
 * Period-dependent indicators take their values from the strategy's parsed
 * params so precomputation always matches what decide() reads.
 */
export function computeIndicator(
  name: string,
  candles: import("./types").Candle[],
  params: Record<string, unknown> = {},
): (number | null)[] | null {
  const closes = candles.map((c) => c.close);
  switch (name) {
    case "atr":
      return atrCalc(candles, 14);
    case "rsi":
      return rsi(closes, num(params.rsiPeriod, 14));
    case "emaFast":
      return ema(closes, num(params.fastPeriod, 12));
    case "emaSlow":
      return ema(closes, num(params.slowPeriod, 30));
    case "donchianHigh":
      return donchianHigh(
        candles,
        num(params.channelPeriod, Math.max(num(params.rangePeriod, 40), 1)),
      );
    case "donchianLow":
      return donchianLow(
        candles,
        num(params.channelPeriod, Math.max(num(params.rangePeriod, 40), 1)),
      );
    // Phase 13 — MACD composed deterministically from the verified EMA
    // primitive (12/26/9 defaults) — same math everywhere it is evaluated.
    case "macdLine": {
      const fast = ema(closes, num(params.macdFast, 12));
      const slow = ema(closes, num(params.macdSlow, 26));
      return fast.map((v, i) => (v != null && slow[i] != null ? v - (slow[i] as number) : null));
    }
    case "macdSignal": {
      const fast = ema(closes, num(params.macdFast, 12));
      const slow = ema(closes, num(params.macdSlow, 26));
      const line = fast.map((v, i) =>
        v != null && slow[i] != null ? v - (slow[i] as number) : null,
      );
      return ema(line as number[], num(params.macdSignalPeriod, 9));
    }
    default:
      return null;
  }
}
