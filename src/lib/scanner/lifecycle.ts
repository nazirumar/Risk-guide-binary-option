/**
 * Phase 17 — candidate lifecycle transitions (pure, deterministic).
 *
 * Priority: DISMISSED > INVALIDATED > EXPIRED > stale data > blocked >
 * insufficient data > waiting > pinned > alerted > viewed > ready. A blocked
 * or insufficient-data evaluation can never be promoted to READY.
 */
import { parseTimeframe, timeframeMinutes } from "@/lib/market-data/timeframes";
import { SCANNER_EXPIRY_MULTIPLIER } from "./defaults";
import type {
  ScannerDecision,
  ScannerLifecycleEvent,
  ScannerQuality,
  ScannerStatus,
} from "./types";

/** Slowest configured timeframe × SCANNER_EXPIRY_MULTIPLIER (default 2×). */
export function expiryFor(timeframes: readonly string[], now: Date): Date {
  const minutes = (Array.isArray(timeframes) ? timeframes : [])
    .map((tf) => parseTimeframe(typeof tf === "string" ? tf : ""))
    .filter((tf): tf is NonNullable<typeof tf> => tf !== null)
    .map((tf) => timeframeMinutes(tf))
    .filter((value) => Number.isFinite(value) && value > 0);
  const slowest = minutes.length > 0 ? Math.max(...minutes) : 5;
  const base = Number.isFinite(now?.getTime()) ? now.getTime() : Date.now();
  return new Date(base + slowest * 60_000 * SCANNER_EXPIRY_MULTIPLIER);
}

/** Missing/invalid expiry is treated as expired — never silently fresh. */
export function isExpired(
  candidate: {
    expiresAt?: string | null | Date;
    lastEvaluatedAt?: string | null | Date;
  },
  now: Date,
): boolean {
  const raw = candidate?.expiresAt;
  const expiresAt = raw instanceof Date ? raw.getTime() : Date.parse(String(raw ?? ""));
  if (!Number.isFinite(expiresAt)) return true;
  const nowMs = Number.isFinite(now?.getTime()) ? now.getTime() : Date.now();
  return nowMs >= expiresAt;
}

export interface ScannerLifecycleInput {
  decision: ScannerDecision;
  quality: ScannerQuality;
  riskStatus: string;
  newsStatus: string;
  dataStatus: string;
  confirmationPending: boolean;
  pinned: boolean;
  dismissed: boolean;
  expired: boolean;
  invalidated: boolean;
  now: Date;
  /** Optional context supplied by callers holding an existing candidate. */
  alerted?: boolean;
  viewed?: boolean;
  status?: ScannerStatus;
  expiresAt?: string | null;
  lastEvaluatedAt?: string | null;
}

export interface ScannerLifecycleDecision {
  status: ScannerStatus;
  events: ScannerLifecycleEvent[];
  reason: string;
}

function isBlocked(value: unknown): boolean {
  return typeof value === "string" && /BLOCK|REJECT/i.test(value);
}

function isInsufficient(value: unknown): boolean {
  return typeof value === "string" && /INSUFFICIENT|NO_DATA|MISSING|UNAVAILABLE/i.test(value);
}

function isStale(value: unknown): boolean {
  return typeof value === "string" && /STALE|DISCONNECTED|UNUSABLE|INCOMPLETE/i.test(value);
}

function result(
  status: ScannerStatus,
  events: ScannerLifecycleEvent[],
  reason: string,
  previous?: ScannerStatus,
): ScannerLifecycleDecision {
  const recovered =
    previous === "BLOCKED" || previous === "INSUFFICIENT_DATA" || previous === "EXPIRED";
  const canRecover =
    status === "READY" || status === "WAITING_FOR_CONFIRMATION" || status === "FORMING";
  const finalEvents: ScannerLifecycleEvent[] = [
    ...new Set([
      ...(recovered && canRecover ? (["DATA_RECOVERED"] as ScannerLifecycleEvent[]) : []),
      ...events,
    ]),
  ];
  return { status, events: finalEvents, reason };
}

export function decideLifecycle(input: ScannerLifecycleInput): ScannerLifecycleDecision {
  const decision = input.decision;
  const quality = input.quality;
  const previous = input.status;
  const alerted = input.alerted === true || previous === "ALERTED";
  const viewed = input.viewed === true || previous === "VIEWED";
  const expired =
    input.expired === true ||
    (input.expiresAt != null &&
      isExpired(
        { expiresAt: input.expiresAt, lastEvaluatedAt: input.lastEvaluatedAt ?? null },
        input.now,
      ));
  const nowMs = Number.isFinite(input.now?.getTime()) ? input.now.getTime() : Date.now();
  const lastEvaluated = Date.parse(String(input.lastEvaluatedAt ?? ""));
  const staleBecauseOld =
    Number.isFinite(lastEvaluated) && nowMs >= lastEvaluated + 7 * 24 * 60 * 60 * 1000;
  const blocked =
    decision === "BLOCKED" || isBlocked(input.riskStatus) || isBlocked(input.newsStatus);
  const insufficient =
    decision === "INSUFFICIENT_DATA" ||
    isInsufficient(input.riskStatus) ||
    isInsufficient(input.newsStatus) ||
    isInsufficient(input.dataStatus) ||
    quality === "INSUFFICIENT_DATA";

  if (input.dismissed) {
    return result("DISMISSED", ["DISMISSED"], "User dismissed this candidate.", previous);
  }
  if (input.invalidated) {
    return result("INVALIDATED", ["INVALIDATED"], "Setup conditions were invalidated.", previous);
  }
  if (expired) {
    return result("EXPIRED", ["EXPIRED"], "Candidate passed its time-based expiry.", previous);
  }
  if (isStale(input.dataStatus) || staleBecauseOld) {
    return result(
      "INSUFFICIENT_DATA",
      ["DATA_STALE"],
      "Market data is stale or unusable.",
      previous,
    );
  }
  if (blocked) {
    const events: ScannerLifecycleEvent[] = isBlocked(input.riskStatus)
      ? ["RISK_BLOCKED"]
      : isBlocked(input.newsStatus)
        ? ["NEWS_BLOCKED"]
        : ["RE_EVALUATED"];
    return result("BLOCKED", events, "A hard risk/news gate blocked this setup.", previous);
  }
  if (insufficient) {
    return result(
      "INSUFFICIENT_DATA",
      ["RE_EVALUATED"],
      "Required data or news evaluation is missing.",
      previous,
    );
  }
  if (input.confirmationPending || decision === "WATCH" || decision === "NO_TRADE") {
    return result(
      "WAITING_FOR_CONFIRMATION",
      ["CONFIRMATION_PENDING"],
      "Entry confirmation has not been observed yet.",
      previous,
    );
  }
  if (input.pinned) {
    return result("PINNED", ["PINNED"], "User pinned this candidate for follow-up.", previous);
  }
  if (alerted) {
    return result(
      "ALERTED",
      ["ALERT_SENT"],
      "An alert has already been sent for this candidate.",
      previous,
    );
  }
  if (viewed) {
    return result("VIEWED", ["VIEWED"], "Candidate has been reviewed by the user.", previous);
  }

  const tradeable =
    (decision === "TRADE_CANDIDATE" || decision === "TRADE_CANDIDATE_WITH_WARNINGS") &&
    quality !== "INVALID" &&
    !blocked &&
    !insufficient;
  if (tradeable) {
    return result(
      "READY",
      ["ENTRY_CONFIRMED"],
      "All hard gates passed and entry confirmation was observed.",
      previous,
    );
  }
  return result(
    "WAITING_FOR_CONFIRMATION",
    ["RE_EVALUATED"],
    "Evidence is not sufficient to promote this candidate to ready.",
    previous,
  );
}

/** Exposed for deterministic expiry labels in the UI. */
export function expiryMultiplier(): number {
  return SCANNER_EXPIRY_MULTIPLIER;
}
