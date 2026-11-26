/**
 * Phase 12 — Liquidity mapping (spec §8).
 *
 * PDH/PDL/PWH/PWL/PMH/PML from COMPLETED periods strictly before the as-of
 * time; equal highs/lows within a tolerance; swing liquidity (buy-side above /
 * sell-side below); sweep evidence computed only from candles ≤ endIndex —
 * a sweep is never labeled confirmed before the evidence exists (§8).
 */
import type {
  Candle,
  LiquidityAnalysis,
  LiquidityConfig,
  LiquidityLevel,
  LiquidityPeriod,
  SessionLevelPair,
} from "./types";
import { DEFAULT_LIQUIDITY_CONFIG } from "./types";
import { detectSwings } from "./structure";
import { sessionStats } from "./sessions";
import { DEFAULT_SESSIONS, type SessionConfig } from "./types";

const DAY_MS = 86_400_000;

function periodBounds(
  endTime: number,
  period: LiquidityPeriod,
): { start: number; end: number } | null {
  const d = new Date(endTime);
  if (period === "DAY") {
    const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    return { start: start - DAY_MS, end: start }; // previous UTC day
  }
  if (period === "WEEK") {
    const dayStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
    const thisMonday = dayStart - dow * DAY_MS;
    return { start: thisMonday - 7 * DAY_MS, end: thisMonday };
  }
  // MONTH
  const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1);
  const end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  return { start, end };
}

/** High/low of a COMPLETED period strictly before endTime (never the current one). */
function previousPeriodExtremes(
  candles: Candle[],
  endIndex: number,
  period: LiquidityPeriod,
): { high: number; low: number; fromTime: number } | null {
  const end = Math.min(endIndex, candles.length - 1);
  const bounds = periodBounds(candles[end].time, period);
  if (!bounds) return null;
  let high: number | null = null;
  let low: number | null = null;
  for (let i = 0; i <= end; i++) {
    const c = candles[i];
    if (c.time < bounds.start || c.time >= bounds.end) continue;
    high = high == null ? c.high : Math.max(high, c.high);
    low = low == null ? c.low : Math.min(low, c.low);
  }
  if (high == null || low == null) return null;
  return { high, low, fromTime: bounds.start };
}

/** Sweep check as-of endIndex: wick beyond the level + close back inside. */
function sweepEvidence(
  candles: Candle[],
  endIndex: number,
  level: number,
  side: "BUY" | "SELL",
): { swept: boolean; sweptTime?: number } {
  const end = Math.min(endIndex, candles.length - 1);
  for (let i = 0; i <= end; i++) {
    const c = candles[i];
    if (side === "BUY" && c.high > level && c.close < level)
      return { swept: true, sweptTime: c.time };
    if (side === "SELL" && c.low < level && c.close > level)
      return { swept: true, sweptTime: c.time };
  }
  return { swept: false };
}

/** Equal highs/lows: ≥2 confirmed swing extremes within tolerance (§8). */
function equalLevels(
  candles: Candle[],
  endIndex: number,
  cfg: LiquidityConfig,
  pipSize: number,
): LiquidityLevel[] {
  const out: LiquidityLevel[] = [];
  const tolerance = cfg.equalTolerancePoints * pipSize;
  const swings = detectSwings(candles, endIndex, 2).filter((s) => s.confirmedIndex <= endIndex);
  const tol = tolerance > 0 ? tolerance : (pipSize / 10) * cfg.equalTolerancePoints;
  const group = (
    kind: "HIGH" | "LOW",
    side: "BUY" | "SELL",
    keyPrefix: string,
    labelPrefix: string,
  ): void => {
    const pts = swings.filter((s) => s.kind === kind);
    const used = new Set<number>();
    for (let i = 0; i < pts.length; i++) {
      if (used.has(i)) continue;
      const cluster = [pts[i]];
      for (let j = i + 1; j < pts.length; j++) {
        if (used.has(j)) continue;
        if (Math.abs(pts[j].price - pts[i].price) <= tol) {
          cluster.push(pts[j]);
          used.add(j);
        }
      }
      if (cluster.length >= 2) {
        used.add(i);
        const avg = cluster.reduce((s, p) => s + p.price, 0) / cluster.length;
        out.push({
          key: `${keyPrefix}-${Math.round(avg * 1e5)}`,
          label: `${labelPrefix} (${cluster.length}×)`,
          price: avg,
          side,
          fromTime: cluster[cluster.length - 1].time,
          ...sweepEvidence(candles, endIndex, avg, side),
        });
      }
    }
  };
  if (cfg.includeEqualLevels) {
    group("HIGH", "BUY", "EQH", "Equal highs");
    group("LOW", "SELL", "EQL", "Equal lows");
  }
  return out;
}

/** Full liquidity analysis as of endIndex (§8). */
export function analyzeLiquidity(
  candles: Candle[],
  endIndex: number,
  pipSize: number,
  config: Partial<LiquidityConfig> = {},
  sessionConfigs: SessionConfig[] = DEFAULT_SESSIONS,
): LiquidityAnalysis {
  const cfg: LiquidityConfig = { ...DEFAULT_LIQUIDITY_CONFIG, ...config };
  const end = Math.min(endIndex, candles.length - 1);
  const levels: LiquidityLevel[] = [];
  const periodDefs: {
    period: LiquidityPeriod;
    hiKey: string;
    loKey: string;
    hiLabel: string;
    loLabel: string;
  }[] = [
    {
      period: "DAY",
      hiKey: "PDH",
      loKey: "PDL",
      hiLabel: "Prev Day High",
      loLabel: "Prev Day Low",
    },
    {
      period: "WEEK",
      hiKey: "PWH",
      loKey: "PWL",
      hiLabel: "Prev Week High",
      loLabel: "Prev Week Low",
    },
    {
      period: "MONTH",
      hiKey: "PMH",
      loKey: "PML",
      hiLabel: "Prev Month High",
      loLabel: "Prev Month Low",
    },
  ];
  for (const def of periodDefs) {
    const ext = previousPeriodExtremes(candles, end, def.period);
    if (!ext) continue;
    levels.push({
      key: def.hiKey,
      label: def.hiLabel,
      price: ext.high,
      side: "BUY",
      period: def.period,
      fromTime: ext.fromTime,
      ...sweepEvidence(candles, end, ext.high, "BUY"),
    });
    levels.push({
      key: def.loKey,
      label: def.loLabel,
      price: ext.low,
      side: "SELL",
      period: def.period,
      fromTime: ext.fromTime,
      ...sweepEvidence(candles, end, ext.low, "SELL"),
    });
  }
  if (cfg.includeSwingLiquidity) {
    // Unmitigated confirmed swing extremes near price = resting liquidity.
    const swings = detectSwings(candles, end, 3).filter((s) => s.confirmedIndex <= end);
    for (const s of swings.slice(-12)) {
      const side = s.kind === "HIGH" ? "BUY" : "SELL";
      levels.push({
        key: `${side === "BUY" ? "SWING-BUY" : "SWING-SELL"}-${s.index}`,
        label: `Swing ${s.kind === "HIGH" ? "high" : "low"} liquidity`,
        price: s.price,
        side,
        fromTime: s.time,
        ...sweepEvidence(candles, end, s.price, side),
      });
    }
  }
  levels.push(...equalLevels(candles, end, cfg, pipSize));
  // Session level pairs (recent days) with sweep evidence (§8).
  const sessions: SessionLevelPair[] = [];
  const byDay = new Map<string, Candle[]>();
  for (let i = 0; i <= end; i++) {
    const day = new Date(candles[i].time).toISOString().slice(0, 10);
    const arr = byDay.get(day) ?? [];
    arr.push(candles[i]);
    byDay.set(day, arr);
  }
  const days = [...byDay.entries()].slice(-Math.max(1, Math.round(cfg.lookbackDays)));
  for (const [date, dayCandles] of days) {
    for (const sc of sessionConfigs) {
      if (!sc.visible) continue;
      const stats = sessionStats(dayCandles, sc, null);
      if (!stats || stats.high == null || stats.low == null) continue;
      sessions.push({
        session: sc.name,
        date,
        high: stats.high,
        low: stats.low,
        highSwept: sweepEvidence(candles, end, stats.high, "BUY").swept,
        lowSwept: sweepEvidence(candles, end, stats.low, "SELL").swept,
      });
    }
  }
  return {
    levels: levels.slice(0, cfg.maxLevels),
    sessions,
    config: cfg,
  };
}
