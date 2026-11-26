/**
 * Phase 15 — Pre-trade plan vs actual execution (spec §4).
 * Pure + deterministic. Compares a Phase 7 TradePlan against the executed
 * trade using OBJECTIVE comparisons only — deviation codes describe WHAT
 * differed, never WHY (§4: "Do not infer intent from execution data alone").
 */
import { z } from "zod";
import Decimal from "decimal.js";

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });

export const PLAN_DEVIATION_CODES = [
  "EARLY_ENTRY", // entered before the planned entry (limit not reached)
  "LATE_ENTRY", // entered after the planned entry zone
  "ENTRY_IN_ZONE_OK", // within the planned tolerance
  "STOP_WIDENED", // actual stop farther from entry than planned
  "STOP_TIGHTENED", // closer (usually fine, still recorded)
  "NO_STOP", // plan had a stop, execution has none
  "TARGET_MISSED_BEFORE_CLOSE", // closed before reaching the planned target
  "TARGET_EXCEEDED", // held beyond the planned target and it paid off
  "HELD_BEYOND_PLANNED_EXIT",
  "SIZE_INCREASED", // actual risk beyond planned risk
  "SIZE_REDUCED",
  "DIRECTION_FLIPPED",
  "SESSION_MISMATCH",
  "STRATEGY_MISMATCH",
  "ENTRY_AWAY_FROM_STOP", // entry price shifted so realized RR differs materially
] as const;
export type PlanDeviationCode = (typeof PLAN_DEVIATION_CODES)[number];

export interface PlanSide {
  plannedEntry: number;
  plannedStop: number | null;
  plannedTarget: number | null;
  plannedRiskAmount: number | null;
  plannedRiskPct: number | null;
  plannedVolume: number | null;
  plannedDirection: "LONG" | "SHORT" | null;
  plannedSession: string | null;
  plannedStrategyId: string | null;
}

export interface ActualSide {
  actualEntry: number;
  actualStop: number | null;
  actualTarget: number | null;
  actualRiskAmount: number | null;
  actualRiskPct: number | null;
  actualVolume: number | null;
  actualDirection: "LONG" | "SHORT" | null;
  actualSession: string | null;
  actualStrategyId: string | null;
  closedAt: number | null;
  /** Realized R (from the journal). */
  realizedR: number | null;
}

export interface PlanDeviation {
  code: PlanDeviationCode;
  field: string;
  planned: number | string | null;
  actual: number | string | null;
  magnitudePct: number | null; // signed % where meaningful
}

export interface PlanComparisonResult {
  deviations: PlanDeviation[];
  entryDeviationPct: number | null;
  stopDeviationPct: number | null;
  riskDeviationPct: number | null;
  /** 0..100 — share of checked plan fields executed without material deviation. */
  planAdherenceScore: number | null;
  checkedFields: number;
  cleanFields: number;
  note: string;
}

const TOLERANCE_PCT = 0.05; // 5 bps-equivalent price tolerance (objective band)
const MATERIAL_PCT = 0.15; // >0.15% price deviation counts as a material entry/stop deviation

function pctDiff(planned: number, actual: number): number {
  if (planned === 0) return 0;
  return new Decimal(actual)
    .minus(planned)
    .dividedBy(Math.abs(planned))
    .times(100)
    .toDecimalPlaces(4)
    .toNumber();
}

const D = (v: number | null | undefined): Decimal => new Decimal(v ?? 0);

/** Objective plan-vs-actual comparison (§4). Pure — no intent inference. */
export function comparePlanToActual(plan: PlanSide, actual: ActualSide): PlanComparisonResult {
  const deviations: PlanDeviation[] = [];
  const note =
    "Objective comparison of recorded plan vs execution. Deviation codes describe WHAT differed; intent is NEVER inferred from execution data alone — motivation comes only from the trader's own review (§4).";
  let checked = 0;
  let clean = 0;
  const push = (
    code: PlanDeviationCode,
    field: string,
    planned: number | string | null,
    actual: number | string | null,
    magnitudePct: number | null,
  ): void => {
    deviations.push({ code, field, planned, actual, magnitudePct });
  };

  // Entry price deviation.
  const entryPct = pctDiff(plan.plannedEntry, actual.actualEntry);
  checked++;
  if (Math.abs(entryPct) <= TOLERANCE_PCT) {
    clean++;
  } else {
    const directionDown = entryPct < 0;
    const longPlan = (plan.plannedDirection ?? actual.actualDirection) !== "SHORT";
    const early = longPlan ? directionDown : !directionDown;
    push(
      early ? "EARLY_ENTRY" : "LATE_ENTRY",
      "entry",
      plan.plannedEntry,
      actual.actualEntry,
      entryPct,
    );
  }

  // Stop loss comparison.
  checked++;
  let stopPct: number | null = null;
  if (plan.plannedStop != null && actual.actualStop == null) {
    push("NO_STOP", "stopLoss", plan.plannedStop, null, null);
  } else if (plan.plannedStop != null && actual.actualStop != null) {
    stopPct = pctDiff(plan.plannedStop, actual.actualStop);
    const plannedDist = Math.abs(new Decimal(plan.plannedStop).minus(plan.plannedEntry).toNumber());
    const actualDist = Math.abs(
      new Decimal(actual.actualStop).minus(actual.actualEntry).toNumber(),
    );
    const widened = actualDist > plannedDist * (1 + TOLERANCE_PCT);
    const tightened = actualDist < plannedDist * (1 - TOLERANCE_PCT);
    if (widened) push("STOP_WIDENED", "stopLoss", plan.plannedStop, actual.actualStop, stopPct);
    else if (tightened)
      push("STOP_TIGHTENED", "stopLoss", plan.plannedStop, actual.actualStop, stopPct);
    else clean++;
  } else {
    clean++; // neither planned nor actual stop — consistent
  }

  // Target comparison (objective level comparison — intent never inferred).
  checked++;
  if (
    plan.plannedTarget != null &&
    actual.actualTarget != null &&
    plan.plannedTarget !== actual.actualTarget
  ) {
    const plannedDist = Math.abs(
      new Decimal(plan.plannedTarget).minus(plan.plannedEntry).toNumber(),
    );
    const actualDist = Math.abs(
      new Decimal(actual.actualTarget).minus(actual.actualEntry).toNumber(),
    );
    if (actualDist < plannedDist * (1 - TOLERANCE_PCT)) {
      push(
        "TARGET_MISSED_BEFORE_CLOSE",
        "takeProfit",
        plan.plannedTarget,
        actual.actualTarget,
        pctDiff(plan.plannedTarget, actual.actualTarget),
      );
    } else if (actualDist > plannedDist * (1 + TOLERANCE_PCT)) {
      push(
        "TARGET_EXCEEDED",
        "takeProfit",
        plan.plannedTarget,
        actual.actualTarget,
        pctDiff(plan.plannedTarget, actual.actualTarget),
      );
    } else clean++;
  } else clean++; // equal targets, or no target on either side / discretionary-only

  // Risk / size deviation.
  checked++;
  let riskPct: number | null = null;
  if (plan.plannedRiskAmount != null && actual.actualRiskAmount != null) {
    riskPct = pctDiff(plan.plannedRiskAmount, actual.actualRiskAmount);
    if (riskPct > 5)
      push(
        "SIZE_INCREASED",
        "riskAmount",
        plan.plannedRiskAmount,
        actual.actualRiskAmount,
        riskPct,
      );
    else if (riskPct < -5)
      push("SIZE_REDUCED", "riskAmount", plan.plannedRiskAmount, actual.actualRiskAmount, riskPct);
    else clean++;
  } else clean++;

  // Volume.
  if (plan.plannedVolume != null && actual.actualVolume != null) {
    checked++;
    const volPct = pctDiff(plan.plannedVolume, actual.actualVolume);
    if (Math.abs(volPct) <= 5) clean++;
    else
      push(
        volPct > 0 ? "SIZE_INCREASED" : "SIZE_REDUCED",
        "volume",
        plan.plannedVolume,
        actual.actualVolume,
        volPct,
      );
  }

  // Direction.
  checked++;
  if (
    plan.plannedDirection != null &&
    actual.actualDirection != null &&
    plan.plannedDirection !== actual.actualDirection
  ) {
    push("DIRECTION_FLIPPED", "direction", plan.plannedDirection, actual.actualDirection, null);
  } else clean++;

  // Session.
  checked++;
  if (
    plan.plannedSession != null &&
    actual.actualSession != null &&
    plan.plannedSession !== actual.actualSession
  ) {
    push("SESSION_MISMATCH", "session", plan.plannedSession, actual.actualSession, null);
  } else clean++;

  // Strategy.
  checked++;
  if (
    plan.plannedStrategyId != null &&
    actual.actualStrategyId != null &&
    plan.plannedStrategyId !== actual.actualStrategyId
  ) {
    push("STRATEGY_MISMATCH", "strategy", plan.plannedStrategyId, actual.actualStrategyId, null);
  } else clean++;

  return {
    deviations,
    entryDeviationPct: entryPct,
    stopDeviationPct: stopPct,
    riskDeviationPct: riskPct,
    planAdherenceScore: checked > 0 ? Math.round((clean / checked) * 100) : null,
    checkedFields: checked,
    cleanFields: clean,
    note,
  };
}

export const planComparisonSchema = z.object({
  plannedEntry: z.number(),
  plannedStop: z.number().nullable().default(null),
  plannedTarget: z.number().nullable().default(null),
  plannedRiskAmount: z.number().nullable().default(null),
  plannedRiskPct: z.number().nullable().default(null),
  plannedVolume: z.number().nullable().default(null),
  plannedDirection: z.enum(["LONG", "SHORT"]).nullable().default(null),
  plannedSession: z.string().nullable().default(null),
  plannedStrategyId: z.string().nullable().default(null),
});
