/**
 * Phase 14 — Walk-forward validation (spec §6).
 * Pure window algebra: chronological, non-overlapping OUT-OF-SAMPLE segments,
 * configurable rolling/anchored windows. Leakage is prevented BY CONSTRUCTION:
 * each phase (train → validation → out-of-sample) is a strictly ordered date
 * range and OOS results are never fed back into selection.
 */
import { z } from "zod";

export const WF_MODES = ["ROLLING", "ANCHORED"] as const;
export type WfMode = (typeof WF_MODES)[number];

const MONTH_MS = 30 * 86_400_000;

export const walkForwardConfigSchema = z.object({
  trainMonths: z.number().min(1).max(60).default(12),
  validationMonths: z.number().min(0).max(24).default(3),
  oosMonths: z.number().min(1).max(24).default(3),
  mode: z.enum(WF_MODES).default("ROLLING"),
  stepMonths: z.number().min(1).max(24).default(3),
  /** Minimum closed trades per window for its results to count (else SKIPPED). */
  minTradesPerWindow: z.number().int().min(1).max(500).default(10),
  /** Hard experiment caps (§17/§20). */
  maxWindows: z.number().int().min(1).max(12).default(8),
});
export type WalkForwardConfig = z.output<typeof walkForwardConfigSchema>;

export interface WfWindow {
  index: number;
  trainStart: string;
  trainEnd: string;
  validationStart: string | null;
  validationEnd: string | null;
  oosStart: string;
  oosEnd: string;
}

function addMonths(iso: string, months: number): string {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}

export interface WfPlan {
  windows: WfWindow[];
  truncated: boolean;
  issues: { code: string; message: string }[];
}

/**
 * Build the walk-forward plan. ROLLING: fixed-length train window sliding by
 * `stepMonths`. ANCHORED: train always starts at data start (growing window).
 * OOS segments NEVER overlap each other and never overlap train/validation.
 */
export function buildWalkForwardPlan(startIso: string, endIso: string, rawConfig: unknown): WfPlan {
  const cfg = walkForwardConfigSchema.safeParse(rawConfig);
  if (!cfg.success) {
    return {
      windows: [],
      truncated: false,
      issues: [
        {
          code: "SCHEMA_INVALID",
          message: cfg.error.issues[0]?.message ?? "Invalid walk-forward config",
        },
      ],
    };
  }
  const c = cfg.data;
  const issues: { code: string; message: string }[] = [];
  const spanMonths = Math.max(
    0,
    Math.round(
      (new Date(endIso + "T00:00:00Z").getTime() - new Date(startIso + "T00:00:00Z").getTime()) /
        MONTH_MS,
    ),
  );
  const needed = c.trainMonths + c.validationMonths + c.oosMonths;
  if (spanMonths < needed) {
    issues.push({
      code: "INSUFFICIENT_SPAN",
      message: `Date span is ${spanMonths} months; train+validation+OOS needs ${needed}. No windows possible.`,
    });
    return { windows: [], truncated: false, issues };
  }
  const windows: WfWindow[] = [];
  let truncated = false;
  // Cursor over OUT-OF-SAMPLE segment starts (the segments are the fixed,
  // non-overlapping part of walk-forward; train/validation sit immediately
  // before each OOS segment — ANCHORED pins the train start at data start).
  let oosCursor = addMonths(startIso, c.trainMonths + c.validationMonths);
  while (windows.length < c.maxWindows) {
    const oosStart = oosCursor;
    const oosEnd = addMonths(oosStart, c.oosMonths);
    if (new Date(oosEnd + "T00:00:00Z") > new Date(endIso + "T00:00:00Z")) {
      truncated = true; // the next OOS segment would run past the data end
      break;
    }
    const trainStart =
      c.mode === "ANCHORED" ? startIso : addMonths(oosStart, -(c.trainMonths + c.validationMonths));
    const trainEnd = addMonths(trainStart, c.trainMonths);
    const validationStart = c.validationMonths > 0 ? trainEnd : null;
    const validationEnd = validationStart ? addMonths(validationStart, c.validationMonths) : null;
    windows.push({
      index: windows.length,
      trainStart,
      trainEnd,
      validationStart,
      validationEnd,
      oosStart,
      oosEnd,
    });
    oosCursor = addMonths(oosCursor, c.stepMonths);
  }
  if (windows.length === 0)
    issues.push({ code: "NO_WINDOWS", message: "Configured windows do not fit the date span." });
  if (truncated)
    issues.push({
      code: "TRUNCATED",
      message: `Only ${windows.length} full window(s) fit the span (the next would run past ${endIso}).`,
    });
  // OOS non-overlap assertion (defensive — by construction above).
  for (let i = 1; i < windows.length; i++) {
    if (windows[i].oosStart < windows[i - 1].oosEnd) {
      issues.push({
        code: "OOS_OVERLAP",
        message: `Window ${i} OOS overlaps window ${i - 1} OOS — reduce stepMonths.`,
      });
    }
  }
  return { windows, truncated, issues };
}

/** Parameter grid limits for in-window training (re-uses Phase 11 caps). */
export const WF_TRAIN_CAPS = { maxCombosPerWindow: 12, maxParams: 5 };

export interface TrainCandidate {
  params: Record<string, number>;
  /** Objective on the TRAINING window (from Phase 11 optimization objective). */
  trainObjective: number;
  /** Metrics on the VALIDATION window for the selected candidate (if configured). */
}

/** Pick the training winner: best train objective, tie-broken deterministically
 *  by param JSON string (no randomness). Validation metrics are recorded but
 *  NOT used to re-select (OOS isolation, §6). */
export function selectTrainingWinner(candidates: TrainCandidate[]): TrainCandidate | null {
  if (candidates.length === 0) return null;
  return [...candidates].sort(
    (a, b) =>
      b.trainObjective - a.trainObjective ||
      JSON.stringify(a.params).localeCompare(JSON.stringify(b.params)),
  )[0];
}

/** Aggregate walk-forward results into stability evidence (used by overfit.ts). */
export interface WfWindowResult {
  index: number;
  status: "COMPLETED" | "SKIPPED_INSUFFICIENT_TRADES" | "FAILED";
  trainBestParams: Record<string, number> | null;
  trainObjective: number | null;
  validationTrades: number | null;
  validationNetProfit: number | null;
  oosTrades: number | null;
  oosNetProfit: number | null;
  oosWinRate: number | null;
  oosProfitFactor: number | null;
  oosMaxDd: number | null;
  oosAverageR: number | null;
}

export function summarizeWalkForward(windows: WfWindowResult[]): {
  completedWindows: number;
  skippedWindows: number;
  oosProfitableWindows: number;
  oosWinRateStability: number | null; // stdev of window win rates (lower = stabler)
  oosPfStability: number | null;
  netOosProfit: number;
  consistencyScore: number | null; // 0..100 — share of profitable OOS windows
} {
  const done = windows.filter((w) => w.status === "COMPLETED" && w.oosTrades != null);
  const profitable = done.filter((w) => (w.oosNetProfit ?? 0) > 0);
  const winRates = done.map((w) => w.oosWinRate).filter((v): v is number => v != null);
  const pfs = done.map((w) => w.oosProfitFactor).filter((v): v is number => v != null);
  const stdev = (arr: number[]): number | null => {
    if (arr.length < 2) return null;
    const m = arr.reduce((a, b) => a + b, 0) / arr.length;
    return (
      Math.round(Math.sqrt(arr.reduce((s, v) => s + (v - m) ** 2, 0) / (arr.length - 1)) * 100) /
      100
    );
  };
  return {
    completedWindows: done.length,
    skippedWindows: windows.length - done.length,
    oosProfitableWindows: profitable.length,
    oosWinRateStability: stdev(winRates),
    oosPfStability: stdev(pfs),
    netOosProfit: Math.round(done.reduce((s, w) => s + (w.oosNetProfit ?? 0), 0) * 100) / 100,
    consistencyScore: done.length > 0 ? Math.round((profitable.length / done.length) * 100) : null,
  };
}
