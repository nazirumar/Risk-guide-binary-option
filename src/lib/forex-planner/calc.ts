/**
 * Phase 7 — Planner workspace calculator (spec §4/§9).
 *
 * ORCHESTRATION ONLY: every formula delegates to the VERIFIED Phase 3
 * engines — `evaluateSlTp` (direction-aware level validation, distances,
 * R:R), `calculatePipValue` (account-currency pip value with provenance),
 * `calculatePositionSize` (risk-budget sizing with broker-grid flooring) and
 * `estimateMargin` (notional + margin approximation). No pip/lot/margin math
 * is duplicated here and none ever enters a React component — the client
 * calls this bundle through the planner actions and renders the numbers.
 *
 * Multiple targets scale ONE position: TP1/TP2/TP3 are partial-exit levels,
 * never independent trades (§9). The blended R:R weights per-target R:R by
 * the planned partial shares (equal split, disclosed, when the trader gave
 * no shares).
 */
import Decimal from "decimal.js";
import {
  calculatePipValue,
  calculatePositionSize,
  estimateMargin,
  evaluateSlTp,
  pipDistance,
  normalizeVolume,
  convertCurrency,
  type ForexInstrumentSpec,
  type FxRateProvider,
  type ConvertOptions,
  type PriceLike,
  type RiskBasis,
} from "@/lib/forex";

export type PlannerDirection = "BUY" | "SELL";

const D = (v: PriceLike) => new Decimal(v);

export interface PlannerTargetInput {
  level: number;
  price: PriceLike;
  partialPercent?: PriceLike | null;
}

export interface PlannerCalcInput {
  spec: ForexInstrumentSpec;
  direction: PlannerDirection;
  entryPrice: PriceLike;
  stopLossPrice?: PriceLike | null;
  targets?: readonly PlannerTargetInput[];
  /** Explicit planned volume; when absent the sizing engine computes it. */
  volumeLots?: PriceLike | null;
  riskBasis: RiskBasis;
  basisValue: PriceLike;
  riskPercentage?: PriceLike | null;
  fixedCashRisk?: PriceLike | null;
  accountCurrency: string;
  rateProvider: FxRateProvider;
  rateOptions?: ConvertOptions;
  leverage?: number | null;
  estimatedCostsPerLot?: PriceLike | null;
}

export interface PlannerCalcError {
  code: string;
  message: string;
}
export interface PlannerCalcWarning {
  code: string;
  message: string;
}

export interface PlannerTargetCalc {
  level: number;
  valid: boolean;
  error: string | null;
  price: Decimal | null;
  /** |entry − TP| in price units and pips (null when invalid). */
  distancePrice: Decimal | null;
  distancePips: Decimal | null;
  /** reward pips ÷ risk pips — null unless SL and TP are both valid. */
  rrRatio: Decimal | null;
  /** THEORETICAL cash reward at this target (account currency). */
  rewardAccount: Decimal | null;
  partialPercent: number | null;
}

export interface PlannerCalcResult {
  ok: boolean;
  errors: PlannerCalcError[];
  warnings: PlannerCalcWarning[];
  assumptions: string[];
  /** Internal direction used by the Phase 3 engines. */
  forexDirection: "LONG" | "SHORT";
  entryPrice: Decimal | null;
  stopLossPrice: Decimal | null;
  stopLossDistancePrice: Decimal | null;
  stopLossDistancePips: Decimal | null;
  /** Pip value per 1.0 lot in quote + account currency, with provenance. */
  pipValuePerLotQuote: Decimal | null;
  pipValuePerLot: Decimal | null;
  conversionPath: string[];
  conversionEstimated: boolean;
  conversionStale: boolean;
  /** "PERCENT" | "FIXED" | null (no/ambiguous risk mode). */
  riskMode: "PERCENT" | "FIXED" | null;
  /** The cash budget the risk mode asks for (account currency). */
  intendedRisk: Decimal | null;
  /** Sizing-engine output (null when an explicit volume was supplied). */
  theoreticalLots: Decimal | null;
  normalizedLots: Decimal | null;
  /** Explicit volume floored onto the broker grid, or the normalized lots. */
  plannedVolumeUsed: Decimal | null;
  /** plannedVolumeUsed × (SL pips × pip value + costs) — the real estimate. */
  estimatedActualRisk: Decimal | null;
  estimatedActualRiskPercent: Decimal | null;
  remainingRiskBudget: Decimal | null;
  targets: PlannerTargetCalc[];
  /** Partial-share weighted R:R across the targets (§9). */
  blendedRR: Decimal | null;
  /** Partial-share weighted THEORETICAL reward (account currency). */
  blendedRewardAccount: Decimal | null;
  /** How the blended weights were derived — shown in the UI. */
  blendBasis: "SINGLE_TARGET" | "PLANNED_SHARES" | "EQUAL_SPLIT" | null;
  /** Margin approximation (account currency) + quote notional (§4). */
  marginEstimate: Decimal | null;
  marginEstimateQuote: Decimal | null;
  notionalExposureQuote: Decimal | null;
  notionalExposureAccount: Decimal | null;
  marginApproximate: boolean | null;
  /** Account basis snapshot the numbers were computed against. */
  basisValue: Decimal | null;
  riskBasis: RiskBasis;
}

/**
 * Run the full planner calculation bundle. ALWAYS returns a result — invalid
 * inputs surface in `errors` (the UI renders them next to the fields); only
 * numeric results the engines could compute are non-null.
 */
export function calculatePlannerBundle(input: PlannerCalcInput): PlannerCalcResult {
  const errors: PlannerCalcError[] = [];
  const warnings: PlannerCalcWarning[] = [];
  const assumptions: string[] = [];
  const forexDirection = input.direction === "SELL" ? "SHORT" : "LONG";
  const spec = input.spec;

  const entry = toDec(input.entryPrice);
  const sl = input.stopLossPrice != null ? toDec(input.stopLossPrice) : null;
  const entryValid = entry !== null && entry.greaterThan(0);
  const slValid = sl !== null && sl.greaterThan(0);
  if (input.entryPrice != null && !entryValid) {
    errors.push({ code: "INVALID_ENTRY", message: "Entry price must be a positive number." });
  }
  if (input.stopLossPrice != null && !slValid) {
    errors.push({ code: "INVALID_STOP_LOSS", message: "Stop-loss must be a positive number." });
  }

  // ── Pip value (needed by everything monetary) ───────────────────────────────
  let pipValuePerLotQuote: Decimal | null = null;
  let pipValuePerLot: Decimal | null = null;
  let conversionPath: string[] = [];
  let conversionEstimated = false;
  let conversionStale = false;
  if (spec.pipSize > 0 && spec.contractSize > 0) {
    const pipVal = calculatePipValue(
      1,
      spec,
      input.accountCurrency,
      input.rateProvider,
      input.rateOptions ?? {},
    );
    if (pipVal.available) {
      pipValuePerLotQuote = pipVal.pipValuePerLotQuote;
      pipValuePerLot = pipVal.pipValuePerLot;
      conversionPath = pipVal.conversion.path;
      conversionEstimated = pipVal.conversion.estimated;
      conversionStale = pipVal.conversion.stale;
      assumptions.push(
        `Pip value via path ${pipVal.conversion.path.join("→")}${pipVal.conversion.estimated ? " (estimated rate)" : ""}.`,
      );
    } else {
      errors.push({
        code: "PIP_VALUE_UNAVAILABLE",
        message: `Pip value in ${input.accountCurrency.toUpperCase()} unavailable: ${pipVal.message}`,
      });
    }
  } else {
    errors.push({
      code: "INVALID_SPEC",
      message: `Instrument specification for ${spec.symbol} is invalid (pipSize/contractSize).`,
    });
  }

  // ── SL distance + side validation via the SL/TP engine ─────────────────────
  let stopLossDistancePrice: Decimal | null = null;
  let stopLossDistancePips: Decimal | null = null;
  if (entryValid && slValid) {
    const slTp = evaluateSlTp({
      direction: forexDirection,
      entryPrice: entry,
      stopLoss: sl,
      spec,
    });
    if (slTp.ok) {
      stopLossDistancePrice = slTp.stopLossDistance?.price ?? null;
      stopLossDistancePips = slTp.stopLossDistance?.pips ?? null;
    } else {
      errors.push(...slTp.errors.map((e) => ({ code: e.code, message: e.message })));
    }
  }

  // ── Risk mode ───────────────────────────────────────────────────────────────
  const hasPct = input.riskPercentage != null;
  const hasFixed = input.fixedCashRisk != null;
  let riskMode: PlannerCalcResult["riskMode"] = null;
  if (hasPct && hasFixed) {
    errors.push({
      code: "AMBIGUOUS_RISK_MODE",
      message: "Use either a risk percentage or a fixed cash risk — not both.",
    });
  } else if (hasPct) {
    riskMode = "PERCENT";
  } else if (hasFixed) {
    riskMode = "FIXED";
  }

  // ── Sizing (skip the sizing engine when an explicit volume is supplied) ────
  let intendedRisk: Decimal | null = null;
  let theoreticalLots: Decimal | null = null;
  let normalizedLots: Decimal | null = null;
  let plannedVolumeUsed: Decimal | null = null;
  let estimatedActualRisk: Decimal | null = null;
  let estimatedActualRiskPercent: Decimal | null = null;
  let remainingRiskBudget: Decimal | null = null;

  const basisValue = toDec(input.basisValue);
  const basisValid = basisValue !== null && basisValue.greaterThan(0);
  if (!basisValid && input.basisValue != null) {
    errors.push({ code: "INVALID_BASIS", message: "Account basis value must be positive." });
  }

  if (input.volumeLots != null) {
    // Explicit volume path — floor DOWN onto the broker grid (never up).
    const vol = toDec(input.volumeLots);
    if (vol === null || vol.lessThanOrEqualTo(0)) {
      errors.push({ code: "INVALID_VOLUME", message: "Volume must be a positive lot size." });
    } else {
      const grid = normalizeVolume(vol, spec);
      if (grid === null) {
        errors.push({
          code: "VOLUME_BELOW_MIN",
          message: `Volume ${vol.toFixed(2)} is below the broker minimum ${spec.volumeMin} lots.`,
        });
      } else {
        if (grid.lessThan(vol)) {
          warnings.push({
            code: "VOLUME_NORMALIZED",
            message: `Volume floored to the broker grid: ${vol.toFixed(2)} → ${grid.toFixed(2)} lots.`,
          });
        }
        plannedVolumeUsed = grid;
        const riskPerLot =
          stopLossDistancePips !== null && pipValuePerLot !== null
            ? stopLossDistancePips.times(pipValuePerLot).plus(costsPerLotOf(input))
            : null;
        if (riskPerLot !== null) {
          estimatedActualRisk = riskPerLot.times(grid);
          if (basisValid)
            estimatedActualRiskPercent = estimatedActualRisk.div(basisValue).times(100);
          warnings.push({
            code: "ESTIMATED_RISK",
            message:
              "Actual risk is an ESTIMATE — real fill, spread, slippage and swap can differ.",
          });
        }
      }
    }
  } else if (entryValid && slValid && basisValid && riskMode !== null) {
    const sizing = calculatePositionSize({
      symbol: spec.symbol,
      spec,
      basis: input.riskBasis,
      basisValue: basisValue as Decimal,
      riskPercentage: input.riskPercentage ?? undefined,
      fixedCashRisk: input.fixedCashRisk ?? undefined,
      entryPrice: entry,
      stopLossPrice: sl,
      estimatedCostsPerLot: input.estimatedCostsPerLot,
      accountCurrency: input.accountCurrency,
      rateProvider: input.rateProvider,
      rateOptions: input.rateOptions,
    });
    if (sizing.ok) {
      intendedRisk = sizing.intendedRiskAmount;
      theoreticalLots = sizing.theoreticalLots;
      normalizedLots = sizing.normalizedLots;
      plannedVolumeUsed = sizing.normalizedLots;
      estimatedActualRisk = sizing.estimatedActualRisk;
      estimatedActualRiskPercent = sizing.estimatedActualRiskPercentage;
      remainingRiskBudget = sizing.remainingRiskBudget;
      assumptions.push(...sizing.warnings.map((w) => w.message));
    } else {
      errors.push(...sizing.errors.map((e) => ({ code: e.code, message: e.message })));
      warnings.push(...sizing.warnings);
    }
  }
  if (hasPct && basisValid) {
    const pct = toDec(input.riskPercentage);
    if (pct !== null && pct.greaterThan(0) && pct.lessThanOrEqualTo(100)) {
      intendedRisk = basisValue.times(pct).div(100);
    }
  } else if (hasFixed) {
    const fixed = toDec(input.fixedCashRisk);
    if (fixed !== null && fixed.greaterThan(0)) intendedRisk = fixed;
  }

  // ── Targets (§9): one position, multiple partial exits ─────────────────────
  const targetInputs = (input.targets ?? []).filter(
    (t) => t.price != null && String(t.price).trim() !== "",
  );
  const targets: PlannerTargetCalc[] = [];
  for (const t of targetInputs) {
    const tpPrice = toDec(t.price);
    if (tpPrice === null || !tpPrice.greaterThan(0)) {
      targets.push({
        level: t.level,
        valid: false,
        error: "Take-profit must be a positive number.",
        price: null,
        distancePrice: null,
        distancePips: null,
        rrRatio: null,
        rewardAccount: null,
        partialPercent: partialOf(t),
      });
      continue;
    }
    if (!entryValid) {
      targets.push({
        level: t.level,
        valid: false,
        error: "Entry price must be a positive number.",
        price: tpPrice,
        distancePrice: null,
        distancePips: null,
        rrRatio: null,
        rewardAccount: null,
        partialPercent: partialOf(t),
      });
      continue;
    }
    const slTp = evaluateSlTp({
      direction: forexDirection,
      entryPrice: entry as Decimal,
      stopLoss: slValid ? sl : null,
      takeProfit: tpPrice,
      spec,
      volumeLots: plannedVolumeUsed ?? 1,
      accountCurrency: input.accountCurrency,
      rateProvider: input.rateProvider,
      rateOptions: input.rateOptions,
    });
    if (!slTp.ok) {
      targets.push({
        level: t.level,
        valid: false,
        error: slTp.errors[0]?.message ?? "Invalid take-profit.",
        price: tpPrice,
        distancePrice: null,
        distancePips: null,
        rrRatio: null,
        rewardAccount: null,
        partialPercent: partialOf(t),
      });
      continue;
    }
    const rr = slTp.riskRewardRatio;
    const rewardAccount = slTp.rewardAtTargetAccount?.amount ?? null;
    if (rr !== null && rr.lessThanOrEqualTo(0)) {
      warnings.push({
        code: "NEGATIVE_RR",
        message: `TP${t.level} sits on the wrong side of the risk — reward pips are negative.`,
      });
    }
    targets.push({
      level: t.level,
      valid: true,
      error: null,
      price: tpPrice,
      distancePrice: slTp.takeProfitDistance?.price ?? null,
      distancePips: slTp.takeProfitDistance?.pips ?? null,
      rrRatio: rr,
      rewardAccount,
      partialPercent: partialOf(t),
    });
    assumptions.push(
      `TP${t.level} reward is THEORETICAL — a take-profit is an exit intention, not a guarantee.`,
    );
  }

  // ── Blended R:R (partial shares; equal split when unplanned) ────────────────
  let blendedRR: Decimal | null = null;
  let blendedRewardAccount: Decimal | null = null;
  let blendBasis: PlannerCalcResult["blendBasis"] = null;
  const validTargets = targets.filter(
    (t): t is PlannerTargetCalc & { rrRatio: Decimal } => t.valid && t.rrRatio !== null,
  );
  if (validTargets.length === 1) {
    blendedRR = validTargets[0].rrRatio;
    blendedRewardAccount = validTargets[0].rewardAccount;
    blendBasis = "SINGLE_TARGET";
  } else if (validTargets.length > 1) {
    const plannedShares = validTargets.filter((t) => t.partialPercent != null);
    let shares: Decimal[];
    if (plannedShares.length === validTargets.length) {
      shares = plannedShares.map((t) => new Decimal(t.partialPercent as number).div(100));
      blendBasis = "PLANNED_SHARES";
    } else {
      const equal = new Decimal(1).div(validTargets.length);
      shares = validTargets.map(() => equal);
      blendBasis = "EQUAL_SPLIT";
      assumptions.push(
        `No partial-exit shares on all targets — the blended R:R assumes an EQUAL split across ${validTargets.length} targets.`,
      );
    }
    let rrAcc = new Decimal(0);
    let rewardAcc = new Decimal(0);
    let weighted = new Decimal(0);
    validTargets.forEach((t, i) => {
      rrAcc = rrAcc.plus(t.rrRatio.times(shares[i]));
      if (t.rewardAccount !== null) rewardAcc = rewardAcc.plus(t.rewardAccount.times(shares[i]));
      weighted = weighted.plus(shares[i]);
    });
    blendedRR = rrAcc.div(weighted);
    blendedRewardAccount = rewardAcc.div(weighted);
    if (weighted.lessThan(1)) {
      assumptions.push(
        `Planned partial exits sum to ${weighted.times(100).toFixed(1)}% — the remaining share has no target and is excluded from the blended R:R.`,
      );
    }
  }

  // ── Margin + notional (approximation, always disclosed) ────────────────────
  let marginEstimate: Decimal | null = null;
  let marginEstimateQuote: Decimal | null = null;
  let notionalExposureQuote: Decimal | null = null;
  let notionalExposureAccount: Decimal | null = null;
  let marginApproximate: boolean | null = null;
  if (plannedVolumeUsed !== null && entryValid) {
    const margin = estimateMargin({
      symbol: spec.symbol,
      direction: forexDirection,
      volume: plannedVolumeUsed,
      price: entry,
      spec,
      leverage: input.leverage ?? null,
      accountCurrency: input.accountCurrency,
      rateProvider: input.rateProvider,
      rateOptions: input.rateOptions,
    });
    if (margin.ok) {
      marginEstimateQuote = margin.marginQuote;
      notionalExposureQuote = margin.notionalQuote;
      marginApproximate = margin.isApproximate;
      marginEstimate = margin.accountMargin?.amount ?? null;
      assumptions.push(...margin.assumptions);
      if (margin.accountMargin === null) {
        assumptions.push(
          `Margin cannot be converted to ${input.accountCurrency.toUpperCase()}: ${margin.accountMarginUnavailable?.message ?? "conversion unavailable"}.`,
        );
      }
      const notional = convertCurrency(
        margin.notionalQuote,
        spec.quote,
        input.accountCurrency,
        input.rateProvider,
        input.rateOptions ?? {},
      );
      if (notional.available) notionalExposureAccount = notional.amount;
    } else {
      marginApproximate = null;
      assumptions.push(
        `Margin unavailable: ${margin.errors[0]?.message ?? "no leverage or margin rate"}.`,
      );
    }
  }

  const ok = errors.length === 0;
  return {
    ok,
    errors,
    warnings,
    assumptions,
    forexDirection,
    entryPrice: entryValid ? entry : null,
    stopLossPrice: slValid ? sl : null,
    stopLossDistancePrice,
    stopLossDistancePips,
    pipValuePerLotQuote,
    pipValuePerLot,
    conversionPath,
    conversionEstimated,
    conversionStale,
    riskMode,
    intendedRisk,
    theoreticalLots,
    normalizedLots,
    plannedVolumeUsed,
    estimatedActualRisk,
    estimatedActualRiskPercent,
    remainingRiskBudget,
    targets,
    blendedRR,
    blendedRewardAccount,
    blendBasis,
    marginEstimate,
    marginEstimateQuote,
    notionalExposureQuote,
    notionalExposureAccount,
    marginApproximate,
    basisValue: basisValid ? basisValue : null,
    riskBasis: input.riskBasis,
  };
}

// ─── helpers ─────────────────────────────────────────────────────────────────

function costsPerLotOf(input: PlannerCalcInput): Decimal {
  if (input.estimatedCostsPerLot != null) {
    const c = toDec(input.estimatedCostsPerLot);
    if (c !== null && c.greaterThanOrEqualTo(0)) return c;
  }
  if (input.spec.commissionPerLot != null) return new Decimal(input.spec.commissionPerLot).times(2);
  return new Decimal(0);
}

function partialOf(t: PlannerTargetInput): number | null {
  if (t.partialPercent == null) return null;
  const p = toDec(t.partialPercent);
  if (p === null || p.lessThan(0) || p.greaterThan(100)) return null;
  return p.toNumber();
}

function toDec(v: PriceLike | null | undefined): Decimal | null {
  if (v == null) return null;
  try {
    const d = new Decimal(v);
    return d.isFinite() ? d : null;
  } catch {
    return null;
  }
}

/** Risk distance sanity for the workspace (re-uses pipDistance, no new math). */
export function riskDistancePips(
  entry: PriceLike,
  stopLoss: PriceLike,
  spec: ForexInstrumentSpec,
): Decimal | null {
  const e = toDec(entry);
  const s = toDec(stopLoss);
  if (e === null || s === null || !e.greaterThan(0) || !s.greaterThan(0)) return null;
  return pipDistance(e, s, spec);
}
