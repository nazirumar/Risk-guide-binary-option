/**
 * Phase 5 — Trading session analytics (spec §11).
 *
 * Reuses the VERIFIED Phase 22 DST-aware classifier (`src/lib/news/
 * sessions.ts` — London/NY boundaries follow local time via Intl, so BST/
 * EDT transitions are handled; Tokyo has no DST). Adds:
 *   - custom session definitions (user windows, evaluated in the USER's
 *     timezone — the window moves with the tz, not the device clock);
 *   - per-session aggregates with SAMPLE SIZES (§9: no claim without n).
 *
 * Priority: overlap windows first (most specific), then custom sessions,
 * then the standard majors, then OFF_HOURS.
 */
import { classifyTradeBySession, SESSION_DEFINITIONS, type SessionKey } from "@/lib/news/sessions";
import type { AnalyticsTradeInput } from "./metrics";
import { computeForexMetrics, type CoreMetrics } from "./metrics";

export interface CustomSessionDef {
  key: string;
  label: string;
  /** Minutes-from-local-midnight window in the USER's timezone. */
  startMin: number;
  endMin: number;
}

export const DEFAULT_CUSTOM_SESSIONS: CustomSessionDef[] = [];

/** User-timezone minutes-since-local-midnight for an instant. */
function localMinutes(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  return (h % 24) * 60 + m;
}

function withinWindow(min: number, start: number, end: number): boolean {
  if (start === end) return false;
  if (start < end) return min >= start && min < end;
  return min >= start || min < end; // wraps midnight
}

export type ResolvedSession = SessionKey | "OFF_HOURS" | string; // string = custom key

/**
 * Classify one trade's entry session. Custom windows (user timezone) take
 * precedence over the standard DST-aware majors; overlaps still win first.
 */
export function resolveSession(
  openedAt: Date,
  opts: { userTimeZone?: string; customSessions?: readonly CustomSessionDef[] } = {},
): ResolvedSession {
  if (opts.userTimeZone && opts.customSessions && opts.customSessions.length > 0) {
    const min = localMinutes(openedAt, opts.userTimeZone);
    for (const cs of opts.customSessions) {
      if (withinWindow(min, cs.startMin, cs.endMin)) return cs.key;
    }
  }
  const standard = classifyTradeBySession(openedAt);
  return standard;
}

export interface SessionRow {
  session: string;
  label: string;
  trades: number;
  wins: number;
  losses: number;
  winRate: number | null;
  netPnl: number;
  avgR: number | null;
  expectancy: number | null;
  avgHoldingMinutes: number | null;
  /** True when n is too small to trust (n < 5). */
  lowSample: boolean;
}

/**
 * Per-session breakdown with sample sizes. Sessions with ZERO trades are
 * omitted; sessions with trades but insufficient n carry `lowSample`.
 */
export function sessionBreakdown(
  trades: readonly (AnalyticsTradeInput & { session?: string | null })[],
  opts: { userTimeZone?: string; customSessions?: readonly CustomSessionDef[] } = {},
): SessionRow[] {
  const groups = new Map<string, (AnalyticsTradeInput & { session?: string | null })[]>();
  for (const t of trades) {
    const key = t.session ?? resolveSession(t.openedAt, opts);
    const arr = groups.get(key) ?? [];
    arr.push(t);
    groups.set(key, arr);
  }

  const rows: SessionRow[] = [];
  for (const [key, group] of [...groups.entries()].sort()) {
    const m = computeForexMetrics(group);
    const label =
      SESSION_DEFINITIONS[key as SessionKey]?.label ??
      (opts.customSessions ?? []).find((c) => c.key === key)?.label ??
      key;
    const holding = group
      .filter((t) => t.closedAt !== null)
      .map((t) => ((t.closedAt as Date).getTime() - t.openedAt.getTime()) / 60_000);
    rows.push({
      session: key,
      label,
      trades: m.sampleSize,
      wins: m.wins,
      losses: m.losses,
      winRate: m.winRate,
      netPnl: m.netProfit,
      avgR: m.averageR,
      expectancy: m.expectancyPerTrade,
      avgHoldingMinutes:
        holding.length > 0 ? holding.reduce((a, b) => a + b, 0) / holding.length : null,
      lowSample: m.sampleSize < 5,
    });
  }
  return rows;
}

/** Convenience: attach the resolved session to trades (used by the action layer). */
export function withResolvedSessions<T extends AnalyticsTradeInput>(
  trades: readonly T[],
  opts: { userTimeZone?: string; customSessions?: readonly CustomSessionDef[] } = {},
): (T & { session: string })[] {
  return trades.map((t) => ({ ...t, session: resolveSession(t.openedAt, opts) }));
}

export type { CoreMetrics };
