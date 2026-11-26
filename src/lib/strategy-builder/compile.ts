/**
 * Phase 13 — Compiler (spec §14: integrate with the Phase 11 Backtesting Lab —
 * NO competing engine). A StrategyDefinitionDoc compiles into the Phase 11
 * `StrategyDefinition` interface and is REGISTERED into the existing strategy
 * registry, so the verified simulator (spread/slippage/commission/session/news/
 * risk gates — risk BLOCKs always override, §21) executes custom strategies.
 *
 * Determinism: decide() sees ONLY ctx.candles[0..ctx.index] (engine contract)
 * and HTF candles are clipped to `time ≤ current candle time` — future data
 * cannot leak into lower-timeframe evaluation (§5I, tested).
 */
import { z } from "zod";
import { STRATEGY_REGISTRY } from "@/lib/backtesting/strategies";
import { atr as atrCalc, donchianHigh, donchianLow, ema, rsi } from "@/lib/backtesting/indicators";
import type {
  Candle,
  IndicatorSet,
  StrategyContext,
  StrategyDecision,
  StrategyDefinition,
} from "@/lib/backtesting/types";
import { evaluateGroup, EVAL_WINDOW } from "./evaluate";
import { buildAnalysisBundle, type AnalysisBundle } from "./catalog";
import { sessionWindows, DEFAULT_SESSIONS } from "@/lib/research";
import type { StrategyDefinitionDoc, RuleGroup as RuleGroupLike } from "./types";

export interface CompileOptions {
  /** Higher-timeframe candles for HTF-scope conditions (clipped per bar). */
  htfCandles?: Candle[];
  /**
   * Phase 14 — deterministic parameter overrides WITHOUT mutating the stored
   * definition (walk-forward/sensitivity training). Paths:
   *   "cond:<conditionId>:<paramName>"  → patch a rule-condition parameter
   *   "entry:stopLoss.params.mult"      → patch entryAction fields
   */
  paramOverrides?: Record<string, number>;
}

const FALLBACK_ATR_MULT = 1.5;

interface HtfScope {
  candles: Candle[];
  indicators: IndicatorSet;
  bundle: AnalysisBundle;
  indexOffset: number;
}

function lastAtr(ctx: StrategyContext): number | null {
  const a = ctx.indicators.atr?.[ctx.index];
  return a != null && Number.isFinite(a) ? a : null;
}

function htfNames(doc: StrategyDefinitionDoc): string[] {
  const names = new Set<string>();
  const scan = (g: {
    conditions: { timeframe: string; type: string }[];
    groups: unknown[];
  }): void => {
    for (const c of g.conditions) {
      if (c.timeframe !== "HTF") continue;
      if (c.type.startsWith("ema") || c.type.startsWith("price") || c.type.startsWith("htfEma"))
        (names.add("emaFast"), names.add("emaSlow"));
      if (c.type.includes("Atr") || c.type.includes("atr")) names.add("atr");
      if (c.type.toLowerCase().includes("rsi")) names.add("rsi");
      if (c.type.includes("donchian") || c.type.includes("Donchian"))
        (names.add("donchianHigh"), names.add("donchianLow"));
      if (c.type.includes("macd") || c.type.includes("Macd"))
        (names.add("macdLine"), names.add("macdSignal"));
    }
    for (const sub of g.groups as {
      conditions: { timeframe: string; type: string }[];
      groups: unknown[];
    }[])
      scan(sub);
  };
  scan(doc.longEntry as never);
  scan(doc.shortEntry as never);
  return [...names];
}

/**
 * Compile a validated strategy definition into a Phase 11 strategy.
 * `key` must be unique per run (e.g. `custom:<strategyId>:v<n>`).
 */
export function compileStrategy(
  doc: StrategyDefinitionDoc,
  key: string,
  opts: CompileOptions = {},
): StrategyDefinition {
  const dir = doc.entryAction.direction;
  const entryRoot = dir === "LONG" ? doc.longEntry : doc.shortEntry;
  const oppositeRoot = dir === "LONG" ? doc.shortEntry : doc.longEntry;
  const htfCandles = opts.htfCandles ?? null;
  const neededHtf = htfNames(doc);
  let htfCache: { k: number; scope: HtfScope | null } | null = null;

  const htfIndexBefore = (nowMs: number): number => {
    if (!htfCandles || htfCandles.length < 2) return -1;
    // Binary search: last HTF candle with time ≤ nowMs (NO future leak, §5I).
    let lo = 0;
    let hi = htfCandles.length - 1;
    if (htfCandles[0].time > nowMs) return -1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (htfCandles[mid].time <= nowMs) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  const htfScopeAt = (k: number): HtfScope | null => {
    if (k < 1 || !htfCandles) return null;
    if (htfCache && htfCache.k === k) return htfCache.scope;
    const start = Math.max(0, k - EVAL_WINDOW + 1);
    const slice = htfCandles.slice(start, k + 1);
    const indicators: IndicatorSet = {};
    for (const name of neededHtf) {
      const full = htfIndicatorFull(name, htfCandles);
      if (full) indicators[name] = full.slice(start, k + 1);
    }
    const scope: HtfScope = {
      candles: slice,
      indicators,
      bundle: buildAnalysisBundle(slice, slice.length - 1, 0.0001),
      indexOffset: 0, // indicator slices are window-aligned by construction
    };
    htfCache = { k, scope };
    return scope;
  };

  function htfIndicatorFull(name: string, candles: Candle[]): (number | null)[] | null {
    // Minimal deterministic indicator computation for HTF scope, using the
    // same primitives as the verified engine (static imports — no cycles).
    const closes = candles.map((c) => c.close);
    switch (name) {
      case "emaFast":
        return ema(closes, 12);
      case "emaSlow":
        return ema(closes, 30);
      case "rsi":
        return rsi(closes, 14);
      case "atr":
        return atrCalc(candles, 14);
      case "donchianHigh":
        return donchianHigh(candles, 40);
      case "donchianLow":
        return donchianLow(candles, 40);
      default:
        return null;
    }
  }

  const ticketState = new Map<string, { closedPct: number; done: Set<number> }>();

  function barsSinceOpen(ctx: StrategyContext, openTime: number): number {
    let lo = 0;
    let hi = ctx.index;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ctx.candles[mid].time < openTime) lo = mid + 1;
      else hi = mid;
    }
    return ctx.index - lo;
  }

  function resolveStopLoss(
    entryRef: number,
    bundle: AnalysisBundle,
    atrValue: number | null,
    side: "LONG" | "SHORT",
  ): { price: number; method: string } {
    const sl = doc.entryAction.stopLoss;
    const down = side === "LONG";
    const sign = down ? -1 : 1;
    if (sl) {
      if (sl.source === "FIXED_PIPS") {
        const pips = Number(sl.params.pips ?? 20);
        return { price: entryRef + sign * pips * 0.0001 * 1, method: `fixed ${pips} pips` };
      }
      if (sl.source === "ATR_MULT" && atrValue) {
        const mult = Number(sl.params.mult ?? FALLBACK_ATR_MULT);
        return { price: entryRef + sign * mult * atrValue, method: `${mult}× ATR` };
      }
      if (sl.source === "SWING_LEVEL") {
        const swings = bundle.structure.swings.filter((s) =>
          down ? s.kind === "LOW" && s.price < entryRef : s.kind === "HIGH" && s.price > entryRef,
        );
        const nearest = swings[swings.length - 1];
        if (nearest) return { price: nearest.price, method: "confirmed swing level" };
      }
      if (sl.source === "FVG_BOUNDARY") {
        const gaps = bundle.fvgs.filter((g) =>
          down
            ? g.direction === "LONG" && g.bottom < entryRef
            : g.direction === "SHORT" && g.top > entryRef,
        );
        const nearest = gaps[gaps.length - 1];
        if (nearest) return { price: down ? nearest.bottom : nearest.top, method: "FVG boundary" };
      }
      if (sl.source === "STRUCTURE_LEVEL") {
        const evs = bundle.structure.events.filter((e) =>
          down ? e.level < entryRef : e.level > entryRef,
        );
        const nearest = evs[evs.length - 1];
        if (nearest) return { price: nearest.level, method: "structure level" };
      }
    }
    const mult =
      sl?.source === "ATR_MULT" ? Number(sl.params.mult ?? FALLBACK_ATR_MULT) : FALLBACK_ATR_MULT;
    if (atrValue)
      return { price: entryRef + sign * mult * atrValue, method: `${mult}× ATR (fallback)` };
    return { price: entryRef + sign * 20 * 0.0001, method: "20 pips (fallback — ATR unavailable)" };
  }

  function resolveTarget(
    entryRef: number,
    riskDist: number,
    bundle: AnalysisBundle,
    atrValue: number | null,
    side: "LONG" | "SHORT",
  ): { price: number | null; method: string } {
    const t = doc.entryAction.target;
    if (!t) return { price: null, method: "no target" };
    const up = side === "LONG";
    const sign = up ? 1 : -1;
    if (t.source === "RR_MULTIPLE") {
      const rr = Number(t.params.rr ?? 2);
      return { price: entryRef + sign * rr * riskDist, method: `${rr}R` };
    }
    if (t.source === "FIXED_PIPS") {
      const pips = Number(t.params.pips ?? 30);
      return { price: entryRef + sign * pips * 0.0001, method: `${pips} pips` };
    }
    if (t.source === "ATR_MULT" && atrValue) {
      const mult = Number(t.params.mult ?? 2);
      return { price: entryRef + sign * mult * atrValue, method: `${mult}× ATR` };
    }
    if (t.source === "STRUCTURE_LEVEL") {
      const swings = bundle.structure.swings.filter((s) =>
        up ? s.kind === "HIGH" && s.price > entryRef : s.kind === "LOW" && s.price < entryRef,
      );
      const nearest = swings[swings.length - 1];
      if (nearest) return { price: nearest.price, method: "structure level" };
    }
    return { price: entryRef + sign * 2 * riskDist, method: "2R (fallback)" };
  }

  const pipSizeOf = (ctx: StrategyContext): number => ctx.instrument.pipSize || 0.0001;

  return {
    key,
    name: doc.meta.name,
    description: doc.meta.description || `Custom strategy ${doc.meta.name} (builder)`,
    version: `builder-1`,
    paramsSchema: z.record(z.string(), z.unknown()),
    indicators: [
      "emaFast",
      "emaSlow",
      "rsi",
      "atr",
      "donchianHigh",
      "donchianLow",
      "macdLine",
      "macdSignal",
    ],
    defaultParams: {},
    decide(ctx: StrategyContext): StrategyDecision {
      const side = dir;
      const nowCandle = ctx.candles[ctx.index];
      if (!nowCandle) return { action: "NO_ACTION", reason: "no candle" };
      const pipSize = pipSizeOf(ctx);
      const atrValue = lastAtr(ctx);
      const k = htfCandles ? htfIndexBefore(nowCandle.time) : -1;
      const htfScope = htfScopeAt(k);
      const evalInput = {
        candles: ctx.candles,
        index: ctx.index,
        indicators: ctx.indicators,
        pipSize,
        htf: htfScope ? { candles: htfScope.candles, indicators: htfScope.indicators } : null,
      };

      // ── Position management (§7 — only simulator-modelable actions) ────────
      const pos = ctx.openPositions[0];
      if (pos) {
        const state = ticketState.get(pos.ticket) ?? { closedPct: 0, done: new Set<number>() };
        ticketState.set(pos.ticket, state);
        const posSide = pos.direction;
        // Partial targets (REDUCE_POSITION — simulator-supported).
        if (pos.stopLoss != null && doc.exit.partialTargets.length > 0) {
          const riskDist = Math.abs(pos.entryPrice - pos.stopLoss);
          if (riskDist > 0) {
            const rNow =
              (posSide === "LONG"
                ? nowCandle.close - pos.entryPrice
                : pos.entryPrice - nowCandle.close) / riskDist;
            for (let i = 0; i < doc.exit.partialTargets.length; i++) {
              const t = doc.exit.partialTargets[i];
              if (state.done.has(i) || rNow < t.rMultiple) continue;
              state.done.add(i);
              const remaining = Math.max(1, 100 - state.closedPct);
              const frac = Math.min(1, t.percent / remaining);
              state.closedPct = Math.min(100, state.closedPct + t.percent);
              return {
                action: "REDUCE_POSITION",
                reduceFraction: frac,
                reason: `PARTIAL_TP_${t.rMultiple}R`,
                setupTag: "custom-partial",
              };
            }
          }
        }
        // Time-based exit.
        if (
          doc.exit.maxBarsInTrade != null &&
          barsSinceOpen(ctx, pos.openTime) >= doc.exit.maxBarsInTrade
        ) {
          return { action: "EXIT", reason: "TIME_EXIT", setupTag: "custom-time-exit" };
        }
        // Session-close exit (modeled: exit on the bar right AFTER session end).
        if (doc.exit.sessionCloseExit) {
          const periodMs = Math.max(
            1,
            nowCandle.time - (ctx.candles[ctx.index - 1]?.time ?? nowCandle.time - 900_000),
          );
          const windows = sessionWindows(
            ctx.candles.slice(Math.max(0, ctx.index - 400), ctx.index + 1),
            DEFAULT_SESSIONS.filter((s) => s.name === doc.exit.sessionCloseExit),
          );
          const justClosed = windows.find(
            (w) => w.endMs <= nowCandle.time && nowCandle.time - w.endMs < periodMs * 2,
          );
          if (justClosed)
            return { action: "EXIT", reason: "SESSION_CLOSE", setupTag: "custom-session-exit" };
        }
        // Opposite-signal exit.
        if (doc.exit.oppositeSignalExit) {
          const opp = evaluateGroup(oppositeRoot, evalInput);
          if (opp.satisfied)
            return { action: "EXIT", reason: "OPPOSITE_SIGNAL", setupTag: "custom-opposite-exit" };
        }
        return { action: "NO_ACTION", reason: "managing position" };
      }

      // ── Entry evaluation (§4/§16) ─────────────────────────────────────────
      const entryEval = evaluateGroup(entryRoot, evalInput);
      if (!entryEval.satisfied) {
        const failed = entryEval.conditions
          .filter((c) => c.status === "FAIL")
          .slice(0, 3)
          .map((c) => `${c.label}: ${c.detail}`);
        const waiting = entryEval.conditions
          .filter((c) => c.status === "WAITING")
          .slice(0, 2)
          .map((c) => c.label);
        const reason =
          failed.length > 0
            ? `rules not met (${failed.join("; ")})`
            : waiting.length > 0
              ? `waiting for confirmation: ${waiting.join(", ")}`
              : "insufficient data";
        return { action: "NO_ACTION", reason };
      }

      // Resolve entry/SL/TP and enforce minRR (§6).
      const entryRef = nowCandle.close;
      const slRes = resolveStopLoss(entryRef, entryEval.bundle, atrValue, side);
      const riskDist = Math.abs(entryRef - slRes.price);
      if (riskDist <= 0) return { action: "NO_ACTION", reason: "invalid stop-loss distance" };
      const tpRes = resolveTarget(entryRef, riskDist, entryEval.bundle, atrValue, side);
      if (tpRes.price != null) {
        const rr = Math.abs(tpRes.price - entryRef) / riskDist;
        if (rr < doc.entryAction.minRR) {
          return {
            action: "NO_ACTION",
            reason: `RR ${rr.toFixed(2)} below minimum ${doc.entryAction.minRR}`,
          };
        }
      }
      const valid =
        side === "LONG"
          ? slRes.price < entryRef && (tpRes.price == null || tpRes.price > entryRef)
          : slRes.price > entryRef && (tpRes.price == null || tpRes.price < entryRef);
      if (!valid)
        return {
          action: "NO_ACTION",
          reason: `protective levels invalid (SL ${slRes.price.toFixed(5)}, entry ${entryRef.toFixed(5)})`,
        };
      return {
        action: side === "LONG" ? "ENTER_LONG" : "ENTER_SHORT",
        reason: `builder rules satisfied (${entryEval.conditions.filter((c) => c.status === "PASS").length}/${entryEval.conditions.length}) · SL ${slRes.method}`,
        stopLoss: slRes.price,
        takeProfit: tpRes.price ?? undefined,
        setupTag: "custom-strategy",
      };
    },
  };
}

/** Register into the Phase 11 registry (in-process, before a backtest run). */
export function registerCompiledStrategy(key: string, def: StrategyDefinition): void {
  STRATEGY_REGISTRY[key] = def;
}

export function unregisterCompiledStrategy(key: string): void {
  delete STRATEGY_REGISTRY[key];
}
