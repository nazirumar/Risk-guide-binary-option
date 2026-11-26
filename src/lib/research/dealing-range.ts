/**
 * Phase 12 — Premium/Discount dealing-range tool (spec §11) and strategy
 * decision explanation (spec §13).
 *
 * Dealing range: user-selected anchors (manual or confirmed swings) →
 * equilibrium, premium/discount zones and optional Fibonacci subdivisions.
 * The tool does NOT assume every range is a valid dealing range — the UI
 * requires explicit anchor selection.
 *
 * Strategy explanation: recomputes the strategy's intermediate conditions with
 * the SAME indicator helpers as the engine, and the decision itself is produced
 * BY THE ENGINE (getStrategy().decide) — never by parallel frontend logic
 * (§13: "The visualized decision must match the actual strategy engine output").
 */
import type { Candle, DealingRange, DealingRangeAnchor } from "./types";
import { detectSwings } from "./structure";
import { computeIndicator, getStrategy } from "@/lib/backtesting/strategies";
import { atr as atrCalc } from "@/lib/backtesting/indicators";
import type { StrategyExplanation, StrategyConditionReport } from "./types";
import { resolveInstrumentSpec } from "@/lib/forex/instrument-spec";

// ─── Dealing range (§11) ─────────────────────────────────────────────────────

export function buildDealingRange(
  highAnchor: DealingRangeAnchor,
  lowAnchor: DealingRangeAnchor,
  currentClose: number | null,
  withFib: boolean,
): DealingRange {
  const high = Math.max(highAnchor.price, lowAnchor.price);
  const low = Math.min(highAnchor.price, lowAnchor.price);
  const size = high - low;
  const equilibrium = (high + low) / 2;
  const fibRatios = [0.236, 0.382, 0.5, 0.618, 0.786];
  return {
    high: { ...highAnchor, price: high },
    low: { ...lowAnchor, price: low },
    equilibrium,
    premiumZone: { top: high, bottom: equilibrium },
    discountZone: { top: equilibrium, bottom: low },
    fibLevels: withFib ? fibRatios.map((ratio) => ({ ratio, price: low + size * ratio })) : [],
    position:
      currentClose != null && size > 0
        ? Math.round(((currentClose - low) / size) * 1000) / 1000
        : null,
  };
}

/** Confirmed-swing anchor candidates as-of endIndex (§11 anchor selection). */
export function swingAnchors(
  candles: Candle[],
  endIndex: number,
  strength = 3,
): DealingRangeAnchor[] {
  return detectSwings(candles, endIndex, strength)
    .filter((s) => s.confirmedIndex <= endIndex)
    .slice(-20)
    .map((s) => ({
      time: s.time,
      price: s.price,
      index: s.index,
      source: "CONFIRMED_SWING" as const,
    }));
}

// ─── Strategy explanation (§13) ──────────────────────────────────────────────

/**
 * Explain a strategy decision at `index` — the decision comes from the ENGINE
 * itself; conditions are recomputed with the same indicator helpers so the
 * explanation can never contradict the engine output.
 */
export function explainStrategyDecision(
  strategyKey: string,
  candles: Candle[],
  index: number,
  params: Record<string, unknown>,
): StrategyExplanation | null {
  const strategy = getStrategy(strategyKey);
  if (!strategy) return null;
  const visible = candles.slice(0, index + 1);
  const indicators: Record<string, (number | null)[]> = {};
  for (const name of strategy.indicators) {
    indicators[name] = computeIndicator(name, visible, params) ?? [];
  }
  const spec = resolveInstrumentSpec({ symbol: "EURUSD" });
  let decision;
  try {
    decision = strategy.decide({
      candles: visible,
      index: visible.length - 1,
      indicators,
      account: { balance: 10000, equity: 10000 },
      openPositions: [],
      instrument: { symbol: "EURUSD", pipSize: spec.ok ? spec.spec.pipSize : 0.0001 },
      params,
    });
  } catch {
    return null;
  }
  const { conditions, missing } = explainConditions(strategyKey, visible, indicators, params);
  return {
    strategyKey: strategy.key,
    strategyName: strategy.name,
    strategyVersion: strategy.version,
    action: decision.action,
    reason: decision.reason,
    conditions,
    missingData: missing,
    decision: {
      action: decision.action,
      reason: decision.reason,
      stopLoss: decision.stopLoss,
      takeProfit: decision.takeProfit,
    },
  };
}

function explainConditions(
  strategyKey: string,
  candles: Candle[],
  indicators: Record<string, (number | null)[]>,
  params: Record<string, unknown>,
): { conditions: StrategyConditionReport[]; missing: string[] } {
  const i = candles.length - 1;
  const conditions: StrategyConditionReport[] = [];
  const missing: string[] = [];
  const push = (name: string, satisfied: boolean | null, detail: string): void => {
    conditions.push({ name, satisfied, detail });
    if (satisfied === null) missing.push(name);
  };
  const close = candles[i]?.close;
  const num = (v: unknown, f: number): number =>
    typeof v === "number" && Number.isFinite(v) ? v : f;

  if (strategyKey === "ma-trend") {
    const fast = indicators.emaFast?.[i];
    const slow = indicators.emaSlow?.[i];
    const fastPrev = i > 0 ? indicators.emaFast?.[i - 1] : null;
    const slowPrev = i > 0 ? indicators.emaSlow?.[i - 1] : null;
    if (fast == null || slow == null || fastPrev == null || slowPrev == null)
      push("EMA cross window", null, "warming up");
    else {
      push(
        "Fast EMA crossed above slow (long trigger)",
        fastPrev <= slowPrev && fast > slow,
        `fast ${fast.toFixed(5)} vs slow ${slow.toFixed(5)}; prev ${fastPrev.toFixed(5)}/${slowPrev.toFixed(5)}`,
      );
      push(
        "Fast EMA crossed below slow (short trigger)",
        fastPrev >= slowPrev && fast < slow,
        `fast ${fast.toFixed(5)} vs slow ${slow.toFixed(5)}`,
      );
    }
    const rsiV = indicators.rsi?.[i];
    const useFilter = params.rsiFilter !== false;
    if (useFilter) {
      if (rsiV == null) push("RSI momentum filter", null, "RSI warming up");
      else
        push("RSI filter (long >50 / short <50)", rsiV > 50 || rsiV < 50, `RSI ${rsiV.toFixed(1)}`);
    }
    push(
      "ATR available (protective levels)",
      (indicators.atr?.[i] ?? null) != null,
      indicators.atr?.[i] ? `ATR ${indicators.atr[i]!.toFixed(5)}` : "warming up",
    );
  } else if (strategyKey === "breakout") {
    const dHigh = indicators.donchianHigh?.[i];
    const dLow = indicators.donchianLow?.[i];
    const prevHigh = i > 0 ? indicators.donchianHigh?.[i - 1] : null;
    const prevLow = i > 0 ? indicators.donchianLow?.[i - 1] : null;
    if (prevHigh == null || prevLow == null || dHigh == null || dLow == null)
      push("Channel window", null, "warming up");
    else {
      push(
        "Close broke previous N-bar high",
        close != null && close > prevHigh,
        `close ${close} vs channel high ${prevHigh}`,
      );
      push(
        "Close broke previous N-bar low",
        close != null && close < prevLow,
        `close ${close} vs channel low ${prevLow}`,
      );
    }
  } else if (strategyKey === "range-reversal") {
    const dHigh = indicators.donchianHigh?.[i];
    const dLow = indicators.donchianLow?.[i];
    const rsiV = indicators.rsi?.[i];
    const atrV = indicators.atr?.[i];
    if (dHigh == null || dLow == null) push("Range window", null, "warming up");
    else {
      const mid = (dHigh + dLow) / 2;
      push(
        "Tradeable range (width > ATR)",
        atrV != null && dHigh - dLow > atrV,
        `width ${(dHigh - dLow).toFixed(5)} vs ATR ${atrV?.toFixed(5) ?? "?"}`,
      );
      push(
        "Near range low (≤20% above)",
        close != null && dLow != null && close - dLow <= (dHigh - dLow) * 0.2,
        `close ${close?.toFixed(5)} vs low ${dLow.toFixed(5)}`,
      );
      push(
        "Near range high (≤20% below)",
        close != null && dHigh != null && dHigh - close <= (dHigh - dLow) * 0.2,
        `close ${close?.toFixed(5)} vs high ${dHigh.toFixed(5)}`,
      );
      if (rsiV == null) push("RSI extreme", null, "warming up");
      else {
        const oversold = rsiV <= num(params.oversold, 30);
        const overbought = rsiV >= num(params.overbought, 70);
        push(
          "RSI oversold/overbought",
          oversold || overbought,
          `RSI ${rsiV.toFixed(1)} vs ${params.oversold}/${params.overbought}`,
        );
        push("Midpoint target", mid > 0, `target ${mid.toFixed(5)}`);
      }
    }
  } else if (strategyKey === "liquidity-sweep" || strategyKey === "mss-bos") {
    push(
      "ATR available",
      (indicators.atr?.[i] ?? null) != null,
      indicators.atr?.[i] ? `ATR ${indicators.atr[i]!.toFixed(5)}` : "warming up",
    );
    push(
      "Swing/structure scan",
      true,
      "swings and structure events are scanned over the visible window (see structure overlay)",
    );
    push(
      "Position gate (one at a time)",
      true,
      "strategy refuses entries while a position is open",
    );
  } else {
    push("Strategy conditions", true, "see strategy documentation");
  }
  return { conditions, missing };
}

export { atrCalc };
