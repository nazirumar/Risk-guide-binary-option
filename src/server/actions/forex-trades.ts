"use server";

/**
 * Phase 2 — Multi-market: forex trade creation (OPEN positions only).
 *
 * The forex calculation engine (pip value, position sizing, realized P/L,
 * close/partial-close flows) is Phase 3 scope per the Phase 2 spec. This
 * action journals an OPEN forex position with its market-specific details in
 * `ForexTradeDetail`, following the exact conventions of the binary path:
 *
 *   requireUser → Zod parse → ownership check → risk evaluation →
 *   atomic $transaction (trade + detail + balance recompute + audit log).
 *
 * Neutral-placeholder contract on the Trade spine (see
 * docs/architecture/UNIFIED_TRADE_MODEL.md): direction mirrors the forex
 * side (LONG→CALL / SHORT→PUT) because Trade.direction is NOT NULL and
 * legacy binary rows must stay untouched; payoutPercent/expiryMinutes are 0;
 * stake snapshots the planned risk amount (or 0).
 *
 * NO binary behavior is modified here — createTradeAction keeps calling
 * evaluateRisk() exactly as before.
 */
import { revalidatePath } from "next/cache";
import Decimal from "decimal.js";

import { db } from "@/lib/db";
import { requireUser } from "@/server/lib/require-user";
import { createForexTradeSchema } from "@/lib/validation";
import { accountAcceptsMarket, resolveAccountMarket, type MarketKey } from "@/lib/markets/registry";
import { evaluateTradeRisk } from "@/server/lib/risk/engine";
import { recomputeAccountBalanceInTx } from "@/server/actions/accounts";

export type ForexTradeActionResult = {
  ok: boolean;
  message: string;
  fieldErrors?: Record<string, string>;
  tradeId?: string;
  newBalance?: string;
  /** Structured risk decision summary (V2 contract) when a risk rule fired. */
  riskDecision?: {
    severity: "OK" | "WARN" | "BLOCK";
    reasonCodes: string[];
    recommendedAction: string;
  };
};

/** Mirror the forex direction onto the spine's TradeDirection enum. */
function mirrorDirection(direction: "LONG" | "SHORT"): "CALL" | "PUT" {
  return direction === "LONG" ? "CALL" : "PUT";
}

export async function createForexTradeAction(formData: FormData): Promise<ForexTradeActionResult> {
  const { userId } = await requireUser();

  const parsed = createForexTradeSchema.safeParse({
    tradingAccountId: formData.get("tradingAccountId"),
    asset: formData.get("asset"),
    direction: formData.get("direction"),
    volumeLots: Number(formData.get("volumeLots") ?? 0),
    entryPrice: Number(formData.get("entryPrice") ?? 0),
    stopLoss: formData.get("stopLoss") ? Number(formData.get("stopLoss")) : null,
    takeProfit: formData.get("takeProfit") ? Number(formData.get("takeProfit")) : null,
    commission: formData.get("commission") ? Number(formData.get("commission")) : null,
    swap: formData.get("swap") ? Number(formData.get("swap")) : null,
    riskAmount: formData.get("riskAmount") ? Number(formData.get("riskAmount")) : null,
    instrumentId: formData.get("instrumentId") || null,
    strategyId: formData.get("strategyId") || null,
    timeframe: formData.get("timeframe") || null,
    emotion: formData.get("emotion") || null,
    followedPlan: formData.get("followedPlan") === "true",
    setupNotes: formData.get("setupNotes") || null,
    screenshotUrl: formData.get("screenshotUrl") || null,
    tags: formData.getAll("tags").filter((t) => String(t).length > 0),
    entryReason: formData.get("entryReason") ? String(formData.get("entryReason")) : undefined,
  });
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0]?.toString();
      if (key && !fieldErrors[key]) fieldErrors[key] = issue.message;
    }
    return { ok: false, message: "Please fix the highlighted fields.", fieldErrors };
  }
  const data = parsed.data;

  // Ownership check on the trading account — never trust the form (rule #3).
  const account = await db.tradingAccount.findFirst({
    where: { id: data.tradingAccountId, userId, isArchived: false },
    select: { id: true, market: true, currency: true },
  });
  if (!account) {
    return { ok: false, message: "Account not found or archived." };
  }

  // Market compatibility — registry-backed. Legacy (null-market) accounts
  // resolve to BINARY_OPTIONS and reject forex trades.
  const proposalMarket: MarketKey = "FOREX";
  if (!accountAcceptsMarket(account, proposalMarket)) {
    return {
      ok: false,
      message: `This account is dedicated to ${resolveAccountMarket(account)} trading. Create a FOREX market account first.`,
      riskDecision: {
        severity: "BLOCK",
        reasonCodes: ["MARKET_NOT_ALLOWED"],
        recommendedAction: "REVIEW_ACCOUNT",
      },
    };
  }

  // Optional instrument link — must exist, never trusted blindly.
  let instrumentId: string | null = null;
  if (data.instrumentId) {
    const instrument = await db.instrument.findUnique({
      where: { id: data.instrumentId },
      select: { id: true },
    });
    instrumentId = instrument?.id ?? null;
  }

  // Unified risk evaluation — the shared rule-set runs exactly as for binary.
  const risk = await evaluateTradeRisk({
    userId,
    tradingAccountId: data.tradingAccountId,
    market: proposalMarket,
    riskAmount: data.riskAmount ?? undefined,
    // Phase 4: full proposal detail — dispatches to the forex risk engine,
    // which evaluates per-trade/open/daily/drawdown/margin/exposure rules.
    forex: {
      symbol: data.asset,
      direction: data.direction === "SHORT" ? "SHORT" : "LONG",
      entryPrice: data.entryPrice,
      stopLossPrice: data.stopLoss ?? null,
      volumeLots: data.volumeLots,
      estimatedCostsPerLot: null,
    },
  });
  if (!risk.ok) {
    return { ok: false, message: "Risk evaluation failed." };
  }
  const decision = risk.decision;
  const riskSummary = {
    severity: decision.severity,
    reasonCodes: decision.reasonCodes,
    recommendedAction: decision.recommendedAction,
  };
  if (!decision.allowed) {
    return {
      ok: false,
      message:
        `Trade blocked by risk rule: ${decision.violatedRules.map((r) => r.message).join(" ")}`.trim(),
      riskDecision: riskSummary,
    };
  }

  // Neutral placeholders on the spine + full specifics on the detail row.
  const riskAmountDecimal =
    data.riskAmount != null ? new Decimal(data.riskAmount).toDecimalPlaces(2) : null;
  const openedAt = new Date();
  const mergedNotes =
    [
      data.setupNotes?.trim() || null,
      data.entryReason?.trim() ? `Reason for entry: ${data.entryReason.trim()}` : null,
    ]
      .filter(Boolean)
      .join("\n\n") || null;

  const result = await db.$transaction(async (tx) => {
    const trade = await tx.trade.create({
      data: {
        userId,
        tradingAccountId: data.tradingAccountId,
        strategyId: data.strategyId || null,
        market: "FOREX",
        asset: data.asset,
        direction: mirrorDirection(data.direction), // mirrored placeholder
        stake: riskAmountDecimal ?? new Decimal(0), // risk-amount snapshot
        payoutPercent: new Decimal(0), // neutral: no binary payout semantics
        expiryMinutes: 0, // neutral: forex positions have no expiry
        openedAt,
        result: "OPEN",
        profitLoss: new Decimal(0),
        timeframe: data.timeframe || null,
        setupNotes: mergedNotes,
        emotion: data.emotion || null,
        followedPlan: data.followedPlan,
        screenshotUrl: data.screenshotUrl || null,
        tags: data.tags,
      },
    });

    await tx.forexTradeDetail.create({
      data: {
        tradeId: trade.id,
        direction: data.direction,
        volumeLots: new Decimal(data.volumeLots).toDecimalPlaces(2),
        entryPrice: new Decimal(data.entryPrice),
        stopLoss: data.stopLoss != null ? new Decimal(data.stopLoss) : null,
        takeProfit: data.takeProfit != null ? new Decimal(data.takeProfit) : null,
        commission: new Decimal(data.commission ?? 0).toDecimalPlaces(2),
        swap: new Decimal(data.swap ?? 0).toDecimalPlaces(2),
        riskAmount: riskAmountDecimal,
        instrumentId,
      },
    });

    const { newBalance } = await recomputeAccountBalanceInTx(tx, data.tradingAccountId);

    await tx.auditLog.create({
      data: {
        userId,
        action: "FOREX_TRADE_OPENED",
        entity: "Trade",
        entityId: trade.id,
        meta: {
          account: data.tradingAccountId,
          asset: data.asset,
          market: "FOREX",
          direction: data.direction,
          volumeLots: data.volumeLots,
          entryPrice: data.entryPrice,
          stopLoss: data.stopLoss ?? null,
          takeProfit: data.takeProfit ?? null,
          riskSeverity: decision.severity,
          riskReasonCodes: decision.reasonCodes,
        },
      },
    });

    return { tradeId: trade.id, newBalance };
  });

  revalidatePath("/app/trades");
  revalidatePath(`/app/accounts/${data.tradingAccountId}`);
  revalidatePath("/app/dashboard");

  return {
    ok: true,
    message: `Forex position logged: ${data.volumeLots} lots ${data.asset} ${data.direction} @ ${data.entryPrice}.`,
    tradeId: result.tradeId,
    newBalance: result.newBalance.toString(),
    riskDecision: decision.severity === "WARN" ? riskSummary : undefined,
  };
}
