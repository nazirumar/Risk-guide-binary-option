/**
 * Phase 17 — trade-plan construction from supplied geometry only.
 *
 * No levels are fabricated, no position size is produced, and reward:risk is
 * computed solely from the entry-zone midpoint, the supplied stop and the
 * nearest supplied target. Every plan carries explicit assumptions.
 */
import type { ScannerDirection, ScannerTradePlan } from "./types";

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Compact deterministic price rendering (no locale, no currency symbol). */
function level(value: number): string {
  if (!Number.isFinite(value)) return "?";
  const fixed = Math.abs(value) >= 1000 ? 2 : 5;
  const text = value.toFixed(fixed).replace(/\.?0+$/, "");
  return text === "-0" ? "0" : text;
}

const BASE_ASSUMPTIONS = [
  "All price levels come from the supplied evaluation; the planner invents none.",
  "Entry requires a confirming candle close on the entry timeframe; no market order is assumed.",
  "Reward-to-risk uses the entry-zone midpoint, the supplied stop and the nearest supplied target.",
  "Position size is not calculated here; the trader decides size within their own risk limits.",
] as const;

export function buildTradePlan(input: {
  direction: ScannerDirection;
  entryZone: { low: number; high: number } | null;
  stopLoss: number | null;
  takeProfits: number[];
  riskPercent?: string | null;
  assumptions?: string[];
}): ScannerTradePlan | null {
  const zone = input.entryZone;
  if (!zone || !Number.isFinite(zone.low) || !Number.isFinite(zone.high) || zone.high <= zone.low) {
    return null;
  }
  const stop = input.stopLoss;
  if (stop == null || !Number.isFinite(stop)) return null;
  if (input.direction !== "LONG" && input.direction !== "SHORT") return null;

  const isLong = input.direction === "LONG";
  // A stop on the wrong side of the zone is incomplete/invalid geometry.
  if (isLong ? stop >= zone.low : stop <= zone.high) return null;

  const midpoint = (zone.low + zone.high) / 2;
  const targets = (Array.isArray(input.takeProfits) ? input.takeProfits : [])
    .filter((tp): tp is number => typeof tp === "number" && Number.isFinite(tp))
    .filter((tp) => (isLong ? tp > zone.high : tp < zone.low))
    .sort((a, b) => (isLong ? a - b : b - a));
  if (targets.length === 0) return null;

  const riskDistance = isLong ? midpoint - stop : stop - midpoint;
  const rewardDistance = isLong ? targets[0] - midpoint : midpoint - targets[0];
  const rr =
    Number.isFinite(riskDistance) &&
    Number.isFinite(rewardDistance) &&
    riskDistance > 0 &&
    rewardDistance > 0
      ? round2(rewardDistance / riskDistance)
      : null;

  const entryTrigger = isLong
    ? `Price trades back into ${level(zone.low)}-${level(zone.high)} and a bullish confirming candle closes above ${level(zone.high)}; enter only after that close.`
    : `Price trades back into ${level(zone.low)}-${level(zone.high)} and a bearish confirming candle closes below ${level(zone.low)}; enter only after that close.`;

  const supplied = (Array.isArray(input.assumptions) ? input.assumptions : []).filter(
    (item): item is string => typeof item === "string" && item.trim().length > 0,
  );
  const assumptions = [
    ...BASE_ASSUMPTIONS,
    ...(input.riskPercent && input.riskPercent.trim()
      ? ["Risk percent is the caller's input, not a recommendation or a sizing calculation."]
      : []),
    ...supplied,
  ].filter((item, index, all) => all.indexOf(item) === index);

  return {
    entryZone: { low: zone.low, high: zone.high },
    entryTrigger,
    stopLoss: stop,
    takeProfits: targets,
    rr,
    positionSizeEstimate: null,
    riskPercent: input.riskPercent?.trim() ? input.riskPercent.trim() : null,
    assumptions,
  };
}
