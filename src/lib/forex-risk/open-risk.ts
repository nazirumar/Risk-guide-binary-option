/**
 * Phase 4 — Total open risk engine (spec §6).
 *
 * Aggregates risk across ALL open forex positions of ONE account (the
 * caller dedupes — positions arrive keyed by unique trade id and this
 * engine never merges two ids).
 *
 * For every open position it distinguishes (§6):
 *   - INITIAL risk: |entry − SL| priced at the entry pip value
 *   - CURRENT remaining risk: |currentPrice − SL| priced at the current
 *     pip value (movement since entry does NOT reduce stop-loss risk)
 *   - Unrealized P&L (a DIFFERENT quantity — never merged into risk)
 *   - Realized loss (closed portion — handled by the daily-loss engine)
 *
 * A position WITHOUT a stop-loss is flagged MISSING_STOP_LOSS and risked
 * per the configured policy (never zero):
 *   FULL_PER_TRADE_BUDGET → the per-trade budget from the profile
 *   REFERENCE_PRICE       → |entry − reference price| × pip value, where
 *                            the reference price is the supplied worst-case
 *                            adverse reference (caller supplies it)
 */
import Decimal from "decimal.js";
import {
  calculatePipValue,
  calculateForexPnl,
  pipDistance,
  type FxRateProvider,
  type ForexInstrumentSpec,
  type ForexDirection,
  type ConvertOptions,
} from "@/lib/forex";
import { resolveRuleAction, type ForexRiskProfileConfig } from "./risk-profile";
import type { RuleEvaluation } from "./decision";

export interface OpenPositionInput {
  /** Unique trade id — dedup key. */
  tradeId: string;
  symbol: string;
  spec: ForexInstrumentSpec;
  direction: ForexDirection;
  volumeLots: number | string;
  entryPrice: number | string;
  /** Current live stop-loss (may have been moved). Null = no stop. */
  stopLossPrice?: number | string | null;
  /** Current/reference price for remaining risk + floating P&L. Null = entry only. */
  currentPrice?: number | string | null;
  /** Reference price for the REFERENCE_PRICE no-stop policy. */
  referenceAdversePrice?: number | string | null;
  /** Commission+swap already accrued (account currency, signed swap). */
  accruedFees?: number | string | null;
}

export interface OpenPositionRisk {
  tradeId: string;
  symbol: string;
  direction: ForexDirection;
  volumeLots: number;
  hasStopLoss: boolean;
  /** Initial risk at entry (account currency). Null when uncomputable. */
  initialRisk: number | null;
  /** Remaining risk to the CURRENT stop (account currency). Null when no stop. */
  remainingRisk: number | null;
  /** Floating P&L (account currency), distinct from risk. Null when no current price. */
  unrealizedPnl: number | null;
  missingStopLoss: boolean;
  conversionPath?: string[];
  conversionUnavailable?: string;
}

export interface OpenRiskResult {
  positions: OpenPositionRisk[];
  /** Total open risk (account currency) under the configured policy. */
  totalOpenRisk: number;
  totalOpenRiskPercent: number;
  /** Remaining permitted open risk (null when no open-risk limit). */
  remainingOpenRisk: number | null;
  missingStopLossTradeIds: string[];
  /** Positions whose individual risk alone exceeds the per-trade budget. */
  positionsExceedingIndividualLimit: string[];
  evaluations: RuleEvaluation[];
  assumptions: string[];
}

const D = (v: number | string) => new Decimal(v);
const n = (d: Decimal) => d.toNumber();

export function evaluateOpenRisk(
  positions: readonly OpenPositionInput[],
  args: {
    config: ForexRiskProfileConfig;
    basisValue: number;
    accountCurrency: string;
    rateProvider: FxRateProvider;
    rateOptions?: ConvertOptions;
  },
): OpenRiskResult {
  const { config } = args;
  const evaluations: RuleEvaluation[] = [];
  const assumptions: string[] = [];
  const out: OpenPositionRisk[] = [];
  const missingStopLossTradeIds: string[] = [];
  const positionsExceedingIndividualLimit: string[] = [];

  // Duplicate-position guard (§6 "do not double-count the same position"):
  // the first occurrence of a tradeId wins; later duplicates are dropped.
  const seenIds = new Set<string>();
  const uniquePositions: readonly OpenPositionInput[] = positions.filter((p) => {
    if (seenIds.has(p.tradeId)) return false;
    seenIds.add(p.tradeId);
    return true;
  });
  if (uniquePositions.length !== positions.length) {
    assumptions.push(
      `${positions.length - uniquePositions.length} duplicate position row(s) dropped — each position is counted once.`,
    );
  }

  // Per-trade budget for the no-stop policy + individual-limit checks.
  const perTradeBudget =
    config.maxRiskPerTradePercent !== null
      ? (args.basisValue * config.maxRiskPerTradePercent) / 100
      : config.maxFixedCashRisk;

  for (const pos of uniquePositions) {
    const volume = D(pos.volumeLots);
    const entry = D(pos.entryPrice);
    const current = pos.currentPrice == null ? null : D(pos.currentPrice);
    const sl = pos.stopLossPrice == null ? null : D(pos.stopLossPrice);

    const pipVal = calculatePipValue(
      1,
      pos.spec,
      args.accountCurrency,
      args.rateProvider,
      args.rateOptions ?? {},
    );
    const path = pipVal.available ? pipVal.conversion.path : undefined;

    let initialRisk: number | null = null;
    let remainingRisk: number | null = null;
    let unrealizedPnl: number | null = null;
    let conversionUnavailable: string | undefined;

    // ── Initial risk: entry → SL ──────────────────────────────────────────────
    if (sl !== null && sl.greaterThan(0)) {
      const slPips = pipDistance(entry, sl, pos.spec);
      initialRisk = pipVal.available ? n(slPips.times(pipVal.pipValuePerLot).times(volume)) : null;
    }

    // ── Remaining risk: CURRENT price → CURRENT stop (or policy fallback) ────
    if (sl !== null && sl.greaterThan(0)) {
      const ref = current ?? entry;
      const slPipsCurrent = pipDistance(ref, sl, pos.spec);
      remainingRisk = pipVal.available
        ? n(slPipsCurrent.times(pipVal.pipValuePerLot).times(volume))
        : null;
    } else {
      missingStopLossTradeIds.push(pos.tradeId);
      // Never zero (§6): apply the configured policy.
      if (config.missingStopLossPolicy === "FULL_PER_TRADE_BUDGET" && perTradeBudget !== null) {
        remainingRisk = perTradeBudget;
        assumptions.push(
          `Position ${pos.tradeId} (${pos.symbol}) has no stop-loss — risked at the full per-trade budget (${perTradeBudget.toFixed(2)}) per the profile policy.`,
        );
      } else if (
        config.missingStopLossPolicy === "REFERENCE_PRICE" &&
        pos.referenceAdversePrice != null
      ) {
        const ref = D(pos.referenceAdversePrice);
        const pips = pipDistance(current ?? entry, ref, pos.spec);
        remainingRisk = pipVal.available
          ? n(pips.times(pipVal.pipValuePerLot).times(volume))
          : null;
        assumptions.push(
          `Position ${pos.tradeId} (${pos.symbol}) has no stop-loss — risked to the supplied adverse reference price.`,
        );
      } else {
        remainingRisk = null;
        assumptions.push(
          `Position ${pos.tradeId} (${pos.symbol}) has no stop-loss and no applicable policy value — its risk is UNKNOWN, not zero.`,
        );
      }
    }

    // ── Floating P&L (distinct from risk) ─────────────────────────────────────
    if (current !== null) {
      const pnl = calculateForexPnl({
        direction: pos.direction,
        entryPrice: entry,
        exitPrice: current,
        volume,
        spec: pos.spec,
        pnlType: "UNREALIZED",
        commission: pos.accruedFees == null ? 0 : Math.max(0, Number(pos.accruedFees)),
        swap: 0,
        otherFees: 0,
        accountCurrency: args.accountCurrency,
        rateProvider: args.rateProvider,
        rateOptions: args.rateOptions ?? {},
      });
      if (pnl.ok) {
        unrealizedPnl = pnl.grossAccount !== null ? n(pnl.grossAccount) : null;
      }
    }
    if (!pipVal.available) conversionUnavailable = pipVal.message;

    // ── Individual-limit check (§6 "positions exceeding individual limits") ──
    const riskForLimit = remainingRisk ?? initialRisk;
    if (riskForLimit !== null && perTradeBudget !== null && riskForLimit > perTradeBudget) {
      positionsExceedingIndividualLimit.push(pos.tradeId);
    }

    out.push({
      tradeId: pos.tradeId,
      symbol: pos.symbol,
      direction: pos.direction,
      volumeLots: n(volume),
      hasStopLoss: sl !== null && sl.greaterThan(0),
      initialRisk,
      remainingRisk,
      unrealizedPnl,
      missingStopLoss: sl === null || !sl.greaterThan(0),
      conversionPath: path,
      conversionUnavailable,
    });
  }

  // ── Totals (never double-counted: one entry per unique tradeId) ────────────
  const riskable = out.map((p) => p.remainingRisk).filter((v): v is number => v !== null);
  const unknownRiskCount = out.length - riskable.length;
  const totalOpenRisk = riskable.reduce((a, b) => a + b, 0);
  const totalOpenRiskPercent = args.basisValue > 0 ? (totalOpenRisk / args.basisValue) * 100 : 0;

  // ── Open-risk rules ────────────────────────────────────────────────────────
  const actOpen = resolveRuleAction(config, "OPEN_RISK_LIMIT_EXCEEDED");
  const caps: number[] = [];
  if (config.maxTotalOpenRiskPercent !== null)
    caps.push((args.basisValue * config.maxTotalOpenRiskPercent) / 100);
  if (config.maxTotalOpenRiskAmount !== null) caps.push(config.maxTotalOpenRiskAmount);
  const openRiskCap = caps.length > 0 ? Math.min(...caps) : null;
  const remainingOpenRisk = openRiskCap !== null ? Math.max(0, openRiskCap - totalOpenRisk) : null;
  if (openRiskCap !== null && totalOpenRisk > openRiskCap) {
    evaluations.push({
      code: "OPEN_RISK_LIMIT_EXCEEDED",
      action: actOpen.action,
      fired: true,
      message: `Total open risk ${totalOpenRisk.toFixed(2)} ${args.accountCurrency} exceeds the portfolio cap ${openRiskCap.toFixed(2)} ${args.accountCurrency}.`,
      details: {
        totalOpenRisk: totalOpenRisk.toFixed(2),
        permittedOpenRisk: openRiskCap.toFixed(2),
        excessOpenRisk: (totalOpenRisk - openRiskCap).toFixed(2),
        openRiskPercent: totalOpenRiskPercent.toFixed(3),
      },
    });
  }

  if (config.maxOpenPositions !== null && out.length > config.maxOpenPositions) {
    const act = resolveRuleAction(config, "MAX_OPEN_POSITIONS_EXCEEDED");
    evaluations.push({
      code: "MAX_OPEN_POSITIONS_EXCEEDED",
      action: act.action,
      fired: true,
      message: `${out.length} open positions exceed the configured maximum ${config.maxOpenPositions}.`,
      details: {
        openPositions: String(out.length),
        maxOpenPositions: String(config.maxOpenPositions),
      },
    });
  }

  if (missingStopLossTradeIds.length > 0) {
    const act = resolveRuleAction(config, "TRADE_RISK_MISSING_STOP_LOSS");
    evaluations.push({
      code: "TRADE_RISK_MISSING_STOP_LOSS",
      action: act.action,
      fired: true,
      message: `${missingStopLossTradeIds.length} open position(s) have no stop-loss: ${missingStopLossTradeIds.join(", ")}.`,
      details: {
        positions: missingStopLossTradeIds.join(", "),
        policy: config.missingStopLossPolicy,
      },
    });
  }
  for (const tradeId of positionsExceedingIndividualLimit) {
    const act = resolveRuleAction(config, "TRADE_RISK_EXCEEDS_LIMIT");
    evaluations.push({
      code: "TRADE_RISK_EXCEEDS_LIMIT",
      action: act.action,
      fired: true,
      message: `Open position ${tradeId} alone risks more than the per-trade budget.`,
      details: { tradeId, policy: "per-trade budget" },
    });
  }
  if (unknownRiskCount > 0) {
    assumptions.push(
      `${unknownRiskCount} position(s) have UNKNOWN risk (no stop and no policy value) — the total open risk UNDERSTATES true exposure.`,
    );
  }

  return {
    positions: out,
    totalOpenRisk,
    totalOpenRiskPercent,
    remainingOpenRisk,
    missingStopLossTradeIds,
    positionsExceedingIndividualLimit,
    evaluations,
    assumptions,
  };
}
