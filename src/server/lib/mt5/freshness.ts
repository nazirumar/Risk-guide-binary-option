/**
 * Phase 6 — Data freshness evaluation (§15/§16).
 *
 * Every piece of synchronized data carries its source and timestamp; these
 * pure helpers decide whether it may be treated as live. Stale data is
 * DISPLAYED as stale, never treated as live, and the risk engine refuses
 * approvals on stale inputs (no false approvals).
 */

export type Freshness = "LIVE" | "RECENT" | "STALE" | "UNKNOWN";

export interface FreshnessPolicy {
  /** Seconds under which data is considered live (fresh push). */
  liveSeconds: number;
  /** Seconds under which data is recent (usable with a visible badge). */
  recentSeconds: number;
}

export const DEFAULT_FRESHNESS: FreshnessPolicy = {
  liveSeconds: 60, // agent pushes every ~30-60s by default
  recentSeconds: 15 * 60, // older than 15 min = stale for risk purposes
};

export function evaluateFreshness(
  syncedAt: Date | string | null | undefined,
  now: Date = new Date(),
  policy: FreshnessPolicy = DEFAULT_FRESHNESS,
): Freshness {
  if (!syncedAt) return "UNKNOWN";
  const t = typeof syncedAt === "string" ? new Date(syncedAt) : syncedAt;
  if (Number.isNaN(t.getTime())) return "UNKNOWN";
  const ageSeconds = (now.getTime() - t.getTime()) / 1000;
  if (ageSeconds < 0) return "LIVE"; // future timestamps are clock skew, treat as live
  if (ageSeconds <= policy.liveSeconds) return "LIVE";
  if (ageSeconds <= policy.recentSeconds) return "RECENT";
  return "STALE";
}

export interface FreshnessReport {
  freshness: Freshness;
  ageSeconds: number | null;
  /** Human label for the UI, e.g. "LIVE · 12s ago" / "STALE · 2h 3m ago". */
  label: string;
}

export function freshnessReport(
  syncedAt: Date | string | null | undefined,
  now: Date = new Date(),
  policy: FreshnessPolicy = DEFAULT_FRESHNESS,
): FreshnessReport {
  const f = evaluateFreshness(syncedAt, now, policy);
  if (f === "UNKNOWN") return { freshness: f, ageSeconds: null, label: "No sync yet" };
  const t = typeof syncedAt === "string" ? new Date(syncedAt) : syncedAt;
  if (!t || Number.isNaN(t.getTime()))
    return { freshness: "UNKNOWN", ageSeconds: null, label: "No sync yet" };
  const ageSeconds = Math.max(0, Math.floor((now.getTime() - t.getTime()) / 1000));
  const h = Math.floor(ageSeconds / 3600);
  const m = Math.floor((ageSeconds % 3600) / 60);
  const s = ageSeconds % 60;
  const ago = h > 0 ? `${h}h ${m}m ago` : m > 0 ? `${m}m ${s}s ago` : `${s}s ago`;
  return { freshness: f, ageSeconds, label: `${f} · ${ago}` };
}

/** True when a risk evaluation may RUN (never stale); §16 "no false approvals". */
export function isFreshEnoughForRisk(freshness: Freshness): boolean {
  return freshness === "LIVE" || freshness === "RECENT";
}
