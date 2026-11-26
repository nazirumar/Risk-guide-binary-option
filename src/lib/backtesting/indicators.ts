/**
 * Phase 11 — Indicators & market-structure building blocks (spec §7).
 *
 * Pure, index-aligned arrays with `null` before enough data exists. These are
 * RESEARCH building blocks — nothing here claims an edge; every strategy using
 * them documents its exact rules (spec §7 ICT/SMC support).
 */
import type { Candle } from "./types";

// ─── Classic indicators ──────────────────────────────────────────────────────

export function sma(values: (number | null)[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  let sum = 0;
  let count = 0;
  const queue: number[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v == null) {
      // reset window on missing data
      sum = 0;
      count = 0;
      queue.length = 0;
      continue;
    }
    sum += v;
    count++;
    queue.push(v);
    if (count > period) {
      sum -= queue.shift()!;
      count--;
    }
    if (count === period) out[i] = sum / period;
  }
  return out;
}

export function ema(values: (number | null)[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  const k = 2 / (period + 1);
  let prev: number | null = null;
  let seed: number[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v == null) {
      prev = null;
      seed = [];
      continue;
    }
    if (prev === null) {
      seed.push(v);
      if (seed.length === period) {
        prev = seed.reduce((a, b) => a + b, 0) / period;
        out[i] = prev;
      }
      continue;
    }
    prev = v * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function rsi(values: (number | null)[], period = 14): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  let avgGain = 0;
  let avgLoss = 0;
  let seeded = false;
  let last: number | null = null;
  let seedGains: number[] = [];
  let seedLosses: number[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v == null) continue;
    if (last !== null) {
      const change = v - last;
      const gain = Math.max(change, 0);
      const loss = Math.max(-change, 0);
      if (!seeded) {
        seedGains.push(gain);
        seedLosses.push(loss);
        if (seedGains.length === period) {
          avgGain = seedGains.reduce((a, b) => a + b, 0) / period;
          avgLoss = seedLosses.reduce((a, b) => a + b, 0) / period;
          seeded = true;
          out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
        }
      } else {
        avgGain = (avgGain * (period - 1) + gain) / period;
        avgLoss = (avgLoss * (period - 1) + loss) / period;
        out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
      }
    }
    last = v;
  }
  return out;
}

export function trueRange(candles: Candle[], i: number): number | null {
  const c = candles[i];
  if (i === 0) return c.high - c.low;
  const prevClose = candles[i - 1].close;
  return Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));
}

export function atr(candles: Candle[], period = 14): (number | null)[] {
  const out: (number | null)[] = new Array(candles.length).fill(null);
  let sum = 0;
  let count = 0;
  let prevAtr: number | null = null;
  for (let i = 0; i < candles.length; i++) {
    const tr = trueRange(candles, i);
    if (tr == null) continue;
    if (prevAtr === null) {
      sum += tr;
      count++;
      if (count === period) {
        prevAtr = sum / period;
        out[i] = prevAtr;
      }
    } else {
      prevAtr = (prevAtr * (period - 1) + tr) / period;
      out[i] = prevAtr;
    }
  }
  return out;
}

export function highest(
  values: (number | null)[],
  period: number,
  endIndex: number,
): number | null {
  let max: number | null = null;
  for (let i = Math.max(0, endIndex - period + 1); i <= endIndex; i++) {
    const v = values[i];
    if (v == null) continue;
    if (max === null || v > max) max = v;
  }
  return max;
}

export function lowest(values: (number | null)[], period: number, endIndex: number): number | null {
  let min: number | null = null;
  for (let i = Math.max(0, endIndex - period + 1); i <= endIndex; i++) {
    const v = values[i];
    if (v == null) continue;
    if (min === null || v < min) min = v;
  }
  return min;
}

export function donchianHigh(candles: Candle[], period: number): (number | null)[] {
  const highs = candles.map((c) => c.high);
  return candles.map((_, i) => (i >= period - 1 ? highest(highs, period, i) : null));
}

export function donchianLow(candles: Candle[], period: number): (number | null)[] {
  const lows = candles.map((c) => c.low);
  return candles.map((_, i) => (i >= period - 1 ? lowest(lows, period, i) : null));
}

// ─── Swing highs / lows (fractal pivots, confirmed after `strength` bars) ────

export interface SwingPoint {
  index: number;
  time: number;
  price: number;
  kind: "HIGH" | "LOW";
}

/**
 * Confirmed swing points: bar i is a swing high when its high is the maximum
 * of [i-strength, i+strength] (the pivot is only KNOWN at i+strength — no
 * look-ahead for strategies, which only see candles ≤ current index).
 */
export function swingPoints(candles: Candle[], strength = 2): SwingPoint[] {
  const out: SwingPoint[] = [];
  for (let i = strength; i < candles.length - strength; i++) {
    let isHigh = true;
    let isLow = true;
    for (let j = i - strength; j <= i + strength; j++) {
      if (j === i) continue;
      if (candles[j].high >= candles[i].high) isHigh = false;
      if (candles[j].low <= candles[i].low) isLow = false;
    }
    if (isHigh) out.push({ index: i, time: candles[i].time, price: candles[i].high, kind: "HIGH" });
    if (isLow) out.push({ index: i, time: candles[i].time, price: candles[i].low, kind: "LOW" });
  }
  return out;
}

/** Swings CONFIRMED by bar `endIndex` (usable without look-ahead). */
export function confirmedSwings(candles: Candle[], endIndex: number, strength = 2): SwingPoint[] {
  return swingPoints(candles.slice(0, endIndex + 1), strength);
}

// ─── Market structure: BOS / MSS (CHOCH) ─────────────────────────────────────

export interface StructureEvent {
  index: number;
  kind: "BOS" | "MSS";
  direction: "LONG" | "SHORT"; // direction of the BREAK
  level: number;
}

/**
 * Walk swings: close beyond the last confirmed opposite swing = BOS (trend
 * continuation) or MSS/CHOCH (break AGAINST the prevailing structure).
 */
export function structureEvents(
  candles: Candle[],
  endIndex: number,
  strength = 2,
): StructureEvent[] {
  const events: StructureEvent[] = [];
  const swings = confirmedSwings(candles, endIndex, strength);
  let prevHigh: SwingPoint | null = null;
  let prevLow: SwingPoint | null = null;
  let bias: "LONG" | "SHORT" | null = null;
  let si = 0;
  for (let i = 0; i <= endIndex; i++) {
    while (si < swings.length && swings[si].index + strength <= i) {
      const s = swings[si];
      if (s.kind === "HIGH") prevHigh = s;
      else prevLow = s;
      si++;
    }
    const c = candles[i];
    if (prevHigh && c.close > prevHigh.price) {
      const kind = bias === "SHORT" ? "MSS" : "BOS";
      events.push({ index: i, kind, direction: "LONG", level: prevHigh.price });
      bias = "LONG";
      prevHigh = null;
    } else if (prevLow && c.close < prevLow.price) {
      const kind = bias === "LONG" ? "MSS" : "BOS";
      events.push({ index: i, kind, direction: "SHORT", level: prevLow.price });
      bias = "SHORT";
      prevLow = null;
    }
  }
  return events;
}

// ─── Liquidity sweeps ────────────────────────────────────────────────────────

export interface SweepEvent {
  index: number;
  side: "HIGH" | "LOW";
  level: number;
  /** Price closed back inside — the sweep "failed" beyond the level. */
  closedBackInside: boolean;
}

/**
 * A sweep: wick trades beyond a confirmed opposite swing but price CLOSES back
 * inside (stop-hunt signature). Direction of the implied reversal:
 * sweep of a HIGH → SHORT bias; sweep of a LOW → LONG bias.
 */
export function liquiditySweeps(candles: Candle[], endIndex: number, strength = 2): SweepEvent[] {
  const events: SweepEvent[] = [];
  const swings = confirmedSwings(candles, endIndex, strength);
  let lastHigh: SwingPoint | null = null;
  let lastLow: SwingPoint | null = null;
  let si = 0;
  for (let i = 0; i <= endIndex; i++) {
    while (si < swings.length && swings[si].index + strength <= i) {
      const s = swings[si];
      if (s.kind === "HIGH") lastHigh = s;
      else lastLow = s;
      si++;
    }
    const c = candles[i];
    if (lastHigh && c.high > lastHigh.price && c.close < lastHigh.price) {
      events.push({ index: i, side: "HIGH", level: lastHigh.price, closedBackInside: true });
    }
    if (lastLow && c.low < lastLow.price && c.close > lastLow.price) {
      events.push({ index: i, side: "LOW", level: lastLow.price, closedBackInside: true });
    }
  }
  return events;
}

// ─── FVG (fair value gap / imbalance) ────────────────────────────────────────

export interface FairValueGap {
  index: number; // middle bar of the 3-bar pattern
  top: number;
  bottom: number;
  direction: "LONG" | "SHORT"; // bullish gap (long bias) or bearish gap
}

/** Bullish FVG: bar[i-1].high < bar[i+1].low (gap between 1st high & 3rd low). */
export function fairValueGaps(candles: Candle[], endIndex: number): FairValueGap[] {
  const out: FairValueGap[] = [];
  for (let i = 1; i <= endIndex - 1; i++) {
    const a = candles[i - 1];
    const c = candles[i + 1];
    if (c.low > a.high) out.push({ index: i, top: c.low, bottom: a.high, direction: "LONG" });
    if (c.high < a.low) out.push({ index: i, top: a.low, bottom: c.high, direction: "SHORT" });
  }
  return out;
}

// ─── Order blocks ────────────────────────────────────────────────────────────

export interface OrderBlock {
  index: number;
  kind: "BULLISH" | "BEARISH";
  top: number;
  bottom: number;
}

/**
 * Last opposite-color candle before a strong move that breaks structure:
 * bullish OB = last down candle before an up impulse (its low–high range);
 * bearish OB = last up candle before a down impulse.
 */
export function orderBlocks(candles: Candle[], endIndex: number, strength = 2): OrderBlock[] {
  const out: OrderBlock[] = [];
  const events = structureEvents(candles, endIndex, strength);
  for (const ev of events) {
    for (let i = ev.index - 1; i >= Math.max(0, ev.index - 10); i--) {
      const c = candles[i];
      const bullish = c.close >= c.open;
      if (ev.direction === "LONG" && !bullish) {
        out.push({ index: i, kind: "BULLISH", top: Math.max(c.open, c.close), bottom: c.low });
        break;
      }
      if (ev.direction === "SHORT" && bullish) {
        out.push({ index: i, kind: "BEARISH", top: c.high, bottom: Math.min(c.open, c.close) });
        break;
      }
    }
  }
  return out;
}

// ─── Premium / discount (dealing range equilibrium) ──────────────────────────

export function premiumDiscount(
  candles: Candle[],
  endIndex: number,
  lookback: number,
): {
  high: number;
  low: number;
  equilibrium: number;
  state: "PREMIUM" | "DISCOUNT" | "EQUILIBRIUM";
} | null {
  const high = highest(
    candles.map((c) => c.high),
    lookback,
    endIndex,
  );
  const low = lowest(
    candles.map((c) => c.low),
    lookback,
    endIndex,
  );
  if (high == null || low == null || high <= low) return null;
  const equilibrium = (high + low) / 2;
  const close = candles[endIndex].close;
  const band = (high - low) * 0.02;
  const state =
    close > equilibrium + band
      ? "PREMIUM"
      : close < equilibrium - band
        ? "DISCOUNT"
        : "EQUILIBRIUM";
  return { high, low, equilibrium, state };
}

// ─── Session highs/lows (UTC day session) ────────────────────────────────────

export function sessionHighLow(
  candles: Candle[],
  endIndex: number,
  startHourUtc: number,
  endHourUtc: number,
): { high: number; low: number } | null {
  let high: number | null = null;
  let low: number | null = null;
  const day = new Date(candles[endIndex].time).toISOString().slice(0, 10);
  for (let i = 0; i <= endIndex; i++) {
    const t = new Date(candles[i].time);
    if (t.toISOString().slice(0, 10) !== day) continue;
    const h = t.getUTCHours();
    const inSession =
      startHourUtc < endHourUtc
        ? h >= startHourUtc && h < endHourUtc
        : h >= startHourUtc || h < endHourUtc;
    if (!inSession) continue;
    high = high === null ? candles[i].high : Math.max(high, candles[i].high);
    low = low === null ? candles[i].low : Math.min(low, candles[i].low);
  }
  return high != null && low != null ? { high, low } : null;
}
