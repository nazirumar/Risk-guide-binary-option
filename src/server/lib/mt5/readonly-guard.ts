/**
 * Phase 6 — MT5 read-only capability allowlist (§5 STRICT REQUIREMENT).
 *
 * The connector may perform ONLY the listed read operations. Anything that
 * could touch the broker account's trading state (order send/modify/cancel,
 * position close, funds operations) is NOT in the list and MUST be rejected
 * by `assertReadOnlyOperation` — there are no execution endpoints anywhere
 * in the chain, and the Windows agent re-enforces the same guard.
 */

export const MT5_READ_CAPABILITIES = [
  // connection / state
  "TERMINAL_INFO",
  "ACCOUNT_INFO",
  // market + reference data
  "SYMBOLS_TOTAL",
  "SYMBOL_INFO",
  "SYMBOL_INFO_TICKER",
  "SYMBOL_SELECT",
  "SYMBOL_INFO_SESSION",
  "SYMBOL_INFO_SESSION_QUOTES",
  "SYMBOLS_GET",
  "SYMBOL_INFO_TICK",
  "SYMBOL_INFO_DOUBLE",
  "SYMBOL_INFO_STRING",
  "SYMBOL_INFO_INTEGER",
  // trading state (READ)
  "POSITIONS_TOTAL",
  "POSITION_GET_TOTAL",
  "POSITION_GET_TICKET",
  "POSITION_SELECT_BY_TICKET",
  "POSITION_SELECT",
  "POSITION_GET_SYMBOL_POSITION",
  "POSITION_GET_DOUBLE",
  "POSITION_GET_INTEGER",
  "POSITION_GET_STRING",
  "ORDERS_TOTAL",
  "ORDER_GET_TOTAL",
  "ORDER_GET_TICKET",
  "ORDER_SELECT_BY_TICKET",
  "ORDER_SELECT",
  "ORDER_GET_DOUBLE",
  "ORDER_GET_INTEGER",
  "ORDER_GET_STRING",
  // history (READ)
  "HISTORY_ORDERS_TOTAL",
  "HISTORY_ORDERS_TOTAL2",
  "HISTORY_ORDER_GET",
  "HISTORY_DEALS_TOTAL",
  "HISTORY_DEALS_TOTAL2",
  "HISTORY_DEAL_GET",
  "HISTORY_DEALS_GET",
  "HISTORY_SELECT",
  // market data (READ)
  "COPY_RATES",
  "COPY_RATES_FROM",
  "COPY_RATES_FROM_POS",
  "COPY_RATES_RANGE",
  "COPY_TICKS",
  "COPY_TICKS_BY_POS",
  "COPY_TICKS_RANGE",
  "TIMECURRENT",
  "TIMECURRENT_MSC",
  "TIMEGMT",
  "TIMEGMT_OFFSET",
] as const;

export type Mt5ReadCapability = (typeof MT5_READ_CAPABILITIES)[number];

/** Every capability that could mutate trading state — permanently forbidden. */
export const MT5_FORBIDDEN_CAPABILITIES = [
  "ORDER_SEND",
  "ORDER_CHECK",
  "ORDER_CALC_MARGIN",
  "ORDER_CALC_PROFIT",
  "POSITION_CLOSE",
  "POSITION_MODIFY",
  "POSITION_CLOSE_BY",
  "POSITION_OPEN",
  "TRADE_ADD",
  "ACCOUNT_DEPOSIT",
  "ACCOUNT_WITHDRAW",
] as const;

export class Mt5ReadOnlyViolation extends Error {
  constructor(public readonly capability: string) {
    super(`FORBIDDEN operation "${capability}" — the MT5 integration is strictly READ-ONLY.`);
    this.name = "Mt5ReadOnlyViolation";
  }
}

/** Throws on any capability outside the read allowlist (defense in depth). */
export function assertReadOnlyOperation(capability: string): void {
  if ((MT5_FORBIDDEN_CAPABILITIES as readonly string[]).includes(capability)) {
    throw new Mt5ReadOnlyViolation(capability);
  }
  if (!(MT5_READ_CAPABILITIES as readonly string[]).includes(capability)) {
    throw new Mt5ReadOnlyViolation(capability);
  }
}

/** True when the capability may be performed (non-throwing check). */
export function isReadOnlyCapable(capability: string): boolean {
  return (MT5_READ_CAPABILITIES as readonly string[]).includes(capability);
}
