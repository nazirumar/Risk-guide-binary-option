/**
 * Phase 2 — Unified Risk Engine (orchestrator).
 *
 * `evaluateTradeRisk()` is THE risk entrypoint for multi-market trade
 * proposals. Contract: docs/architecture/RISK_ENGINE_CONTRACT.md.
 *
 * Non-negotiables honored here:
 *   - The Phase 7 `evaluateRisk()` runs for EVERY market — the shared rule-set
 *     (lockout, daily/weekly loss, profit target, streak, trade caps, stake
 *     limit) can never be skipped by a market path.
 *   - Market compatibility is an ADDITIONAL block rule (registry-backed), not
 *     a bypass: a mismatched proposal is blocked outright.
 *   - Phase 2 ships NO forex-specific quantitative rules (margin, leverage,
 *     open-risk aggregation) — those are Phase 3; the contract reserves the
 *     fields for them.
 *   - Every decision is validated against the contract schema before returning.
 */
import Decimal from "decimal.js";

import { db } from "@/lib/db";
import { resolveAccountMarket, accountAcceptsMarket, type MarketKey } from "@/lib/markets/registry";
import { evaluateRisk, type RiskCheckInput } from "@/server/lib/risk-check";
import type { RiskProfile } from "@prisma/client";
import {
  reasonCodeForReason,
  recommendedActionForCodes,
  tradeRiskDecisionSchema,
  type RiskReasonCode,
  type RiskRuleViolation,
  type RemainingRiskBudget,
  type TradeRiskDecision,
  type RiskWarning,
} from "./contract";
import {
  evaluateForexTradeRisk,
  toSharedDecision,
  type ForexRiskProposalDetail,
  type ForexRiskDecision,
} from "./forex-engine";

/** A trade proposal as the risk engine sees it. */
export interface TradeRiskProposal {
  userId: string;
  tradingAccountId: string;
  market: MarketKey;
  /** Binary: the stake. Forex: the planned risk amount (account currency). */
  stake?: number | string;
  /** Binary direction. Forex proposals omit it (LONG/SHORT lives on the detail). */
  direction?: RiskCheckInput["direction"];
  /** Forex-only alias for clarity; falls back to `stake` when absent. */
  riskAmount?: number | string;
  /**
   * Phase 4: full forex proposal detail. When present (and the account is a
   * FOREX account), evaluation dispatches to the forex risk engine — the
   * shared legacy rule-set does NOT run against forex proposals (market
   * separation, Phase 4 spec §16; the forex engine covers the equivalent
   * disciplines with forex-appropriate data).
   */
  forex?: ForexRiskProposalDetail;
}

export type TradeRiskEvaluationResult =
  { ok: true; decision: TradeRiskDecision } | { ok: false; error: string };

/**
 * Evaluate a trade proposal against the unified rule-set.
 * Returns `ok:false` only when the caller's input is unusable (unknown
 * market key); risk outcomes are always a valid `TradeRiskDecision`.
 */
export async function evaluateTradeRisk(
  proposal: TradeRiskProposal,
  opts: { now?: Date } = {},
): Promise<TradeRiskEvaluationResult> {
  const evaluatedAt = (opts.now ?? new Date()).toISOString();

  // 1. Ownership-scoped account lookup (never trust the caller's account id).
  const account = await db.tradingAccount.findFirst({
    where: { id: proposal.tradingAccountId, userId: proposal.userId },
    select: { id: true, market: true, currency: true },
  });
  if (!account) {
    return {
      ok: true,
      decision: finalizeDecision({
        allowed: false,
        severity: "BLOCK",
        reasonCodes: ["ACCOUNT_NOT_FOUND"],
        warnings: [],
        violatedRules: [
          {
            code: "ACCOUNT_NOT_FOUND",
            severity: "BLOCK",
            message: "Account not found or does not belong to you.",
          },
        ],
        recommendedAction: "REVIEW_ACCOUNT",
        remainingRiskBudget: emptyBudget(),
        evaluatedAt,
      }),
    };
  }

  // 2. Market compatibility — registry-backed, ADDITIONAL block (not a bypass).
  if (!accountAcceptsMarket(account, proposal.market)) {
    const resolved = resolveAccountMarket(account);
    return {
      ok: true,
      decision: finalizeDecision({
        allowed: false,
        severity: "BLOCK",
        reasonCodes: ["MARKET_NOT_ALLOWED"],
        warnings: [],
        violatedRules: [
          {
            code: "MARKET_NOT_ALLOWED",
            severity: "BLOCK",
            message: `Account "${account.id}" is dedicated to ${resolved}; ${proposal.market} trades are not allowed on it.`,
          },
        ],
        recommendedAction: "REVIEW_ACCOUNT",
        remainingRiskBudget: emptyBudget(account.currency),
        evaluatedAt,
      }),
    };
  }

  // 3. Market dispatch (Phase 4 spec §16): FOREX proposals go to the forex
  //    risk engine (its own rule-set over forex data — never binary stake/
  //    payout rules); BINARY_OPTIONS keeps the legacy path below, unchanged.
  if (proposal.market === "FOREX") {
    if (!proposal.forex) {
      return {
        ok: true,
        decision: finalizeDecision({
          allowed: false,
          severity: "BLOCK",
          reasonCodes: ["TRADE_RISK_INVALID"],
          warnings: [],
          violatedRules: [
            {
              code: "TRADE_RISK_INVALID",
              severity: "BLOCK",
              message:
                "Forex proposals require the full proposal detail (symbol, direction, entry, stop-loss, volume).",
            },
          ],
          recommendedAction: "REVIEW_ACCOUNT",
          remainingRiskBudget: emptyBudget(account.currency),
          evaluatedAt,
        }),
      };
    }
    const fx = await evaluateForexTradeRisk(
      proposal.userId,
      proposal.tradingAccountId,
      proposal.forex,
      opts,
    );
    if (!fx.ok) {
      const code = fx.code;
      return {
        ok: true,
        decision: finalizeDecision({
          allowed: false,
          severity: "BLOCK",
          reasonCodes: [code === "UNKNOWN_SYMBOL" ? "TRADE_RISK_INVALID" : "ACCOUNT_NOT_FOUND"],
          warnings: [],
          violatedRules: [
            {
              code: code === "UNKNOWN_SYMBOL" ? "TRADE_RISK_INVALID" : "ACCOUNT_NOT_FOUND",
              severity: "BLOCK",
              message: fx.message,
            },
          ],
          recommendedAction: code === "UNKNOWN_SYMBOL" ? "REVIEW_ACCOUNT" : "REVIEW_ACCOUNT",
          remainingRiskBudget: emptyBudget(account.currency),
          evaluatedAt,
        }),
      };
    }
    const shared = toSharedDecision(fx.decision);
    return {
      ok: true,
      decision: {
        allowed: shared.allowed,
        severity: shared.severity,
        reasonCodes: shared.reasonCodes as RiskReasonCode[],
        warnings: shared.warnings as RiskWarning[],
        violatedRules: shared.violatedRules as RiskRuleViolation[],
        recommendedAction: shared.recommendedAction as TradeRiskDecision["recommendedAction"],
        remainingRiskBudget: shared.remainingRiskBudget as unknown as RemainingRiskBudget,
        evaluatedAt: shared.evaluatedAt,
        forex: fx.decision,
      } as TradeRiskDecision & { forex?: ForexRiskDecision },
    };
  }

  // 4. Shared rule-set — the legacy engine runs for BINARY proposals.
  const effectiveStake = proposal.stake ?? 0;
  const legacy = await evaluateRisk(
    {
      userId: proposal.userId,
      tradingAccountId: proposal.tradingAccountId,
      stake: effectiveStake,
      direction: proposal.direction,
    },
    opts,
  );

  // 5. Profile for the remaining-risk budget (same fallback chain the legacy
  //    engine uses — re-fetched here; a single indexed query).
  const profile = await getRiskProfileForBudget(proposal.userId, proposal.tradingAccountId);

  return {
    ok: true,
    decision: finalizeDecision(
      toTradeRiskDecision(legacy, {
        currency: account.currency,
        profile,
        evaluatedAt,
      }),
    ),
  };
}

// ─── Legacy → V2 mapping (pure) ──────────────────────────────────────────────

type MinimalProfile = Pick<
  RiskProfile,
  | "maxDailyLossPercent"
  | "maxDailyLossAmount"
  | "maxTradesPerDay"
  | "maxOpenTrades"
  | "maxConsecutiveLosses"
> | null;

/**
 * Map a legacy RiskCheckResult into the V2 contract. Pure; exported for tests.
 */
export function toTradeRiskDecision(
  legacy: Awaited<ReturnType<typeof evaluateRisk>>,
  args: { currency: string | null; profile: MinimalProfile; evaluatedAt: string },
): TradeRiskDecision {
  const violations: RiskRuleViolation[] = legacy.reasons.map((message) => ({
    code: reasonCodeForReason(message),
    severity: legacy.severity === "OK" ? "WARN" : legacy.severity,
    message,
  }));

  const reasonCodes = violations.map((v) => v.code);
  const warnings: RiskWarning[] = violations
    .filter((v) => v.severity === "WARN")
    .map((v) => ({ code: v.code, message: v.message }));

  return {
    allowed: legacy.allowed,
    severity: legacy.severity,
    reasonCodes,
    warnings,
    violatedRules: violations,
    recommendedAction: recommendedActionForCodes(reasonCodes),
    remainingRiskBudget: computeBudget(legacy, args.currency, args.profile),
    evaluatedAt: args.evaluatedAt,
    context: legacy.context,
  };
}

/** Compute the remaining-risk budget from the legacy context + the profile. */
function computeBudget(
  legacy: Awaited<ReturnType<typeof evaluateRisk>>,
  currency: string | null,
  profile: MinimalProfile,
): RemainingRiskBudget {
  const ctx = legacy.context;
  if (!ctx) {
    return {
      currency,
      dailyLossRemaining: null,
      tradesRemaining: null,
      openSlotsRemaining: null,
      lossStreakRemaining: null,
      riskPerTradeLimit: null,
    };
  }

  // Daily loss budget: the binding cap is whichever limit (percent-of-balance
  // or flat amount) leaves the LEAST room. Both null → budget unknown (null).
  const dailyLossSoFar = Decimal.max(0, new Decimal(ctx.dailyPL).neg());
  const caps: Decimal[] = [];
  if (profile?.maxDailyLossPercent) {
    caps.push(
      new Decimal(ctx.balance)
        .mul(new Decimal(profile.maxDailyLossPercent.toString()))
        .div(100)
        .minus(dailyLossSoFar),
    );
  }
  if (profile?.maxDailyLossAmount) {
    caps.push(new Decimal(profile.maxDailyLossAmount.toString()).minus(dailyLossSoFar));
  }
  let dailyLossRemaining: string | null = null;
  if (caps.length > 0) {
    const binding = caps.reduce((min, c) => (c.lt(min) ? c : min));
    dailyLossRemaining = Decimal.max(0, binding).toFixed(2);
  }

  return {
    currency,
    dailyLossRemaining,
    tradesRemaining: profile ? Math.max(0, profile.maxTradesPerDay - ctx.tradesToday) : null,
    openSlotsRemaining: profile ? Math.max(0, profile.maxOpenTrades - ctx.openTrades) : null,
    lossStreakRemaining: profile
      ? Math.max(0, profile.maxConsecutiveLosses - ctx.currentLossStreak)
      : null,
    riskPerTradeLimit: ctx.riskPerTradeLimit,
  };
}

function emptyBudget(currency?: string): RemainingRiskBudget {
  return {
    currency: currency ?? null,
    dailyLossRemaining: null,
    tradesRemaining: null,
    openSlotsRemaining: null,
    lossStreakRemaining: null,
    riskPerTradeLimit: null,
  };
}

/** Validate the decision against the contract schema (spec requirement). */
function finalizeDecision(decision: TradeRiskDecision): TradeRiskDecision {
  return tradeRiskDecisionSchema.parse(decision) as TradeRiskDecision;
}

/**
 * Same profile fallback chain as the legacy engine (per-account → global →
 * defaults are NOT replicated here: when neither exists the legacy context
 * already reflects the default profile, and the budget degrades to nulls).
 */
async function getRiskProfileForBudget(
  userId: string,
  tradingAccountId: string,
): Promise<MinimalProfile> {
  const perAccount = await db.riskProfile.findFirst({ where: { userId, tradingAccountId } });
  if (perAccount) return perAccount;
  const global = await db.riskProfile.findFirst({
    where: { userId, tradingAccountId: null },
    orderBy: { createdAt: "desc" },
  });
  return global;
}
