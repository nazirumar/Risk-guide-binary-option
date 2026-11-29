/**
 * Phase 17 — deterministic scanner analytics over serialized rows.
 *
 * Daily buckets use the UTC date embedded in the ISO timestamp (no locale,
 * no Intl timezone). No money is handled here, so no Decimal is needed.
 */
import type { ScannerAnalyticsDTO } from "./types";

export interface ScannerAnalyticsRow {
  symbol: string;
  direction: string;
  status: string;
  decision: string;
  quality: string;
  score: number;
  riskStatus: string;
  createdAt: string;
  evaluatedAt: string;
  outcomeKind?: string | null;
}

/** Lookahead tolerance: 60_000 ms (one minute) for clock skew between worker
 * and web nodes. An evaluation timestamp after createdAt + 1 minute fails the
 * check; earlier/equal timestamps pass. */
const LOOKAHEAD_TOLERANCE_MS = 60_000;

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function increment(record: Record<string, number>, key: string): void {
  record[key] = (record[key] ?? 0) + 1;
}

function sortedRecord(record: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => compareText(a, b)));
}

function utcDay(timestamp: string): string | null {
  if (typeof timestamp !== "string" || timestamp.length < 10) return null;
  const day = timestamp.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

export function computeAnalytics(
  rows: ScannerAnalyticsRow[],
  alertsSent: number = 0,
): ScannerAnalyticsDTO {
  const safeRows = Array.isArray(rows) ? rows : [];
  const byDecision: Record<string, number> = {};
  const byQuality: Record<string, number> = {};
  const byDirection: Record<string, number> = {};
  const bySymbol = new Map<string, { count: number; total: number }>();
  const daily = new Map<string, { detected: number; ready: number; blocked: number }>();

  let dataIntegrityWarnings = 0;
  let lookaheadChecksPassed = 0;

  for (const row of safeRows) {
    increment(byDecision, row.decision || "UNKNOWN");
    increment(byQuality, row.quality || "UNKNOWN");
    increment(byDirection, row.direction || "UNKNOWN");

    const symbol = row.symbol || "UNKNOWN";
    const aggregate = bySymbol.get(symbol) ?? { count: 0, total: 0 };
    aggregate.count += 1;
    aggregate.total += Number.isFinite(row.score) ? row.score : 0;
    bySymbol.set(symbol, aggregate);

    const decision = String(row.decision ?? "").toUpperCase();
    const status = String(row.status ?? "").toUpperCase();
    const integrityProblem =
      decision === "BLOCKED" ||
      decision === "INSUFFICIENT_DATA" ||
      status === "BLOCKED" ||
      status === "INSUFFICIENT_DATA";
    if (integrityProblem) dataIntegrityWarnings += 1;

    const created = Date.parse(row.createdAt);
    const evaluated = Date.parse(row.evaluatedAt);
    if (
      Number.isFinite(created) &&
      Number.isFinite(evaluated) &&
      evaluated <= created + LOOKAHEAD_TOLERANCE_MS
    ) {
      lookaheadChecksPassed += 1;
    }

    const day = utcDay(row.createdAt);
    if (day) {
      const bucket = daily.get(day) ?? { detected: 0, ready: 0, blocked: 0 };
      bucket.detected += 1;
      if (status === "READY" || status === "ALERTED" || status === "VIEWED") bucket.ready += 1;
      if (decision === "BLOCKED" || status === "BLOCKED") bucket.blocked += 1;
      daily.set(day, bucket);
    }
  }

  const symbolRows = [...bySymbol.entries()]
    .sort(([a], [b]) => compareText(a, b))
    .map(([symbol, aggregate]) => ({
      symbol,
      count: aggregate.count,
      averageScore: aggregate.count === 0 ? 0 : round2(aggregate.total / aggregate.count),
    }));

  const dailyRows = [...daily.entries()]
    .sort(([a], [b]) => compareText(a, b))
    .map(([date, bucket]) => ({ date, ...bucket }));

  return {
    totalCandidates: safeRows.length,
    byDecision: sortedRecord(byDecision),
    byQuality: sortedRecord(byQuality),
    bySymbol: symbolRows,
    byDirection: sortedRecord(byDirection),
    daily: dailyRows,
    alertsSent: Number.isFinite(alertsSent) && alertsSent > 0 ? Math.floor(alertsSent) : 0,
    dataIntegrityWarnings,
    lookaheadChecksPassed,
  };
}

/** Documented tolerance exposed for tests/UI copy. */
export function lookaheadToleranceMs(): number {
  return LOOKAHEAD_TOLERANCE_MS;
}
