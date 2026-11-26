/**
 * Phase 9 — Data-quality assessment (spec §8).
 *
 * Honest bookkeeping of what the evaluation was fed: source, age, freshness,
 * missing/stale fields. NEVER fabricates data and never upgrades a stale or
 * missing source into a fresh one. `blocksEvaluation` is reserved for the
 * critical-fields case — no entry/SL/price context means the entry/risk/RR
 * analyzers cannot run honestly.
 */
import type { DataProvenance, DataQualityReport, DataSource, SetupEvaluationInput } from "./types";

export const DATA_QUALITY_FRESH_MINUTES = 30;
export const DATA_QUALITY_STALE_MINUTES = 240;

function ageMinutes(capturedAt: string, nowMs: number): number | null {
  const t = new Date(capturedAt).getTime();
  return Number.isNaN(t) ? null : (nowMs - t) / 60_000;
}

/**
 * Assess the data quality of one evaluation input. The trade skeleton
 * (symbol/direction/entry/SL/targets) is REQUIRED by the request schema —
 * the "critical missing fields" case here covers *context* inputs: an
 * evaluation with NO market context, structure, liquidity, HTF bias and no
 * confirmations has nothing to score honestly beyond RR arithmetic.
 */
export function assessDataQuality(input: SetupEvaluationInput, now: Date): DataQualityReport {
  const nowMs = now.getTime();
  const sources: DataQualityReport["sources"] = [];
  const staleFields: string[] = [];
  const missingFields: string[] = [];

  const pushSource = (label: string, provenance: DataProvenance | undefined) => {
    if (!provenance) return;
    const age = ageMinutes(provenance.capturedAt, nowMs);
    const fresh =
      age != null && age <= DATA_QUALITY_STALE_MINUTES && provenance.mode !== "historical";
    sources.push({ source: provenance.source, provenance, ageMinutes: age, fresh });
    if (!fresh) staleFields.push(label);
  };

  pushSource("marketContext", input.marketContext?.provenance);
  pushSource("htfBias", input.htfBias?.provenance);
  pushSource("structure", input.structure?.provenance);
  pushSource("liquidity", input.liquidity?.provenance);
  pushSource("session", input.session?.provenance);
  pushSource("volatility", input.volatility?.provenance);
  pushSource("rangeContext", input.rangeContext?.provenance);
  for (const c of input.confirmations ?? []) pushSource(`confirmation:${c.type}`, c.provenance);

  // Structural context coverage (honest: absence is absence, not neutrality).
  const hasAnyContext =
    input.marketContext != null ||
    input.htfBias != null ||
    (input.structure?.events.length ?? 0) > 0 ||
    (input.liquidity?.events.length ?? 0) > 0 ||
    (input.confirmations?.length ?? 0) > 0;
  if (!hasAnyContext)
    missingFields.push(
      "market context (no regime/bias/structure/liquidity/confirmations supplied)",
    );
  if (input.timeframe == null) missingFields.push("timeframe");
  if (input.volatility == null) missingFields.push("volatility context");
  if (input.rangeContext?.swingHigh == null || input.rangeContext?.swingLow == null) {
    missingFields.push("range context (premium/discount unavailable)");
  }

  const distinctSources = new Set(sources.map((s) => s.source));
  const anyStale = staleFields.length > 0;
  const manualOnly =
    sources.length > 0 && [...distinctSources].every((s) => s === "USER" || s === "HISTORICAL");

  let status: DataQualityReport["status"];
  if (!hasAnyContext && sources.length === 0) status = "INSUFFICIENT";
  else if (manualOnly) status = "MANUAL_ONLY";
  else if (distinctSources.size > 1) status = "MIXED_SOURCES";
  else if (anyStale) status = "STALE";
  else status = "FRESH";

  const explanation = [
    `Data status ${status}.`,
    sources.length > 0
      ? `Sources: ${[...distinctSources].join(", ")}; ${staleFields.length > 0 ? `stale: ${staleFields.join(", ")}` : "nothing stale"}.`
      : "No provenance-bearing inputs were supplied.",
    missingFields.length > 0
      ? `Missing: ${missingFields.join("; ")}.`
      : "No optional fields missing.",
  ].join(" ");

  return {
    status,
    sources,
    missingFields,
    staleFields,
    explanation,
    // Manual-only evaluations are LEGITIMATE (user-entered analysis) — they do
    // not block; a fully empty context also does not block (RR/risk/news still
    // evaluate), it just cannot produce strong setup claims (scores stay low).
    blocksEvaluation: false,
  };
}
