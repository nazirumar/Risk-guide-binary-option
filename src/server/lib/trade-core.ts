/**
 * Phase 2 — Unified Trade Core.
 *
 * The `Trade` spine stays exactly as it was for Binary Options (same columns,
 * same semantics — see PHASE_1_BINARY_AUDIT.md). Forex specifics live in the
 * 1:1 `ForexTradeDetail` side table. This module is the common abstraction
 * that reads BOTH shapes into one discriminated union so downstream code can
 * work with "a trade" without forcing the two markets into one calculation
 * model.
 *
 * Neutral-placeholder contract on FOREX rows (documented in
 * docs/architecture/UNIFIED_TRADE_MODEL.md):
 *   - `Trade.direction` mirrors the forex direction (LONG→CALL, SHORT→PUT)
 *     because the spine column is NOT NULL and legacy binary rows must stay
 *     untouched. The authoritative forex direction is `ForexTradeDetail.direction`.
 *   - `Trade.stake` snapshots the planned risk amount (or 0 when unknown).
 *   - `Trade.payoutPercent` = 0, `Trade.expiryMinutes` = 0 (no binary semantics).
 *
 * Authorization: the DB loaders always scope by userId (rule #3) — a caller
 * can only ever load its own trades.
 */
import { db } from "@/lib/db";
import type { Decimal } from "decimal.js";
import type { ForexTradeDetail, Market, Trade, TradeDirection } from "@prisma/client";
import { resolveAccountMarket } from "@/lib/markets/registry";

/** Money-ish values as they come out of Prisma (Decimal) or tests (plain). */
type MoneyLike = Decimal | number | string;

// ─── Core shape ──────────────────────────────────────────────────────────────

/** Fields every trade has, regardless of market (the shared spine). */
export interface TradeCore {
  id: string;
  userId: string;
  tradingAccountId: string;
  market: Market;
  asset: string;
  /** OPEN while the position/result is pending; WIN/LOSS/TIE are terminal. */
  result: "WIN" | "LOSS" | "TIE" | "OPEN";
  /** Realized P/L in the ACCOUNT currency (0 while open). Market-blind. */
  profitLoss: MoneyLike;
  strategyId: string | null;
  sessionId: string | null;
  openedAt: Date;
  closedAt: Date | null;
  setupNotes: string | null;
  tags: string[];
  screenshotUrl: string | null;
}

/** Binary-native details (from the Trade spine itself). */
export interface BinaryTradeDetails {
  direction: TradeDirection;
  stake: MoneyLike;
  payoutPercent: MoneyLike;
  expiryMinutes: number;
  /** Expiry deadline = openedAt + expiryMinutes (advisory; see B-4 audit). */
  settlesAt: Date;
}

/** Forex-specific details (from the ForexTradeDetail side table). */
export interface ForexTradeDetails {
  direction: "LONG" | "SHORT";
  volumeLots: MoneyLike;
  entryPrice: MoneyLike;
  exitPrice: MoneyLike | null;
  stopLoss: MoneyLike | null;
  takeProfit: MoneyLike | null;
  pipsMoved: number | null;
  commission: MoneyLike;
  swap: MoneyLike;
  rMultiple: number | null;
  riskAmount: MoneyLike | null;
  instrumentId: string | null;
  closeReason: string | null;
}

export type UnifiedTrade =
  | (TradeCore & { market: "BINARY_OPTIONS"; binary: BinaryTradeDetails; forex: null })
  | (TradeCore & { market: "FOREX"; binary: null; forex: ForexTradeDetails });

// ─── Pure mapper ─────────────────────────────────────────────────────────────

/** Minimal Prisma row shapes the mapper needs (keeps tests dependency-light). */
export type TradeRow = Trade & { forexDetail?: ForexTradeDetail | null };

/**
 * Map a Prisma Trade (+ optional forex detail) into the discriminated union.
 * Throws on impossible states (FOREX without detail; detail on a BINARY row)
 * so data corruption surfaces immediately instead of silently flowing on.
 */
export function toUnifiedTrade(row: TradeRow): UnifiedTrade {
  const core: TradeCore = {
    id: row.id,
    userId: row.userId,
    tradingAccountId: row.tradingAccountId,
    market: row.market,
    asset: row.asset,
    result: row.result,
    profitLoss: row.profitLoss,
    strategyId: row.strategyId,
    // Trade has no sessionId column — sessions link trades by time window.
    sessionId: null,
    openedAt: row.openedAt,
    closedAt: row.closedAt,
    setupNotes: row.setupNotes,
    tags: Array.isArray(row.tags) ? (row.tags as string[]) : [],
    screenshotUrl: row.screenshotUrl,
  };

  if (row.market === "FOREX") {
    if (!row.forexDetail) {
      throw new Error(
        `Data integrity violation: trade ${row.id} has market=FOREX but no ForexTradeDetail row.`,
      );
    }
    const d = row.forexDetail;
    return {
      ...core,
      market: "FOREX",
      binary: null,
      forex: {
        direction: d.direction,
        volumeLots: d.volumeLots,
        entryPrice: d.entryPrice,
        exitPrice: d.exitPrice,
        stopLoss: d.stopLoss,
        takeProfit: d.takeProfit,
        pipsMoved: d.pipsMoved,
        commission: d.commission,
        swap: d.swap,
        rMultiple: d.rMultiple,
        riskAmount: d.riskAmount,
        instrumentId: d.instrumentId,
        closeReason: d.closeReason,
      },
    };
  }

  if (row.forexDetail) {
    throw new Error(
      `Data integrity violation: trade ${row.id} is BINARY_OPTIONS but carries a ForexTradeDetail row.`,
    );
  }

  return {
    ...core,
    market: "BINARY_OPTIONS",
    forex: null,
    binary: {
      direction: row.direction,
      stake: row.stake,
      payoutPercent: row.payoutPercent,
      expiryMinutes: row.expiryMinutes,
      settlesAt: new Date(row.openedAt.getTime() + row.expiryMinutes * 60_000),
    },
  };
}

// ─── Authorization-scoped loaders ────────────────────────────────────────────

/**
 * Load ONE trade as a UnifiedTrade, scoped to the owner. Returns null when
 * the trade does not exist or belongs to someone else — never leaks another
 * user's record (the where clause carries both id and userId).
 */
export async function getUnifiedTrade(
  userId: string,
  tradeId: string,
): Promise<UnifiedTrade | null> {
  const row = await db.trade.findFirst({
    where: { id: tradeId, userId },
    include: { forexDetail: true },
  });
  return row ? toUnifiedTrade(row) : null;
}

/** Load an account's trades as UnifiedTrades (ownership-scoped). */
export async function listUnifiedTradesForAccount(
  userId: string,
  tradingAccountId: string,
  options: { take?: number; market?: Market } = {},
): Promise<UnifiedTrade[]> {
  const account = await db.tradingAccount.findFirst({
    where: { id: tradingAccountId, userId },
    select: { id: true, market: true },
  });
  if (!account) return [];
  const rows = await db.trade.findMany({
    where: {
      tradingAccountId,
      ...(options.market ? { market: options.market } : {}),
    },
    orderBy: { openedAt: "desc" },
    take: options.take ?? 200,
    include: { forexDetail: true },
  });
  return rows.map(toUnifiedTrade);
}

/** Effective market of an account (registry-backed). Re-exported here so
 *  server code has one import site for account-market resolution. */
export function effectiveAccountMarket(account: { market: Market | null }): Market {
  return resolveAccountMarket(account);
}
