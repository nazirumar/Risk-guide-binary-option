/**
 * Phase 6 — Position reconciliation (§13).
 *
 * Compares the broker's CURRENT position snapshot against the stored import
 * and decides transitions — with the §13 safety rule: rows are NEVER deleted
 * because a snapshot misses them. Absence alone → STALE. Closure is
 * confirmed ONLY by reliable evidence (an OUT/INOUT deal for the position
 * id) → INACTIVE. Journal trades (user-created) are untouched either way.
 */
import type { PositionStatus } from "@/lib/forex-journal";

export interface ReconcileSnapshotPosition {
  ticket: string;
  positionId?: string | null;
  symbol: string;
  volumeLots: string;
}

export interface ReconcileStoredPosition {
  ticket: string;
  positionId?: string | null;
  symbol: string;
  volumeLots: string;
  status: string;
  seenAbsentCount: number;
}

export interface ReconcileClosedDeal {
  /** MT5 positionId the OUT/INOUT deal belongs to. */
  positionId: string;
  ticket?: string | null;
}

export interface ReconcileDecision {
  ticket: string;
  action: "KEEP_OPEN" | "MARK_STALE" | "MARK_INACTIVE" | "UPDATE" | "INSERT";
  reason: string;
  /** Non-null when volume drifts between snapshot and stored import. */
  volumeDrift?: { stored: string; snapshot: string };
}

const ABSENCE_STALE_THRESHOLD = 3;

/**
 * Pure reconciliation. Missing stored positions are INSERTs; matching
 * tickets with different volume are UPDATEs (drift reported); absent-from-
 * snapshot positions become STALE (evidence-free) or INACTIVE when deals
 * prove closure.
 */
export function reconcilePositions(
  snapshot: readonly ReconcileSnapshotPosition[],
  stored: readonly ReconcileStoredPosition[],
  closedDeals: readonly ReconcileClosedDeal[] = [],
  opts: { absenceThreshold?: number } = {},
): ReconcileDecision[] {
  const threshold = opts.absenceThreshold ?? ABSENCE_STALE_THRESHOLD;
  const snapshotByTicket = new Map(snapshot.map((p) => [p.ticket, p]));
  const storedByTicket = new Map(stored.map((p) => [p.ticket, p]));
  const closedPositionIds = new Set(closedDeals.map((d) => d.positionId));
  const closedTickets = new Set(
    closedDeals.map((d) => d.ticket).filter((t): t is string => Boolean(t)),
  );

  const decisions: ReconcileDecision[] = [];

  // 1. Snapshot positions vs stored.
  for (const sp of snapshot) {
    const st = storedByTicket.get(sp.ticket);
    if (!st) {
      decisions.push({
        ticket: sp.ticket,
        action: "INSERT",
        reason: "Position exists on the broker but is not imported yet.",
      });
      continue;
    }
    const drift = sp.volumeLots !== st.volumeLots;
    if (drift) {
      decisions.push({
        ticket: sp.ticket,
        action: "UPDATE",
        reason: `Volume changed on the broker (partial close/extension): ${st.volumeLots} → ${sp.volumeLots}.`,
        volumeDrift: { stored: st.volumeLots, snapshot: sp.volumeLots },
      });
      continue;
    }
    if (st.status !== "OPEN") {
      decisions.push({
        ticket: sp.ticket,
        action: "UPDATE",
        reason: `Position reappeared on the broker while stored as ${st.status} — restoring OPEN.`,
      });
      continue;
    }
    decisions.push({
      ticket: sp.ticket,
      action: "KEEP_OPEN",
      reason: "Snapshot matches the import.",
    });
  }

  // 2. Stored positions absent from the snapshot.
  for (const st of stored) {
    if (snapshotByTicket.has(st.ticket)) continue;
    const provedClosed = closedPositionIds.has(st.positionId ?? "") || closedTickets.has(st.ticket);
    if (provedClosed) {
      decisions.push({
        ticket: st.ticket,
        action: "MARK_INACTIVE",
        reason:
          "Absent from the snapshot AND a closing deal (OUT/INOUT) exists — reliable closure evidence.",
      });
      continue;
    }
    if (st.status === "OPEN") {
      decisions.push({
        ticket: st.ticket,
        action: "MARK_STALE",
        reason: `Absent from the latest snapshot with no closing deal yet (absence ${st.seenAbsentCount + 1}/${threshold}) — flagged, NOT deleted.`,
      });
      continue;
    }
    if (st.status === "STALE") {
      decisions.push({
        ticket: st.ticket,
        action: "MARK_STALE",
        reason: `Absence streak continues (${st.seenAbsentCount + 1}/${threshold}) — still not treated as closed without deal evidence.`,
      });
      continue;
    }
    decisions.push({
      ticket: st.ticket,
      action: "KEEP_OPEN",
      reason: `Status ${st.status} preserved (only deal evidence closes a position).`,
    });
  }

  return decisions;
}

/**
 * Map a reconciliation status to the RiskGuard journal lifecycle status used
 * by the Phase 5 engine (imported positions are NOT journal trades — this is
 * only for cross-view display).
 */
export function toJournalStatusView(status: string): PositionStatus | "UNKNOWN" {
  switch (status) {
    case "OPEN":
      return "OPEN";
    case "STALE":
      return "OPEN"; // still (probably) open — stale visibility is a separate flag
    case "INACTIVE":
      return "CLOSED";
    default:
      return "UNKNOWN";
  }
}
