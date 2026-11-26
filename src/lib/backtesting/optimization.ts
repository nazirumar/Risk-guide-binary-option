/**
 * Phase 11 — Parameter testing grid builder (spec §16).
 *
 * BOUNDED by design: hard caps on combinations and grid width; step size
 * validated; ranges expanded deterministically. Overfitting protections are
 * structural: in-sample/out-of-sample date splitting and stability analysis
 * helpers live here; the UI surfaces the warnings (§16).
 */
import { z } from "zod";

export const MAX_COMBINATIONS = 120;
export const MAX_PARAMS = 5;

export const paramRangeSchema = z.object({
  name: z.string().min(1).max(40),
  /** Numeric range (from ≤ to) or an explicit value list. */
  from: z.number().nullable().default(null),
  to: z.number().nullable().default(null),
  step: z.number().min(0).nullable().default(null),
  values: z.array(z.number()).max(20).nullable().default(null),
});
export type ParamRange = z.output<typeof paramRangeSchema>;

export const optimizationRequestSchema = z.object({
  strategyKey: z.string().min(2).max(60),
  datasetId: z.string().cuid(),
  /** ISO dates. inSampleEnd splits the range for IS/OOS validation (§16). */
  startDate: z.string(),
  endDate: z.string(),
  inSampleEnd: z.string().nullable().default(null),
  params: z.array(paramRangeSchema).min(1).max(MAX_PARAMS),
});

export type OptimizationRequest = z.output<typeof optimizationRequestSchema>;

/** Expand one range into its value list (bounded, deterministic order). */
export function expandRange(range: ParamRange): number[] {
  if (range.values && range.values.length > 0) return [...range.values].sort((a, b) => a - b);
  if (range.from == null || range.to == null) return [];
  if (range.from > range.to) return [];
  const step =
    range.step != null && range.step > 0 ? range.step : Math.max((range.to - range.from) / 4, 1);
  const values: number[] = [];
  const rounded = (v: number) => Math.round(v * 1e6) / 1e6;
  for (let v = range.from; v <= range.to + 1e-9 && values.length <= 40; v += step) {
    values.push(rounded(v));
  }
  return values;
}

/**
 * Cartesian product of the grid, CAPPED at MAX_COMBINATIONS (§16: prevent
 * runaway jobs). Throws with a useful message when the requested grid exceeds
 * the cap — the user must narrow the ranges.
 */
export function buildGrid(params: ParamRange[]): {
  combos: Record<string, number>[];
  capped: boolean;
} {
  const expanded = params.map((p) => ({ name: p.name, values: expandRange(p) }));
  for (const e of expanded) {
    if (e.values.length === 0) {
      throw new Error(`Parameter "${e.name}" has an empty range.`);
    }
  }
  let total = 1;
  for (const e of expanded) total *= e.values.length;
  if (total > MAX_COMBINATIONS) {
    throw new Error(
      `Grid produces ${total} combinations — the cap is ${MAX_COMBINATIONS}. Narrow the ranges or increase the step.`,
    );
  }
  const combos: Record<string, number>[] = [];
  const walk = (idx: number, current: Record<string, number>): void => {
    if (combos.length >= MAX_COMBINATIONS) return;
    if (idx === expanded.length) {
      combos.push({ ...current });
      return;
    }
    for (const v of expanded[idx].values) {
      current[expanded[idx].name] = v;
      walk(idx + 1, current);
    }
  };
  walk(0, {});
  return { combos, capped: total > combos.length };
}

/**
 * Parameter-stability analysis (§16): for each parameter, group combo results
 * by parameter value and report the spread of the objective (e.g. net profit)
 * — a WIDE spread around a single best value = curve fitting risk.
 */
export function parameterStability(
  params: string[],
  results: { params: Record<string, number>; objective: number }[],
): {
  name: string;
  valueSpread: { value: number; meanObjective: number; count: number }[];
  unstable: boolean;
}[] {
  return params.map((name) => {
    const byValue = new Map<number, number[]>();
    for (const r of results) {
      const v = r.params[name];
      if (v == null) continue;
      const arr = byValue.get(v) ?? [];
      arr.push(r.objective);
      byValue.set(v, arr);
    }
    const valueSpread = [...byValue.entries()]
      .map(([value, objectives]) => ({
        value,
        meanObjective:
          Math.round((objectives.reduce((a, b) => a + b, 0) / objectives.length) * 100) / 100,
        count: objectives.length,
      }))
      .sort((a, b) => a.value - b.value);
    const means = valueSpread.map((v) => v.meanObjective);
    if (means.length === 0) return { name, valueSpread, unstable: false };
    const max = Math.max(...means);
    const min = Math.min(...means);
    const spread = max - min;
    // Heuristic: unstable when the mean objective across neighboring parameter
    // values swings by more than 50% of the best value — the signature of a
    // knife-edge optimum (curve fitting) rather than a stable plateau.
    return { name, valueSpread, unstable: max !== 0 && Math.abs(spread / max) > 0.5 };
  });
}

/** Overfitting warnings shown with every optimization job (§16). */
export const OVERFITTING_WARNINGS: string[] = [
  "Optimized parameters are FITTED TO PAST DATA — they carry no guarantee of future performance.",
  "Testing many parameter combinations inflates the odds of a fluke result (multiple-testing bias).",
  "Best-grid results are often knife-edge: neighbors that barely differ can perform very differently (curve fitting).",
  "Small trade samples amplify every bias above — check the sample-size warnings on each run.",
  "Use the in-sample / out-of-sample split: parameters chosen on the in-sample period must be judged ONLY on the out-of-sample period.",
];
