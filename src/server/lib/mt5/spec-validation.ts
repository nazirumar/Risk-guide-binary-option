/**
 * Phase 6 — Symbol specification validation gate (§9).
 *
 * A spec is accepted only when the fields that MATTER for the Phase 3
 * calculation engine are present and sane. A malformed or incomplete push
 * NEVER overwrites a valid stored spec — it is recorded as INCOMPLETE or
 * REJECTED and the current version stays untouched.
 */
import Decimal from "decimal.js";

export interface SpecCandidate {
  symbolRaw: string;
  contractSize: string | null;
  digits: number | null;
  point: string | null;
  tickSize: string | null;
  tickValue: string | null;
  volumeMin: string | null;
  volumeMax: string | null;
  volumeStep: string | null;
  tradeMode: string | null;
  base: string | null;
  quote: string | null;
}

export type SpecValidation = "VALID" | "INCOMPLETE" | "REJECTED";

export interface SpecValidationResult {
  status: SpecValidation;
  /** Human reasons (stored with the revision / surfaced in the UI). */
  messages: string[];
  /** Normalized fields safe to persist (only when status = VALID). */
  fields: {
    contractSize: string | null;
    digits: number | null;
    point: string | null;
    tickSize: string | null;
    tickValue: string | null;
    volumeMin: string | null;
    volumeMax: string | null;
    volumeStep: string | null;
    tradeMode: string | null;
    base: string | null;
    quote: string | null;
  };
}

const positive = (v: string | null): boolean => {
  if (v == null) return false;
  const d = new Decimal(v);
  return d.isFinite() && d.greaterThan(0);
};

/**
 * Validate one candidate spec.
 * REJECTED: contractSize/point/tickSize present but nonsensical (≤ 0 or
 *           non-numeric) — never store garbage.
 * INCOMPLETE: missing contractSize OR point OR tickSize (engine-critical).
 * VALID: engine-critical fields present + sane; everything else optional.
 */
export function validateSymbolSpec(candidate: SpecCandidate): SpecValidationResult {
  const messages: string[] = [];

  const bad = (label: string, v: string | null) =>
    v != null && !positive(v) && new Decimal(v).toString() !== "0";
  for (const [label, v] of [
    ["contractSize", candidate.contractSize],
    ["point", candidate.point],
    ["tickSize", candidate.tickSize],
    ["tickValue", candidate.tickValue],
    ["volumeMin", candidate.volumeMin],
    ["volumeStep", candidate.volumeStep],
  ] as const) {
    if (bad(label, v)) messages.push(`${label} is present but not a positive number (${v}).`);
  }
  if (messages.length > 0) {
    return { status: "REJECTED", messages, fields: emptyFields() };
  }

  const missingCritical = [
    !positive(candidate.contractSize) && "contractSize",
    !positive(candidate.point) && "point",
    !positive(candidate.tickSize) && "tickSize",
  ].filter(Boolean) as string[];
  if (missingCritical.length > 0) {
    messages.push(
      `Engine-critical field(s) missing: ${missingCritical.join(", ")} — current spec preserved.`,
    );
    return { status: "INCOMPLETE", messages, fields: emptyFields() };
  }

  if (candidate.volumeMin != null && candidate.volumeMax != null) {
    const vmin = new Decimal(candidate.volumeMin);
    const vmax = new Decimal(candidate.volumeMax);
    if (vmin.greaterThan(vmax)) {
      messages.push(`volumeMin (${candidate.volumeMin}) > volumeMax (${candidate.volumeMax}).`);
      return { status: "REJECTED", messages, fields: emptyFields() };
    }
  }

  return {
    status: "VALID",
    messages: ["Spec accepted."],
    fields: {
      contractSize: candidate.contractSize,
      digits:
        candidate.digits != null && Number.isFinite(candidate.digits)
          ? Math.max(0, Math.min(10, Math.trunc(candidate.digits)))
          : null,
      point: candidate.point,
      tickSize: candidate.tickSize,
      tickValue: candidate.tickValue,
      volumeMin: candidate.volumeMin,
      volumeMax: candidate.volumeMax,
      volumeStep: candidate.volumeStep,
      tradeMode: candidate.tradeMode,
      base: candidate.base?.trim().toUpperCase() || null,
      quote: candidate.quote?.trim().toUpperCase() || null,
    },
  };
}

function emptyFields(): SpecValidationResult["fields"] {
  return {
    contractSize: null,
    digits: null,
    point: null,
    tickSize: null,
    tickValue: null,
    volumeMin: null,
    volumeMax: null,
    volumeStep: null,
    tradeMode: null,
    base: null,
    quote: null,
  };
}

/** Fields whose change justifies a new spec VERSION (meaningful for calc). */
const VERSIONED_FIELDS = [
  "contractSize",
  "digits",
  "point",
  "tickSize",
  "tickValue",
  "volumeMin",
  "volumeMax",
  "volumeStep",
  "tradeMode",
] as const;

/** Compute the field-level change map between two stored specs. */
export function specChanges(
  before: Partial<Record<(typeof VERSIONED_FIELDS)[number], string | number | null>>,
  after: Partial<Record<(typeof VERSIONED_FIELDS)[number], string | number | null>>,
): Record<string, { from: string | number | null; to: string | number | null }> {
  const changes: Record<string, { from: string | number | null; to: string | number | null }> = {};
  for (const f of VERSIONED_FIELDS) {
    const a = before[f] ?? null;
    const b = after[f] ?? null;
    const sa = a == null ? null : String(a);
    const sb = b == null ? null : String(b);
    if (sa !== sb) changes[f] = { from: sa, to: sb };
  }
  return changes;
}
