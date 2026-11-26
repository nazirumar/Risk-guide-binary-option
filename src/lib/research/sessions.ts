/**
 * Phase 12 — Session analysis (spec §12).
 *
 * Session boundaries are computed in the session's IANA TIMEZONE via Intl —
 * DST transitions are handled by measuring the zone offset AT each target
 * instant; fixed UTC offsets are never used for zones that observe DST (§12).
 */
import type { Candle, SessionConfig, SessionStats, SessionWindow } from "./types";
import { DEFAULT_SESSIONS } from "./types";

const DAY_MS = 86_400_000;

/**
 * Intl.DateTimeFormat cache — creating formatters per call leaks ICU memory
 * at evaluation-loop scale (hundreds of thousands of allocations per backtest
 * triggered OOM kills during Phase 13 integration). One formatter per
 * (timeZone + option set), process-lifetime, bounded by the small set of
 * configured session timezones.
 */
const DTF_CACHE = new Map<string, Intl.DateTimeFormat>();

function cachedDtf(
  key: string,
  timeZone: string,
  opts: Record<string, string>,
): Intl.DateTimeFormat {
  const hit = DTF_CACHE.get(key);
  if (hit) return hit;
  const f = new Intl.DateTimeFormat("en-US", { timeZone, ...opts });
  DTF_CACHE.set(key, f);
  return f;
}

/** Offset (ms) of `timeZone` at the given instant (east positive). */
function tzOffsetMs(utcMs: number, timeZone: string): number {
  const dtf = cachedDtf(`parts:${timeZone}`, timeZone, {
    hour12: "false",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const map: Record<string, number> = {};
  for (const p of dtf.formatToParts(new Date(utcMs))) {
    if (p.type !== "literal") map[p.type] = Number(p.value);
  }
  const asUtc = Date.UTC(
    map.year,
    (map.month ?? 1) - 1,
    map.day ?? 1,
    (map.hour ?? 0) % 24,
    map.minute ?? 0,
    map.second ?? 0,
  );
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/** UTC epoch ms of `hh:mm` local wall time in `timeZone` on a UTC calendar date. */
export function zonedTimeToUtcMs(utcDate: Date, hh: number, mm: number, timeZone: string): number {
  const y = Number(cachedDtf(`y:${timeZone}`, timeZone, { year: "numeric" }).format(utcDate));
  const mo = Number(cachedDtf(`mo:${timeZone}`, timeZone, { month: "2-digit" }).format(utcDate));
  const d = Number(cachedDtf(`d:${timeZone}`, timeZone, { day: "2-digit" }).format(utcDate));
  const guess = Date.UTC(y, mo - 1, d, hh, mm);
  const offset = tzOffsetMs(guess, timeZone);
  return guess - offset;
}

function parseHm(hm: string): { hh: number; mm: number } {
  const [h, m] = hm.split(":").map(Number);
  return { hh: h ?? 0, mm: m ?? 0 };
}

/**
 * Session windows (UTC ms) overlapping the candle range, DST-correct per day.
 * A session whose end ≤ start rolls past midnight into the next local day.
 */
export function sessionWindows(candles: Candle[], configs: SessionConfig[]): SessionWindow[] {
  if (candles.length === 0) return [];
  const from = candles[0].time - DAY_MS;
  const to = candles[candles.length - 1].time + DAY_MS;
  const windows: SessionWindow[] = [];
  for (const cfg of configs) {
    if (!cfg.visible) continue;
    const { hh: sh, mm: sm } = parseHm(cfg.start);
    const { hh: eh, mm: em } = parseHm(cfg.end);
    for (let day = from; day <= to; day += DAY_MS) {
      const dayDate = new Date(day);
      const startMs = zonedTimeToUtcMs(dayDate, sh, sm, cfg.timezone);
      let endMs = zonedTimeToUtcMs(dayDate, eh, em, cfg.timezone);
      if (endMs <= startMs) {
        // Past-midnight session: end belongs to the NEXT local day.
        endMs = zonedTimeToUtcMs(new Date(day + DAY_MS), eh, em, cfg.timezone);
      }
      if (endMs > from && startMs < to)
        windows.push({ name: cfg.name, color: cfg.color, startMs, endMs });
    }
  }
  return windows.sort((a, b) => a.startMs - b.startMs);
}

/**
 * Session analytics (§12): OHLC inside the window + direction, post-session
 * breakout (evidence AFTER the window — labeled as such), session sweeps and
 * an ATR-relative volatility measure. All stats come from actual candles.
 */
export function sessionStats(
  candles: Candle[],
  config: SessionConfig,
  atrValue: number | null,
): SessionStats | null {
  const { hh: sh, mm: sm } = parseHm(config.start);
  const { hh: eh, mm: em } = parseHm(config.end);
  const last = candles[candles.length - 1];
  const dayDate = new Date(last.time);
  const startMs = zonedTimeToUtcMs(dayDate, sh, sm, config.timezone);
  let endMs = zonedTimeToUtcMs(dayDate, eh, em, config.timezone);
  if (endMs <= startMs)
    endMs = zonedTimeToUtcMs(new Date(last.time + DAY_MS), eh, em, config.timezone);
  const inSession = candles.filter((c) => c.time >= startMs && c.time < endMs);
  if (inSession.length < 2) return null;
  const high = Math.max(...inSession.map((c) => c.high));
  const low = Math.min(...inSession.map((c) => c.low));
  const open = inSession[0].open;
  const close = inSession[inSession.length - 1].close;
  const pipSizeGuess = detectPipSize(candles);
  const after = candles.filter((c) => c.time >= endMs);
  const breakout = after.some((c) => c.close > high)
    ? "HIGH"
    : after.some((c) => c.close < low)
      ? "LOW"
      : null;
  const vol =
    pipSizeGuess > 0 && atrValue ? (high - low) / pipSizeGuess / (atrValue / pipSizeGuess) : null;
  return {
    name: config.name,
    window: { name: config.name, color: config.color, startMs, endMs },
    open,
    high,
    low,
    close,
    rangePoints: pipSizeGuess > 0 ? Math.round(((high - low) / pipSizeGuess) * 10) / 10 : null,
    direction: close > open ? "UP" : close < open ? "DOWN" : "FLAT",
    breakout,
    sweptSessionHigh: after.length > 0 && after.some((c) => c.high > high),
    sweptSessionLow: after.length > 0 && after.some((c) => c.low < low),
    volatilityAtrRatio: vol != null ? Math.round(vol * 100) / 100 : null,
  };
}

/** Infer pip size from typical price magnitude (majors vs JPY vs metals). */
function detectPipSize(candles: Candle[]): number {
  const p = candles[candles.length - 1]?.close ?? 0;
  if (p > 500) return 0.1; // e.g. indices/metals
  if (p > 20) return 0.01; // XAUUSD / JPY-adjacent
  return 0.0001;
}

export { tzOffsetMs, DEFAULT_SESSIONS };
