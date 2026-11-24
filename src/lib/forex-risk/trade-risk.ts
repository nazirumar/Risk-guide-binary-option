/**
 * Phase 4 — Individual trade risk evaluation (spec §5).
 *
 * Uses the VERIFIED Phase 3 engines — pip geometry from `pipDistance`,
 * money risk from `calculatePipValue` (account-currency conversion with
 * explicit provenance). No simplified pip formula.
 *
 * Checks (each returns a RuleEvaluation the decision aggregator combines):
 *   proposal validity (prices/volume/spec) → TRADE_RISK_INVALID
 *   missing stop-loss (when requireStopLoss) → TRADE_RISK_MISSING_STOP_LOSS
 *   stop-loss below minimum distance → MIN_STOP_LOSS_DISTANCE
 *   volume above max lots → TRADE_SIZE_LIMIT
 *   monetary risk above the per-trade budget → TRADE_RISK_EXCEEDS_LIMIT
 *     with details { proposedRisk, permittedRisk, excessRisk } — the §5
 *     example shape ($15 vs $10 permitted → BLOCK, excess $5).
 */
import Decimal from "decimal.js";
import {
  calculatePipValue,
  pipDistance,
  type FxRateProvider,
  type ForexInstrumentSpec,
  type ForexDirection,
  type ConvertOptions,
} from "@/lib/forex";
import {
  effectivePerTradeBudget,
  resolveRuleAction,
  type ForexRiskProfileConfig,
} from "./risk-profile";
import type { RuleEvaluation } from "./decision";

export interface TradeRiskProposalInput {
  spec: ForexInstrumentSpec;
  direction: ForexDirection;
  entryPrice: number | string;
  stopLossPrice?: number | string | null;
  volumeLots: number | string;
  /** Estimated round-turn cost per lot in ACCOUNT currency (Phase 3). */
  estimatedCostsPerLot?: number | string | null;
}

export interface TradeRiskAccountContext {
  /** The basis the per-trade percent budget applies to (equity or balance). */
  basisValue: number;
  accountCurrency: string;
  rateProvider: FxRateProvider;
  rateOptions?: ConvertOptions;
}

export interface TradeRiskEvaluation {
  evaluations: RuleEvaluation[];
  /** Estimated monetary risk in ACCOUNT currency (null when not computable). */
  proposedRisk: number | null;
  /** Risk as % of the basis (null when not computable). */
  proposedRiskPercent: number | null;
  /** Effective per-trade budget after streak reduction (null when unset). */
  permittedRisk: number | null;
  stopLossPips: number | null;
  assumptions: string[];
  warnings: { code: RuleEvaluation["code"]; message: string; details?: Record<string, string> }[];
}

const D = (v: number | string) => new Decimal(v);
const n = (d: Decimal) => d.toNumber();

/**
 * Evaluate ONE proposed trade against the per-trade rules. Pure; DB-free.
 * `streakActive` applies the loss-streak REDUCTION to the budget (§12).
 */
export function evaluateTradeRiskLimits(
  proposal: TradeRiskProposalInput,
  account: TradeRiskAccountContext,
  config: ForexRiskProfileConfig,
  streakActive: boolean,
): TradeRiskEvaluation {
  const evaluations: RuleEvaluation[] = [];
  const assumptions: string[] = [];
  const warnings: TradeRiskEvaluation["warnings"] = [];

  const act = (code: Parameters<typeof resolveRuleAction>[1]) => resolveRuleAction(config, code);

  // ── Proposal validity ──────────────────────────────────────────────────────
  const entry = safeDecimal(proposal.entryPrice);
  const sl = proposal.stopLossPrice == null ? null : safeDecimal(proposal.stopLossPrice);
  const volume = safeDecimal(proposal.volumeLots);
  const validPrices = entry !== null && entry.greaterThan(0);
  const validVolume = volume !== null && volume.greaterThan(0);

  if (!validPrices || !validVolume || (sl !== null && !sl.greaterThan(0))) {
    evaluations.push({
      code: "TRADE_RISK_INVALID",
      action: act("TRADE_RISK_INVALID").action,
      fired: true,
      message: !validPrices
        ? `Invalid entry price ${proposal.entryPrice} — the proposal cannot be risk-assessed.`
        : !validVolume
          ? `Invalid volume ${proposal.volumeLots} — must be a positive lot size.`
          : `Invalid stop-loss ${proposal.stopLossPrice} — must be a positive price.`,
      details: {
        entryPrice: String(proposal.entryPrice),
        stopLossPrice: String(proposal.stopLossPrice),
        volumeLots: String(proposal.volumeLots),
      },
    });
    return {
      evaluations,
      proposedRisk: null,
      proposedRiskPercent: null,
      permittedRisk: null,
      stopLossPips: null,
      assumptions,
      warnings,
    };
  }

  const spec = proposal.spec;
  if (!(spec.pipSize > 0 && spec.contractSize > 0)) {
    evaluations.push({
      code: "TRADE_RISK_INVALID",
      action: act("TRADE_RISK_INVALID").action,
      fired: true,
      message: `Instrument specification for ${spec.symbol} is invalid (pipSize/contractSize).`,
      details: { symbol: spec.symbol },
    });
    return {
      evaluations,
      proposedRisk: null,
      proposedRiskPercent: null,
      permittedRisk: null,
      stopLossPips: null,
      assumptions,
      warnings,
    };
  }

  // ── Stop-loss requirements ─────────────────────────────────────────────────
  let stopLossPips: number | null = null;
  let slPipsDecimal: Decimal | null = null;
  if (sl === null || !sl.greaterThan(0)) {
    if (config.requireStopLoss) {
      evaluations.push({
        code: "TRADE_RISK_MISSING_STOP_LOSS",
        action: act("TRADE_RISK_MISSING_STOP_LOSS").action,
        fired: true,
        message: `No stop-loss on the proposed ${spec.symbol} ${proposal.direction} position — the profile requires one before approval.`,
        details: { symbol: spec.symbol, requireStopLoss: "true" },
      });
    }
    // Without an SL the monetary risk is unbounded — never computed as zero.
    assumptions.push(
      "No stop-loss: monetary risk is UNBOUNDED; only volume/position limits apply.",
    );
    stopLossPips = null;
  } else {
    const slPips = pipDistance(entry, sl, spec);
    slPipsDecimal = slPips;
    stopLossPips = n(slPips);
    const minPips = config.minStopLossPips;
    if (minPips !== null && slPips.lessThan(minPips)) {
      evaluations.push({
        code: "MIN_STOP_LOSS_DISTANCE",
        action: act("MIN_STOP_LOSS_DISTANCE").action,
        fired: true,
        message: `Stop-loss distance ${slPips.toFixed(1)} pips is below the configured minimum ${minPips} pips.`,
        details: { stopLossPips: slPips.toFixed(1), minimumPips: String(minPips) },
      });
    }
  }

  // ── Volume cap ─────────────────────────────────────────────────────────────
  if (config.maxLots !== null && volume.greaterThan(config.maxLots)) {
    evaluations.push({
      code: "TRADE_SIZE_LIMIT",
      action: act("TRADE_SIZE_LIMIT").action,
      fired: true,
      message: `Volume ${volume.toFixed(2)} lots exceeds the configured maximum ${config.maxLots} lots.`,
      details: { volumeLots: volume.toFixed(2), maxLots: String(config.maxLots) },
    });
  }

  // ── Monetary risk via the Phase 3 pip-value engine ─────────────────────────
  let proposedRisk: number | null = null;
  if (sl !== null && slPipsDecimal !== null) {
    const pipVal = calculatePipValue(
      1,
      spec,
      account.accountCurrency,
      account.rateProvider,
      account.rateOptions ?? {},
    );
    if (!pipVal.available) {
      evaluations.push({
        code: "TRADE_RISK_INVALID",
        action: act("TRADE_RISK_INVALID").action,
        fired: true,
        message: `Cannot risk-assess the trade: pip value in ${account.accountCurrency} is unavailable (${pipVal.message}).`,
        details: { quoteCurrency: spec.quote, accountCurrency: account.accountCurrency },
      });
      return {
        evaluations,
        proposedRisk: null,
        proposedRiskPercent: null,
        permittedRisk: null,
        stopLossPips,
        assumptions,
        warnings,
      };
    }
    warnings.push(
      ...pipVal.warnings.map((w) => ({ code: "TRADE_RISK_INVALID" as const, message: w.message })),
    );
    const riskPerLot = slPipsDecimal.times(pipVal.pipValuePerLot);
    const costs =
      proposal.estimatedCostsPerLot != null ? D(proposal.estimatedCostsPerLot) : new Decimal(0);
    const totalRisk = riskPerLot.plus(costs).times(volume);
    proposedRisk = n(totalRisk);
    assumptions.push(
      `Risk = SL pips × pip value per lot (${pipVal.pipValuePerLot.toFixed(4)} ${account.accountCurrency}/lot) × volume + costs, via path ${pipVal.conversion.path.join("→")}.`,
    );
  }

  // ── Budget comparison ──────────────────────────────────────────────────────
  const budget = effectivePerTradeBudget(config, account.basisValue, streakActive);
  const proposedRiskPercent =
    proposedRisk !== null ? (proposedRisk / account.basisValue) * 100 : null;

  if (proposedRisk !== null && budget.amount !== null) {
    const proposed = D(proposedRisk);
    const permitted = D(budget.amount);
    if (proposed.greaterThan(permitted)) {
      evaluations.push({
        code: "TRADE_RISK_EXCEEDS_LIMIT",
        action: act("TRADE_RISK_EXCEEDS_LIMIT").action,
        fired: true,
        message: `Proposed risk ${proposed.toFixed(2)} ${account.accountCurrency} exceeds the permitted per-trade budget ${permitted.toFixed(2)} ${account.accountCurrency}.`,
        details: {
          proposedRisk: proposed.toFixed(2),
          permittedRisk: permitted.toFixed(2),
          excessRisk: proposed.minus(permitted).toFixed(2),
          riskPercent: proposedRiskPercent?.toFixed(3) ?? "—",
        },
      });
    }
  }
  if (budget.reducedByStreak) {
    assumptions.push(
      `Per-trade budget reduced by the loss-streak rule (−${config.lossStreakRiskReductionPercent}%): risk reduction ONLY, never escalation.`,
    );
  }

  return {
    evaluations,
    proposedRisk,
    proposedRiskPercent,
    permittedRisk: budget.amount,
    stopLossPips,
    assumptions,
    warnings,
  };
}

// ─── helpers ─────────────────────────────────────────────────────────────────

function safeDecimal(v: number | string | null): Decimal | null {
  if (v === null) return null;
  try {
    const d = new Decimal(v);
    return d.isFinite() ? d : null;
  } catch {
    return null;
  }
}
