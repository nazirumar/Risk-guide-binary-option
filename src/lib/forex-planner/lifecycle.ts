/**
 * Phase 7 — Trade-plan lifecycle (spec §6).
 *
 * Pure, deterministic transition rules — no DB, no React. The server layer
 * (src/server/actions/forex-planner.ts) enforces these transitions and records
 * the history; a client can never push a plan into a status the machine
 * forbids. The expected workflow is
 *
 *   DRAFT → READY → ACTIVE → EXECUTED → REVIEWED
 *
 * with the alternative outcomes MISSED / CANCELLED / EXPIRED. A BLOCKED plan
 * stays blocked until the underlying risk conditions are corrected AND a
 * server-side re-evaluation passes — `toReady` is therefore only reachable
 * through the validation path, never by a bare status edit.
 */

export const TRADE_PLAN_STATUSES = [
  "DRAFT",
  "READY",
  "BLOCKED",
  "ACTIVE",
  "EXECUTED",
  "MISSED",
  "CANCELLED",
  "EXPIRED",
  "REVIEWED",
] as const;

export type TradePlanStatus = (typeof TRADE_PLAN_STATUSES)[number];

/**
 * Allowed transitions. Every transition except BLOCKED→READY / *→READY is a
 * plain user action; READY is entered only via server-side risk validation.
 * DRAFT↔BLOCKED lets the trader fix inputs after a block without losing the
 * record; terminal states allow nothing.
 */
const TRANSITIONS: Record<TradePlanStatus, readonly TradePlanStatus[]> = {
  DRAFT: ["DRAFT", "READY", "BLOCKED", "CANCELLED", "EXPIRED"],
  BLOCKED: ["DRAFT", "READY", "CANCELLED", "EXPIRED"],
  READY: ["READY", "DRAFT", "BLOCKED", "ACTIVE", "CANCELLED", "EXPIRED"],
  ACTIVE: ["ACTIVE", "READY", "EXECUTED", "MISSED", "CANCELLED", "EXPIRED"],
  EXECUTED: ["EXECUTED", "REVIEWED"],
  REVIEWED: [],
  MISSED: [],
  CANCELLED: [],
  EXPIRED: [],
};

export class TradePlanLifecycleError extends Error {
  constructor(
    public code: "INVALID_TRANSITION",
    message: string,
  ) {
    super(message);
    this.name = "TradePlanLifecycleError";
  }
}

/** May the plan move from `from` to `to`? */
export function canTransition(from: TradePlanStatus, to: TradePlanStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Guarded transition — throws with a human explanation when forbidden. */
export function assertTransition(from: TradePlanStatus, to: TradePlanStatus): void {
  if (!canTransition(from, to)) {
    throw new TradePlanLifecycleError(
      "INVALID_TRANSITION",
      `A plan cannot move from ${from} to ${to}. Allowed next statuses: ${TRANSITIONS[from].join(", ") || "none (terminal)"}.`,
    );
  }
}

/** Statuses a plan may move to from `status` (for the UI action list). */
export function allowedNextStatuses(status: TradePlanStatus): readonly TradePlanStatus[] {
  return TRANSITIONS[status].filter((s) => s !== status);
}

/** MISSED/CANCELLED/EXPIRED (and REVIEWED) end the plan's life. */
export function isTerminalStatus(status: TradePlanStatus): boolean {
  return TRANSITIONS[status].length === 0;
}

/** Statuses that react to an expiration timestamp sweeping past `now`. */
export const EXPIRABLE_STATUSES: readonly TradePlanStatus[] = [
  "DRAFT",
  "BLOCKED",
  "READY",
  "ACTIVE",
];

/**
 * Which execution bookkeeping a status expects (spec §12):
 * EXECUTED requires actual values; ACTIVE/READY require none yet.
 */
export function requiresExecutionRecord(status: TradePlanStatus): boolean {
  return status === "EXECUTED" || status === "REVIEWED";
}
