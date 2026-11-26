/**
 * Phase 12 — Candle aggregation for multi-timeframe analysis (spec §6).
 *
 * Method (documented, §6): simple OHLCV aggregation of the SOURCE dataset
 * candles into UTC-aligned buckets of the target timeframe. The target must be
 * an exact multiple of the source (e.g. M5→H1 = 12; M15→H4 = 16). Partial
 * buckets at range edges are DROPPED (never fabricated) and counted. This is
 * derived data: it cannot contain information absent from the source dataset
 * and misses tick-level nuance — the UI states these limitations.
 */
import type { AggregationResult, Candle, Timeframe } from "./types";
import { TIMEFRAME_FACTOR } from "./types";

export function canAggregate(from: Timeframe, to: Timeframe): boolean {
  const f = TIMEFRAME_FACTOR[from];
  const t = TIMEFRAME_FACTOR[to];
  return t > f && t % f === 0;
}

export function aggregateCandles(
  candles: Candle[],
  from: Timeframe,
  to: Timeframe,
): AggregationResult {
  const factor = TIMEFRAME_FACTOR[from];
  const target = TIMEFRAME_FACTOR[to];
  if (!canAggregate(from, to)) {
    throw new Error(
      `Cannot aggregate ${from} → ${to}: the target must be a larger exact multiple of the source (e.g. M5 → H1).`,
    );
  }
  const bucketMs = target * 60_000;
  const bucketsNeeded = target / factor; // source candles per complete target bucket
  const out: Candle[] = [];
  let dropped = 0;
  let bucketStart = -1;
  let current: {
    open: number;
    high: number;
    low: number;
    close: number;
    time: number;
    tickVolume: number | null;
    realVolume: number | null;
    spread: number | null;
    count: number;
  } | null = null;
  const flush = (): void => {
    if (!current) return;
    if (current.count === bucketsNeeded) {
      out.push({
        time: current.time,
        open: current.open,
        high: current.high,
        low: current.low,
        close: current.close,
        tickVolume: current.tickVolume ?? null,
        realVolume: current.realVolume ?? null,
        spread: current.spread,
      });
    } else {
      dropped++; // partial bucket at a range edge or a data gap — never fabricated
    }
    current = null;
  };
  for (const c of candles) {
    const bStart = Math.floor(c.time / bucketMs) * bucketMs;
    if (bStart !== bucketStart) {
      flush();
      bucketStart = bStart;
      current = {
        time: bStart,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        tickVolume: c.tickVolume ?? null,
        realVolume: c.realVolume ?? null,
        spread: c.spread ?? null,
        count: 1,
      };
    } else if (current) {
      current.high = Math.max(current.high, c.high);
      current.low = Math.min(current.low, c.low);
      current.close = c.close;
      current.count++;
      if (c.tickVolume != null) current.tickVolume = (current.tickVolume ?? 0) + c.tickVolume;
      if (c.realVolume != null) current.realVolume = (current.realVolume ?? 0) + c.realVolume;
    }
  }
  flush();
  return {
    candles: out,
    method: `Aggregated ${from} → ${to} (${target / factor} source candles per bucket, UTC-aligned). Derived data: partial buckets at range edges are dropped (${dropped}); tick-level nuance is not preserved.`,
    droppedPartialBuckets: dropped,
  };
}

/** Source timeframe chain available for a dataset (for MTF layouts, §6). */
export function derivedTimeframes(source: Timeframe): Timeframe[] {
  const order: Timeframe[] = ["M1", "M5", "M15", "M30", "H1", "H4", "D1", "W1"];
  return order.filter((t) => canAggregate(source, t));
}
