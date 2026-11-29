/**
 * Phase 17 — deterministic identity/dedupe keys for the Forex Market Scanner.
 *
 * Browser-safe: no `crypto`, no Node imports, no clock/randomness. Keys are
 * stable across process restarts because they are derived only from canonical
 * JSON of the supplied values (recursively sorted object keys, type-tagged
 * leaves). FNV-1a (four independent 32-bit lanes) is used as a stable,
 * deterministic digest — these are dedupe identifiers, not security hashes.
 */
import type { ScannerEvaluationInput, ScannerSetupIdentity } from "./types";

const FNV_PRIME = 0x01000193;
const FNV_LANES = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35] as const;

function compareText(a: string, b: string): number {
  // Code-unit ordering is locale-independent (unlike localeCompare).
  return a < b ? -1 : a > b ? 1 : 0;
}

function canonicalize(value: unknown, seen: WeakSet<object>): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";

  const type = typeof value;
  if (type === "string") return `s:${JSON.stringify(value)}`;
  if (type === "boolean") return value ? "b:1" : "b:0";
  if (type === "number") {
    const n = value as number;
    // -0 and 0 must hash identically; NaN/Infinity stay stable and explicit.
    return `n:${Object.is(n, -0) ? "0" : String(n)}`;
  }
  if (type === "bigint") return `i:${(value as bigint).toString()}`;
  if (type === "symbol") return `y:${String((value as symbol).description ?? "")}`;
  if (type === "function") return "f:anonymous";

  const obj = value as object;
  if (seen.has(obj)) return "circular";
  seen.add(obj);

  let out: string;
  if (obj instanceof Date) {
    out = `d:${Number.isNaN(obj.getTime()) ? "invalid" : obj.toISOString()}`;
  } else if (Array.isArray(obj)) {
    out = `a[${obj.map((item) => canonicalize(item, seen)).join(",")}]`;
  } else if (obj instanceof Map) {
    const entries = [...obj.entries()]
      .map(([k, v]) => [canonicalize(k, seen), canonicalize(v, seen)] as const)
      .sort((a, b) => compareText(a[0], b[0]));
    out = `m{${entries.map(([k, v]) => `${k}:${v}`).join(",")}}`;
  } else if (obj instanceof Set) {
    const values = [...obj.values()].map((v) => canonicalize(v, seen)).sort(compareText);
    out = `q{${values.join(",")}}`;
  } else {
    const record = obj as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((k) => record[k] !== undefined)
      .sort(compareText);
    out = `o{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(record[k], seen)}`).join(",")}}`;
  }

  seen.delete(obj);
  return out;
}

/** Stable, browser-safe digest of any JSON-like value. Never uses the clock. */
export function stableHash(input: unknown): string {
  const text = canonicalize(input, new WeakSet<object>());
  let result = "";
  for (const seed of FNV_LANES) {
    let hash = seed >>> 0;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, FNV_PRIME) >>> 0;
    }
    result += hash.toString(16).padStart(8, "0");
  }
  return result;
}

function identityText(value: unknown): string {
  return typeof value === "string" ? value.trim().toUpperCase() : "";
}

function anchor(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Canonical identity of one setup (symbol + strategy + direction + anchor). */
export function setupIdentityOf(input: ScannerSetupIdentity): string {
  return stableHash({
    symbol: identityText(input?.symbol),
    strategyId: identityText(input?.strategyId),
    strategyVersion: identityText(input?.strategyVersion),
    direction: identityText(input?.direction),
    timeframe: identityText(input?.timeframe),
    setupKind: identityText(input?.setupKind),
    anchorTime: anchor(input?.anchorTime),
  });
}

/** Candidate-level dedupe key: one setup identity per symbol/strategy/anchor. */
export function candidateDedupeKey(input: ScannerSetupIdentity): string {
  return `candidate:${setupIdentityOf(input)}`;
}

/**
 * Evaluation dedupe key. Includes the evaluated instant, the immutable
 * strategy definition hash, sorted timeframes and the scoring config — never
 * raw evidence rows, so re-processing the same input cannot create duplicates.
 */
export function evaluationDedupeKey(input: ScannerEvaluationInput): string {
  return `evaluation:${stableHash({
    symbol: identityText(input?.symbol),
    evaluatedAt: typeof input?.evaluatedAt === "string" ? input.evaluatedAt : "",
    identity: setupIdentityOf(input?.identity as ScannerSetupIdentity),
    strategyId: identityText(input?.strategy?.strategyId),
    strategyVersion: identityText(input?.strategy?.strategyVersion),
    definitionHash: identityText(input?.strategy?.definitionHash),
    timeframes: [...(Array.isArray(input?.timeframes) ? input.timeframes : [])]
      .map(identityText)
      .filter(Boolean)
      .sort(compareText),
    config: input?.config ?? null,
  })}`;
}

/** Alert dedupe key: one alert per (kind, candidate, time bucket). */
export function alertDedupeKey(
  kind: string,
  candidateDedupeKey: string,
  bucketMs: number,
  nowMs: number,
): string {
  const bucket = Number.isFinite(bucketMs) && bucketMs > 0 ? Math.floor(bucketMs) : 60_000;
  const instant = Number.isFinite(nowMs) ? nowMs : 0;
  return `alert:${stableHash({
    kind: identityText(kind),
    candidate: identityText(candidateDedupeKey),
    bucketMs: bucket,
    bucketStart: Math.floor(instant / bucket) * bucket,
  })}`;
}
