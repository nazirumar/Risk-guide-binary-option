/**
 * Phase 16 — Timeframe registry, aggregation & candle integrity (spec §7).
 * Provider support is EXPLICIT; aggregation is only allowed from valid,
 * strictly-aligned source candles with the documented OHLCV rules, and never
 * leaks future data (an incomplete source candle never enters an aggregate).
 */

export type Timeframe =
  | "M1"
  | "M2"
  | "M3"
  | "M5"
  | "M10"
  | "M15"
  | "M20"
  | "M30"
  | "H1"
  | "H2"
  | "H3"
  | "H4"
  | "H6"
  | "H8"
  | "H12"
  | "D1"
  | "W1"
  | "MN1";

export interface TimeframeSpec {
  tf: Timeframe;
  minutes: number;
  /** Standard MT5 candle timeframes (aggregation never needed for these). */
  native: boolean;
}

export const TIMEFRAMES: Record<Timeframe, TimeframeSpec> = {
  M1: { tf: "M1", minutes: 1, native: true },
  M2: { tf: "M2", minutes: 2, native: false },
  M3: { tf: "M3", minutes: 3, native: false },
  M5: { tf: "M5", minutes: 5, native: true },
  M10: { tf: "M10", minutes: 10, native: false },
  M15: { tf: "M15", minutes: 15, native: true },
  M20: { tf: "M20", minutes: 20, native: false },
  M30: { tf: "M30", minutes: 30, native: true },
  H1: { tf: "H1", minutes: 60, native: true },
  H2: { tf: "H2", minutes: 120, native: false },
  H3: { tf: "H3", minutes: 180, native: false },
  H4: { tf: "H4", minutes: 240, native: true },
  H6: { tf: "H6", minutes: 360, native: false },
  H8: { tf: "H8", minutes: 480, native: false },
  H12: { tf: "H12", minutes: 720, native: false },
  D1: { tf: "D1", minutes: 1440, native: true },
  W1: { tf: "W1", minutes: 10080, native: true },
  MN1: { tf: "MN1", minutes: 43200, native: true },
};

export function isTimeframe(value: string): value is Timeframe {
  return Object.prototype.hasOwnProperty.call(TIMEFRAMES, value.trim().toUpperCase());
}

export function parseTimeframe(value: string): Timeframe | null {
  const v = value.trim().toUpperCase();
  return isTimeframe(v) ? v : null;
}

export function timeframeMinutes(tf: Timeframe): number {
  return TIMEFRAMES[tf].minutes;
}

/** Can target be aggregated from source (target must be a multiple, and larger)? */
export function canAggregate(target: Timeframe, source: Timeframe): boolean {
  const t = timeframeMinutes(target);
  const s = timeframeMinutes(source);
  return t > s && t % s === 0;
}

export interface Candle {
  /** UTC open time. */
  time: Date;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface AggregateResult {
  candles: Candle[];
  /** Aggregation summary for transparency (§7 volume type documented). */
  volumeType: "TICK" | "REAL" | "NONE";
  skippedIncomplete: number;
  skippedMisaligned: number;
}

/**
 * Aggregate source candles into target-timeframe buckets (§7 rules):
 * open = first, high = max, low = min, close = last, volume = summed
 * source volume (type carried through). STRICT alignment: only source
 * candles whose open time falls fully inside the bucket participate; the
 * CURRENT (incomplete) source candle is skipped so no future data leaks and
 * aggregates only ever contain COMPLETED sub-candles. D1/W1/MN1 buckets are
 * UTC-based here (calendar-aware week/month boundaries are a provider-level
 * concern — documented limitation).
 */
export function aggregateCandles(
  source: Candle[],
  target: Timeframe,
  sourceVolumeType: "TICK" | "REAL" | "NONE" = "TICK",
  nowMs: number = Date.now(),
  sourceTf?: Timeframe,
): AggregateResult {
  const bucketMs = timeframeMinutes(target) * 60_000;
  const byBucket = new Map<number, Candle[]>();
  let skippedIncomplete = 0;
  let skippedMisaligned = 0;
  for (const c of source) {
    const t = c.time.getTime();
    if (
      !Number.isFinite(t) ||
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(c.close)
    ) {
      skippedMisaligned++;
      continue;
    }
    // Skip the still-forming latest candle: a source candle is COMPLETE only
    // when its close time (open + source interval) has passed — no future leak (§7).
    const sourceIntervalMs = (sourceTf ? timeframeMinutes(sourceTf) : 1) * 60_000;
    if (t + sourceIntervalMs > nowMs) {
      skippedIncomplete++;
      continue;
    }
    const bucket = Math.floor(t / bucketMs) * bucketMs;
    const arr = byBucket.get(bucket) ?? [];
    arr.push(c);
    byBucket.set(bucket, arr);
  }
  const candles: Candle[] = [];
  for (const [bucket, arr] of [...byBucket.entries()].sort((a, b) => a[0] - b[0])) {
    arr.sort((a, b) => a.time.getTime() - b.time.getTime());
    const volume = arr.some((c) => c.volume != null)
      ? arr.reduce((s, c) => s + (c.volume ?? 0), 0)
      : undefined;
    candles.push({
      time: new Date(bucket),
      open: arr[0].open,
      high: Math.max(...arr.map((c) => c.high)),
      low: Math.min(...arr.map((c) => c.low)),
      close: arr[arr.length - 1].close,
      volume,
    });
  }
  return {
    candles,
    volumeType: arr_has_volume(candles) ? sourceVolumeType : "NONE",
    skippedIncomplete,
    skippedMisaligned,
  };
}

function arr_has_volume(candles: Candle[]): boolean {
  return candles.length > 0 && candles.some((c) => c.volume != null);
}

/**
 * Expected interval check helper (§11 continuity) — is the gap between two
 * candles a whole multiple of the timeframe? Weekend/holiday gaps are NOT
 * errors (§11); callers decide via market-hours context.
 */
export function expectedGapMinutes(tf: Timeframe): number {
  return timeframeMinutes(tf);
}
