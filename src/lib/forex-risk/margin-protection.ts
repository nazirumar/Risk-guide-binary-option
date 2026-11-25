/**
 * Phase 4 — Margin & leverage protection (spec §11).
 *
 * Integrates the Phase 3 margin engine (`estimateMargin`) per open position
 * and for the proposed trade, then evaluates utilization against the
 * profile's configurable thresholds (warn / high-risk / critical):
 *
 *   utilization = usedMargin ÷ equity × 100
 *   freeMargin  = equity − usedMargin
 *
 * Every figure is labeled APPROXIMATE (broker servers compute the binding
 * requirement). Missing leverage/margin data produces an explicit
 * MARGIN_DATA_UNAVAILABLE uncertainty — never an invented precise result.
 * A trade is blocked only when the available information PROVES a hard rule
 * would be violated (e.g. estimated margin > estimated free margin).
 */
import Decimal from "decimal.js";
import {
  estimateMargin,
  type FxRateProvider,
  type ForexInstrumentSpec,
  type ForexDirection,
  type ConvertOptions,
} from "@/lib/forex";
import { resolveRuleAction, type ForexRiskProfileConfig } from "./risk-profile";
import type { RuleEvaluation } from "./decision";

export interface MarginPositionInput {
  tradeId: string;
  symbol: string;
  spec: ForexInstrumentSpec;
  direction: ForexDirection;
  volumeLots: number | string;
  price: number | string;
  /** Per-position leverage override (else the account leverage is used). */
  leverage?: number | null;
}

export interface MarginProtectionInput {
  accountLeverage: number | null;
  /** Account equity (account currency) — utilization denominator. */
  equity: number;
  accountCurrency: string;
  rateProvider: FxRateProvider;
  rateOptions?: ConvertOptions;
  positions: readonly MarginPositionInput[];
  /** The proposed trade (evaluated for post-trade margin), optional. */
  proposal?: Omit<MarginPositionInput, "tradeId"> | null;
  profile: ForexRiskProfileConfig;
}

export interface MarginProtectionResult {
  /** Total estimated used margin (account currency). */
  usedMargin: number | null;
  availableMargin: number | null;
  /** Used ÷ equity × 100 (null when equity ≤ 0 or used margin unknown). */
  marginUtilizationPercent: number | null;
  freeMargin: number | null;
  /** Post-trade estimates for the proposal (null when no proposal). */
  proposalMargin?: number | null;
  proposalFreeMarginAfter?: number | null;
  proposalUtilizationAfterPercent?: number | null;
  /** Positions whose margin could not be estimated (explicit uncertainty). */
  unestimatedTradeIds: string[];
  /** Data-quality disclosures (not rule violations). */
  uncertainties: string[];
  evaluations: RuleEvaluation[];
  assumptions: string[];
}

const n = (d: Decimal) => d.toNumber();

export function evaluateMarginProtection(input: MarginProtectionInput): MarginProtectionResult {
  const { profile } = input;
  const evaluations: RuleEvaluation[] = [];
  const assumptions: string[] = [];
  const unestimatedTradeIds: string[] = [];

  let used = new Decimal(0);
  let allEstimated = true;

  for (const pos of input.positions) {
    const r = estimateMargin({
      symbol: pos.symbol,
      direction: pos.direction,
      volume: pos.volumeLots,
      price: pos.price,
      spec: pos.spec,
      leverage: pos.leverage ?? input.accountLeverage,
      accountCurrency: input.accountCurrency,
      rateProvider: input.rateProvider,
      rateOptions: input.rateOptions ?? {},
    });
    if (r.ok && r.accountMargin !== null) {
      used = used.plus(r.accountMargin.amount);
      if (r.accountMarginUnavailable === null) {
        assumptions.push(
          `${pos.symbol} margin ≈ ${r.accountMargin.amount.toFixed(2)} via ${r.accountMargin.conversionPath.join("→")}.`,
        );
      }
    } else if (r.ok && r.accountMarginUnavailable !== null) {
      // Quote-currency margin known but account conversion missing — preserve
      // native figure, count as unknown for the account-currency total.
      allEstimated = false;
      unestimatedTradeIds.push(pos.tradeId);
      assumptions.push(
        `${pos.symbol} margin known in ${r.marginCurrency} (${r.marginQuote.toFixed(2)}) but NOT valued in ${input.accountCurrency}: ${r.accountMarginUnavailable.message}`,
      );
    } else {
      allEstimated = false;
      unestimatedTradeIds.push(pos.tradeId);
      const reason = !r.ok
        ? (r.errors[0]?.message ?? "unknown reason")
        : "account-currency valuation unavailable";
      assumptions.push(`${pos.symbol} margin could not be estimated: ${reason}.`);
    }
  }

  const usedMargin = allEstimated ? n(used) : null;
  const equityD = new Decimal(input.equity);
  const freeMargin = usedMargin !== null ? n(equityD.minus(used)) : null;
  const utilization =
    usedMargin !== null && input.equity > 0 ? n(used.div(equityD).times(100)) : null;

  // ── Proposal: post-trade margin picture ────────────────────────────────────
  let proposalMargin: number | null = null;
  let proposalFreeMarginAfter: number | null = null;
  let proposalUtilizationAfterPercent: number | null = null;
  if (input.proposal) {
    const r = estimateMargin({
      symbol: input.proposal.symbol,
      direction: input.proposal.direction,
      volume: input.proposal.volumeLots,
      price: input.proposal.price,
      spec: input.proposal.spec,
      leverage: input.proposal.leverage ?? input.accountLeverage,
      accountCurrency: input.accountCurrency,
      rateProvider: input.rateProvider,
      rateOptions: input.rateOptions ?? {},
    });
    if (r.ok && r.accountMargin !== null) {
      proposalMargin = n(r.accountMargin.amount);
      if (usedMargin !== null) {
        const usedAfter = new Decimal(usedMargin).plus(proposalMargin);
        proposalFreeMarginAfter = n(equityD.minus(usedAfter));
        proposalUtilizationAfterPercent =
          input.equity > 0 ? n(usedAfter.div(equityD).times(100)) : null;
      }
    } else {
      if (!r.ok) {
        assumptions.push(
          `Proposed trade margin not estimable: ${r.errors[0]?.message ?? "unknown"}.`,
        );
      } else {
        assumptions.push(
          `Proposed trade margin not valued in ${input.accountCurrency} (conversion unavailable).`,
        );
      }
    }
  }

  // ── Threshold rules ────────────────────────────────────────────────────────
  if (utilization !== null && profile.maxMarginUtilizationPercent !== null) {
    const limit = profile.maxMarginUtilizationPercent;
    if (utilization >= limit) {
      const act = resolveRuleAction(profile, "MARGIN_INSUFFICIENT");
      evaluations.push({
        code: "MARGIN_INSUFFICIENT",
        action: act.action,
        fired: true,
        message: `Margin utilization ${utilization.toFixed(1)}% reached the configured limit ${limit}%.`,
        details: {
          utilizationPercent: utilization.toFixed(1),
          limitPercent: String(limit),
          usedMargin: usedMargin?.toFixed(2) ?? "—",
          freeMargin: freeMargin?.toFixed(2) ?? "—",
        },
      });
    } else if (utilization >= limit * 0.8) {
      const act = resolveRuleAction(profile, "MARGIN_UTILIZATION_WARNING");
      evaluations.push({
        code: "MARGIN_UTILIZATION_WARNING",
        action: act.action,
        fired: true,
        message: `Margin utilization ${utilization.toFixed(1)}% is within 20% of the configured limit ${limit}%.`,
        details: { utilizationPercent: utilization.toFixed(1), limitPercent: String(limit) },
      });
    }
  }

  if (profile.minFreeMargin !== null && freeMargin !== null && freeMargin < profile.minFreeMargin) {
    const act = resolveRuleAction(profile, "MARGIN_INSUFFICIENT");
    evaluations.push({
      code: "MARGIN_INSUFFICIENT",
      action: act.action,
      fired: true,
      message: `Free margin ${freeMargin.toFixed(2)} ${input.accountCurrency} is below the configured minimum ${profile.minFreeMargin.toFixed(2)}.`,
      details: {
        freeMargin: freeMargin.toFixed(2),
        minFreeMargin: profile.minFreeMargin.toFixed(2),
      },
    });
  }

  if (
    input.proposal &&
    proposalMargin !== null &&
    usedMargin !== null &&
    proposalFreeMarginAfter !== null &&
    freeMargin !== null &&
    proposalFreeMarginAfter < 0
  ) {
    const act = resolveRuleAction(profile, "MARGIN_INSUFFICIENT");
    evaluations.push({
      code: "MARGIN_INSUFFICIENT",
      action: act.action,
      fired: true,
      message: `The proposed trade would need ${proposalMargin.toFixed(2)} ${input.accountCurrency} margin but only ${freeMargin?.toFixed(2)} is free — the estimate proves insufficient margin.`,
      details: {
        proposalMargin: proposalMargin.toFixed(2),
        freeMarginNow: freeMargin?.toFixed(2) ?? "—",
        freeMarginAfter: proposalFreeMarginAfter.toFixed(2),
      },
    });
  }

  // Data-uncertainty disclosure: NOT a rule violation (nothing was breached) —
  // surfaced as `uncertainties` so decisions keep their clean ALLOW/INFO shape.
  const uncertainties: string[] = [];
  if (unestimatedTradeIds.length > 0) {
    uncertainties.push(
      `Margin could not be estimated for ${unestimatedTradeIds.length} position(s) (missing leverage/margin-rate or conversion) — utilization UNDERSTATES true usage.`,
    );
  }

  assumptions.push(
    "All margin figures are APPROXIMATE flat-rate estimates — the broker server computes the binding requirement.",
  );
  if (input.accountLeverage === null) {
    assumptions.push(
      "No account leverage configured — instrument-spec margin rates were used where available.",
    );
  }

  return {
    usedMargin,
    availableMargin: usedMargin !== null ? n(new Decimal(input.equity).minus(used)) : null,
    marginUtilizationPercent: utilization,
    freeMargin,
    proposalMargin,
    proposalFreeMarginAfter,
    proposalUtilizationAfterPercent,
    unestimatedTradeIds,
    uncertainties,
    evaluations,
    assumptions,
  };
}
