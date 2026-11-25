/**
 * Phase 5 — Position lifecycle & partial-close mathematics (spec §4).
 *
 * Pure, deterministic: no DB, no prices fetched. All money math goes through
 * Decimal.js; realized P&L per execution goes through the verified Phase 3
 * engine (`realizedPnlForExecution` → `calculateForexPnl`).
 *
 * Lifecycle: OPEN → PARTIALLY_CLOSED → CLOSED (CANCELLED as an explicit
 * override). A close execution is an APPEND-ONLY event — partial closes
 * never overwrite historical executions.
 *
 * Guarantees (each throws a typed LifecycleError the action maps to a
 * field-level message):
 *   - never close more volume than remains open (OVER_CLOSE);
 *   - non-positive volumes rejected (INVALID_EXECUTION);
 *   - closing a fully-closed position rejected (ALREADY_CLOSED);
 *   - closing a cancelled position rejected by the action layer
 *     (TRADE_CANCELLED); duplicate clientExecId enforced by the DB unique
 *     constraint `@@unique([tradeId, clientExecId])`.
 */
import Decimal from "decimal.js";
import { calculateForexPnl, type ForexDirection, type ForexInstrumentSpec } from "@/lib/forex";

export type PositionStatus = "OPEN" | "PARTIALLY_CLOSED" | "CLOSED" | "CANCELLED";

export class LifecycleError extends Error {
  constructor(
    public readonly code: "OVER_CLOSE" | "INVALID_EXECUTION" | "ALREADY_CLOSED",
    message: string,
  ) {
    super(message);
    this.name = "LifecycleError";
  }
}

export interface LifecycleState {
  /** Initial volume in lots. */
  initialLots: number | string;
  /** Cumulative closed volume in lots (0 for a fresh position). */
  closedLots?: number | string;
  /** Cumulative realized P&L so far (account currency). */
  realizedPnl?: number | string;
}

export interface LifecycleExecution {
  closingVolume: number | string;
  /** Realized P&L of THIS execution (account currency, from Phase 3 engine). */
  realizedPnl?: number | string;
  /** Exit price of THIS execution (for the weighted-average computation). */
  exitPrice?: number | string;
}

export interface AppliedExecution {
  /** Remaining open lots after applying this execution. */
  remainingLots: number;
  closedLots: number;
  /** Cumulative realized P&L (account currency) after this execution. */
  realizedPnl: number;
  /** Status AFTER applying this execution. */
  status: PositionStatus;
}

const D = (v: number | string) => new Decimal(v);

/** Lifecycle status derived from remaining volume. */
export function deriveStatus(
  initialLots: number | string,
  closedLots: number | string,
): PositionStatus {
  const initial = D(initialLots);
  const closed = D(closedLots);
  if (closed.lessThanOrEqualTo(0)) return "OPEN";
  if (closed.greaterThanOrEqualTo(initial)) return "CLOSED";
  return "PARTIALLY_CLOSED";
}

/**
 * Apply one close execution to a position state (pure validation + math).
 * Costs and timestamps are the action layer's concern; this function owns
 * the VOLUME and lifecycle invariants and the cumulative aggregation.
 */
export function applyCloseExecution(
  state: LifecycleState,
  execution: LifecycleExecution,
): AppliedExecution {
  const initial = D(state.initialLots);
  const alreadyClosed = D(state.closedLots ?? 0);
  const realizedSoFar = D(state.realizedPnl ?? 0);
  const volume = D(execution.closingVolume);

  if (!volume.isFinite() || volume.lessThanOrEqualTo(0)) {
    throw new LifecycleError(
      "INVALID_EXECUTION",
      `Closing volume must be a positive lot size (got ${execution.closingVolume}).`,
    );
  }

  const remainingBefore = initial.minus(alreadyClosed);
  if (remainingBefore.lessThanOrEqualTo(0)) {
    throw new LifecycleError(
      "ALREADY_CLOSED",
      `Position is already fully closed (${alreadyClosed.toFixed(2)}/${initial.toFixed(2)} lots).`,
    );
  }
  if (volume.greaterThan(remainingBefore)) {
    throw new LifecycleError(
      "OVER_CLOSE",
      `Cannot close ${volume.toFixed(2)} lots — only ${remainingBefore.toFixed(2)} of the original ${initial.toFixed(2)} lots remain open.`,
    );
  }

  const newClosed = alreadyClosed.plus(volume);
  const newRealized = realizedSoFar.plus(
    execution.realizedPnl != null ? D(execution.realizedPnl) : 0,
  );

  return {
    remainingLots: initial.minus(newClosed).toNumber(),
    closedLots: newClosed.toNumber(),
    realizedPnl: newRealized.toNumber(),
    status: deriveStatus(state.initialLots, newClosed.toNumber()),
  };
}

/**
 * Volume-weighted average exit price across ALL executions (§4 "weighted
 * exit price where meaningful"). Meaningful only when every execution
 * carries a positive price; null otherwise.
 */
export function weightedAverageExit(
  legs: readonly { price: number | string; lots: number | string }[],
  extra?: { price: number | string; lots: number | string },
): number | null {
  const all = extra ? [...legs, extra] : [...legs];
  if (all.length === 0) return null;
  let totalLots = new Decimal(0);
  let weighted = new Decimal(0);
  for (const leg of all) {
    const lots = D(leg.lots);
    const price = D(leg.price);
    if (
      !lots.isFinite() ||
      !price.isFinite() ||
      lots.lessThanOrEqualTo(0) ||
      price.lessThanOrEqualTo(0)
    )
      return null;
    totalLots = totalLots.plus(lots);
    weighted = weighted.plus(price.times(lots));
  }
  if (totalLots.lessThanOrEqualTo(0)) return null;
  return weighted.div(totalLots).toNumber();
}

/**
 * Realized P&L for ONE closing execution via the verified Phase 3 engine
 * (partial-close volume, entry → this exit), net of the execution's costs.
 * Money result in the ACCOUNT currency through the explicit rate provider.
 */
export function realizedPnlForExecution(args: {
  direction: ForexDirection;
  entryPrice: number | string;
  exitPrice: number | string;
  closingVolume: number | string;
  spec: ForexInstrumentSpec;
  commission: number | string;
  swap: number | string;
  otherFees: number | string;
  accountCurrency: string;
  rateProvider: Parameters<typeof calculateForexPnl>[0]["rateProvider"];
  rateOptions?: Parameters<typeof calculateForexPnl>[0]["rateOptions"];
}): { ok: true; pnl: number; pips: number } | { ok: false; message: string } {
  const pnl = calculateForexPnl({
    direction: args.direction,
    entryPrice: args.entryPrice,
    exitPrice: args.exitPrice,
    volume: args.closingVolume,
    spec: args.spec,
    pnlType: "REALIZED",
    commission: Math.max(0, Number(args.commission)),
    swap: Number(args.swap),
    otherFees: Math.max(0, Number(args.otherFees)),
    accountCurrency: args.accountCurrency,
    rateProvider: args.rateProvider,
    rateOptions: args.rateOptions ?? {},
  });
  if (!pnl.ok || pnl.netAccount === null) {
    return {
      ok: false,
      message: pnl.ok
        ? "Account-currency conversion unavailable for this execution."
        : (pnl.errors[0]?.message ?? "P&L calculation failed."),
    };
  }
  const pips =
    args.direction === "LONG"
      ? (Number(args.exitPrice) - Number(args.entryPrice)) / args.spec.pipSize
      : (Number(args.entryPrice) - Number(args.exitPrice)) / args.spec.pipSize;
  return { ok: true, pnl: pnl.netAccount.toNumber(), pips: pips * Number(args.closingVolume) };
}
