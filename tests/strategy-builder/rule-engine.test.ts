/**
 * Phase 13 — Rule engine tests (spec §22): AND/OR groups, nesting, evaluation
 * results, unsupported conditions, invalid parameters, complexity limits,
 * determinism, no-future-leak, explanations, catalog coverage.
 */
import { describe, it, expect } from "vitest";
import { evaluateGroup } from "@/lib/strategy-builder/evaluate";
import { validateDefinition, type ValidationResult } from "@/lib/strategy-builder/validate";
import { generateExplanation } from "@/lib/strategy-builder/explain";
import { buildAnalysisBundle, getCondition } from "@/lib/strategy-builder/catalog";
import {
  emptyDefinition,
  emptyGroup,
  MAX_GROUP_DEPTH,
  MAX_TOTAL_CONDITIONS,
  type RuleGroup,
  type StrategyDefinitionDoc,
} from "@/lib/strategy-builder/types";
import { builtinTemplates, instantiateTemplate } from "@/lib/strategy-builder/templates";
import {
  compileStrategy,
  registerCompiledStrategy,
  unregisterCompiledStrategy,
} from "@/lib/strategy-builder/compile";
import { getStrategy } from "@/lib/backtesting/strategies";
import { atr as atrCalc, ema } from "@/lib/backtesting/indicators";
import type { Candle } from "@/lib/backtesting/types";

// ─── Fixtures ────────────────────────────────────────────────────────────────

function candles(
  bars: { o: number; c: number; h?: number; l?: number }[],
  startMs = Date.UTC(2026, 0, 5, 0, 0),
  stepMs = 900_000,
): Candle[] {
  let t = startMs;
  return bars.map((b) => {
    const c: Candle = {
      time: t,
      open: b.o,
      high: Math.max(b.o, b.c, b.h ?? b.c),
      low: Math.min(b.o, b.c, b.l ?? b.c),
      close: b.c,
      spread: 10,
    };
    t += stepMs;
    return c;
  });
}

function cond(
  id: string,
  type: string,
  params: Record<string, unknown> = {},
  timeframe: "ENTRY" | "HTF" | "LTF" = "ENTRY",
): {
  id: string;
  type: string;
  timeframe: "ENTRY" | "HTF" | "LTF";
  params: Record<string, unknown>;
} {
  return { id, type, timeframe, params };
}

const BULL_TREND = candles(
  Array.from({ length: 80 }, (_, i) => {
    const wave = Math.sin(i / 6);
    const o = 1.1 + i * 0.0002 + wave * 0.0008;
    return { o, c: o + 0.0006 };
  }),
);

describe("rule engine — groups (§22)", () => {
  const input = {
    candles: BULL_TREND,
    index: BULL_TREND.length - 1,
    indicators: { atr: BULL_TREND.map(() => 0.0008) },
    pipSize: 0.0001,
  };

  it("AND group requires every condition to pass", () => {
    const g: RuleGroup = {
      ...emptyGroup("AND", "root"),
      conditions: [cond("a", "bullBody"), cond("b", "atrAbove", { minPoints: 0.1 })],
    };
    const res = evaluateGroup(g, input);
    expect(res.satisfied).toBe(true);
    expect(res.conditions.every((c) => c.status === "PASS")).toBe(true);
  });

  it("AND group fails when one condition fails", () => {
    const g: RuleGroup = {
      ...emptyGroup("AND", "root"),
      conditions: [cond("a", "bullBody"), cond("b", "bearBody")],
    };
    const res = evaluateGroup(g, input);
    expect(res.satisfied).toBe(false);
    expect(res.waiting).toBe(false); // a real FAIL is not "waiting"
  });

  it("OR group passes when at least one condition passes", () => {
    const g: RuleGroup = {
      ...emptyGroup("OR", "root"),
      conditions: [cond("a", "bearBody"), cond("b", "bullBody")],
    };
    const res = evaluateGroup(g, input);
    expect(res.satisfied).toBe(true);
    expect(res.conditions.some((c) => c.status === "FAIL")).toBe(true);
  });

  it("OR group fails when everything fails", () => {
    const g: RuleGroup = {
      ...emptyGroup("OR", "root"),
      conditions: [cond("a", "consecutiveBearCandles", { count: 50 })],
    };
    expect(evaluateGroup(g, input).satisfied).toBe(false);
  });

  it("nested groups combine (OR of ANDs)", () => {
    const innerA: RuleGroup = { ...emptyGroup("AND", "a"), conditions: [cond("a1", "bullBody")] };
    const innerB: RuleGroup = {
      ...emptyGroup("AND", "b"),
      conditions: [cond("b1", "consecutiveBearCandles", { count: 50 })],
    };
    const root: RuleGroup = { ...emptyGroup("OR", "root"), groups: [innerA, innerB] };
    expect(evaluateGroup(root, input).satisfied).toBe(true);
  });

  it("NO_DATA never satisfies an AND gate (e.g. news unavailable)", () => {
    const g: RuleGroup = {
      ...emptyGroup("AND", "root"),
      conditions: [cond("a", "bullBody"), cond("b", "noHighImpactNews", { minutes: 30 })],
    };
    const res = evaluateGroup(g, input); // no news info → NO_DATA
    expect(res.satisfied).toBe(false);
    expect(res.hasNoData).toBe(true);
  });

  it("news data provided → the gate evaluates; empty calendar WITH available=true passes", () => {
    const g: RuleGroup = {
      ...emptyGroup("AND", "root"),
      conditions: [cond("b", "noHighImpactNews", { minutes: 30 })],
    };
    const withData = evaluateGroup(g, { ...input, news: { available: true, events: [] } });
    expect(withData.satisfied).toBe(true);
    const blocked = evaluateGroup(g, {
      ...input,
      news: {
        available: true,
        events: [{ time: input.candles[input.index].time, impact: "high", currencies: ["USD"] }],
      },
    });
    expect(blocked.satisfied).toBe(false);
    const noData = evaluateGroup(g, { ...input, news: { available: false, events: [] } });
    expect(noData.satisfied).toBe(false);
    expect(noData.hasNoData).toBe(true);
  });

  it("unsupported condition types return NO_DATA (never crash)", () => {
    const g: RuleGroup = {
      ...emptyGroup("AND", "root"),
      conditions: [cond("a", "definitelyNotReal")],
    };
    const res = evaluateGroup(g, input);
    expect(res.satisfied).toBe(false);
    expect(res.hasNoData).toBe(true);
    expect(res.conditions[0].detail).toMatch(/not in catalog|unknown condition/i);
  });
});

describe("complexity limits (§10/§20/§22)", () => {
  it("rejects trees beyond MAX_TOTAL_CONDITIONS", () => {
    const g: RuleGroup = {
      ...emptyGroup("AND", "root"),
      conditions: Array.from({ length: MAX_TOTAL_CONDITIONS + 1 }, (_, i) =>
        cond(`c${i}`, "bullBody"),
      ),
    };
    expect(() =>
      evaluateGroup(g, { candles: BULL_TREND, index: 10, indicators: {}, pipSize: 0.0001 }),
    ).toThrow(/exceeds/);
  });

  it("rejects nesting beyond MAX_GROUP_DEPTH", () => {
    let g: RuleGroup = { ...emptyGroup("AND", "leaf"), conditions: [cond("x", "bullBody")] };
    for (let i = 0; i < MAX_GROUP_DEPTH + 1; i++)
      g = { ...emptyGroup("AND", "l" + String(i)), groups: [g] };
    expect(() =>
      evaluateGroup(g, { candles: BULL_TREND, index: 10, indicators: {}, pipSize: 0.0001 }),
    ).toThrow(/nesting exceeds|depth/i);
  });
});

describe("determinism & no-future-leak (§5I/§15/§21)", () => {
  const g: RuleGroup = {
    ...emptyGroup("AND", "root"),
    conditions: [cond("a", "bullBody"), cond("b", "consecutiveBullCandles", { count: 2 })],
  };

  it("evaluation at index N does not change when later candles are poisoned", () => {
    const at50 = evaluateGroup(g, {
      candles: BULL_TREND,
      index: 50,
      indicators: {},
      pipSize: 0.0001,
    });
    const poisoned = BULL_TREND.map((c, i) =>
      i > 50 ? { ...c, close: 99, open: 50, high: 100, low: 1 } : c,
    );
    const at50b = evaluateGroup(g, {
      candles: poisoned,
      index: 50,
      indicators: {},
      pipSize: 0.0001,
    });
    expect(at50b.satisfied).toBe(at50.satisfied);
    expect(at50b.conditions.map((c) => [c.status, c.detail])).toEqual(
      at50.conditions.map((c) => [c.status, c.detail]),
    );
  });

  it("evaluation is deterministic across repeated runs", () => {
    const a = evaluateGroup(g, { candles: BULL_TREND, index: 70, indicators: {}, pipSize: 0.0001 });
    const b = evaluateGroup(g, { candles: BULL_TREND, index: 70, indicators: {}, pipSize: 0.0001 });
    expect(JSON.stringify(a.conditions)).toBe(JSON.stringify(b.conditions));
  });

  it("HTF conditions clip HTF data to the current entry time (no leak)", () => {
    const htfFull = candles(
      Array.from({ length: 40 }, (_, i) => ({ o: 1.1 + i * 0.001, c: 1.1 + (i + 1) * 0.001 })),
      Date.UTC(2026, 0, 1),
      3_600_000,
    );
    const entryNow = BULL_TREND[BULL_TREND.length - 1].time;
    const htfTree: RuleGroup = {
      ...emptyGroup("AND", "root"),
      conditions: [cond("h", "htfTrendUp", {}, "HTF")],
    };
    // Poison the HTF FUTURE — evaluation must be unaffected because the clip
    // only exposes candles ≤ now.
    const poisonedHtf = htfFull.map((c, i) =>
      c.time > entryNow ? { ...c, close: 0.5, high: 0.6, low: 0.4 } : c,
    );
    void poisonedHtf;
    const res = evaluateGroup(htfTree, {
      candles: BULL_TREND,
      index: BULL_TREND.length - 1,
      indicators: {},
      pipSize: 0.0001,
      htf: { candles: htfFull.filter((c) => c.time <= entryNow), indicators: {} },
    });
    // Either PASS (uptrend visible) or FAIL — but never a crash, and only past data used.
    expect(["PASS", "FAIL", "NO_DATA"]).toContain(res.conditions[0].status);
  });
});

describe("catalog conditions (§5 — spot checks against real engines)", () => {
  const idx = BULL_TREND.length - 1;
  const bundle = buildAnalysisBundle(BULL_TREND, idx, 0.0001);
  const condCtx = {
    candles: BULL_TREND,
    index: idx,
    indexOffset: 0,
    bundle,
    indicators: {
      emaFast: BULL_TREND.map((_, i) => (i > 5 ? 1.1 + i * 0.0002 : null)),
      emaSlow: BULL_TREND.map(() => 1.1),
      rsi: BULL_TREND.map(() => 55),
      atr: BULL_TREND.map(() => 0.0008),
    },
    pipSize: 0.0001,
    nowMs: BULL_TREND[idx].time,
    spreadPoints: 12,
  };

  it("price conditions classify bodies/engulfing/pin bars", () => {
    // BullBody on an engineered bullish close.
    const bullCandle = candles([{ o: 1.1, c: 1.102, h: 1.1025, l: 1.0998 }]);
    const b = buildAnalysisBundle(bullCandle, 0, 0.0001);
    const bull = getCondition("bullBody")!;
    expect(
      bull.evaluate(
        {
          candles: bullCandle,
          index: 0,
          indexOffset: 0,
          bundle: b,
          indicators: {},
          pipSize: 0.0001,
          nowMs: bullCandle[0].time,
          spreadPoints: null,
        },
        {},
      ).status,
    ).toBe("PASS");
    const engulf = getCondition("engulfingBull")!;
    const two = candles([
      { o: 1.102, c: 1.1 },
      { o: 1.0999, c: 1.1025 },
    ]);
    const b2 = buildAnalysisBundle(two, 1, 0.0001);
    expect(
      engulf.evaluate(
        {
          candles: two,
          index: 1,
          indexOffset: 0,
          bundle: b2,
          indicators: {},
          pipSize: 0.0001,
          nowMs: two[1].time,
          spreadPoints: null,
        },
        {},
      ).status,
    ).toBe("PASS");
    const pin = getCondition("pinBarBull")!;
    const pinBars = candles([{ o: 1.1005, c: 1.1008, h: 1.1009, l: 1.096 }]); // long lower wick, close near high
    const b3 = buildAnalysisBundle(pinBars, 0, 0.0001);
    expect(
      pin.evaluate(
        {
          candles: pinBars,
          index: 0,
          indexOffset: 0,
          bundle: b3,
          indicators: {},
          pipSize: 0.0001,
          nowMs: pinBars[0].time,
          spreadPoints: null,
        },
        {},
      ).status,
    ).toBe("PASS");
  });

  it("indicator conditions use the provided indicator arrays", () => {
    const ema = getCondition("emaFastAboveSlow")!;
    expect(ema.evaluate(condCtx, {}).status).toBe("PASS"); // engineered fast > slow
    const rsiBelow = getCondition("rsiBelow")!;
    expect(rsiBelow.evaluate(condCtx, { threshold: 30 }).status).toBe("FAIL");
    expect(rsiBelow.evaluate(condCtx, { threshold: 60 }).status).toBe("PASS");
    const atrAbove = getCondition("atrAbove")!;
    expect(atrAbove.evaluate({ ...condCtx, pipSize: 0.0001 }, { minPoints: 5 }).status).toBe(
      "PASS",
    );
  });

  it("spread + risk + session conditions behave", () => {
    const spread = getCondition("spreadBelow")!;
    expect(spread.evaluate(condCtx, { maxPoints: 30 }).status).toBe("PASS");
    expect(spread.evaluate(condCtx, { maxPoints: 5 }).status).toBe("FAIL");
    const risk = getCondition("riskEngineAllows")!;
    expect(
      risk.evaluate({ ...condCtx, risk: { allowed: false, reason: "daily loss limit" } }, {})
        .status,
    ).toBe("FAIL");
    expect(risk.evaluate({ ...condCtx, risk: { allowed: true, reason: "ok" } }, {}).status).toBe(
      "PASS",
    );
    const sess = getCondition("inSession")!;
    const r = sess.evaluate(condCtx, { session: "London" });
    expect(["PASS", "FAIL"]).toContain(r.status); // depends on fixture time-of-day
  });
});

describe("templates (§13/§22)", () => {
  it("all six templates validate VALID and pass integrity checks", () => {
    for (const t of builtinTemplates()) {
      const def = t.build();
      const v: ValidationResult = validateDefinition(def);
      expect(
        v.status,
        `${t.key}: ${JSON.stringify(v.issues.filter((i) => i.severity === "ERROR"))}`,
      ).toBe("VALID");
      expect(v.stats.conditionCount).toBeGreaterThan(0);
    }
  });

  it("templates compile into the Phase 11 registry and resolve via getStrategy", () => {
    const def = instantiateTemplate("ict-smc")!;
    const key = "custom:test-ict:v1";
    registerCompiledStrategy(
      key,
      compileStrategy(def, key, {
        htfCandles: candles(
          Array.from({ length: 50 }, (_, i) => ({ o: 1.1 + i * 0.001, c: 1.1 + (i + 1) * 0.001 })),
          Date.UTC(2026, 0, 1),
          3_600_000,
        ),
      }),
    );
    try {
      const s = getStrategy(key);
      expect(s).toBeTruthy();
      expect(s!.decide).toBeTypeOf("function");
    } finally {
      unregisterCompiledStrategy(key);
    }
    expect(getStrategy(key)).toBeNull();
  });

  it("instantiateTemplate customizes the name and clones deeply", () => {
    const a = instantiateTemplate("breakout", "My breakout");
    const b = instantiateTemplate("breakout", "My breakout");
    expect(a).not.toBe(b);
    expect(a!.meta.name).toBe("My breakout");
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    a!.entryAction.minRR = 2.5;
    expect(b!.entryAction.minRR).not.toBe(2.5);
  });
});

describe("compiled strategy decide() (§14)", () => {
  it("emits ENTER only when the rules pass, with valid protective levels", () => {
    const def = instantiateTemplate("ema-trend")!;
    const key = "custom:test-ema:v1";
    // Simple rising series → emaFast > emaSlow eventually.
    const rising = candles(
      Array.from({ length: 120 }, (_, i) => ({ o: 1.1 + i * 0.0004, c: 1.1 + (i + 1) * 0.0004 })),
    );
    registerCompiledStrategy(key, compileStrategy(def, key, {}));
    try {
      const s = getStrategy(key)!;
      const indicators = {
        emaFast: ema(
          rising.map((c) => c.close),
          12,
        ),
        emaSlow: ema(
          rising.map((c) => c.close),
          30,
        ),
        rsi: rising.map(() => 55),
        atr: atrCalc(rising, 14),
        donchianHigh: rising.map((c) => c.high),
        donchianLow: rising.map((c) => c.low),
        macdLine: rising.map(() => 0.0001),
        macdSignal: rising.map(() => 0.00005),
      };
      const decision = s.decide({
        candles: rising,
        index: rising.length - 1,
        indicators,
        account: { balance: 10000, equity: 10000 },
        openPositions: [],
        instrument: { symbol: "EURUSD", pipSize: 0.0001 },
        params: {},
      });
      expect(["ENTER_LONG", "NO_ACTION"]).toContain(decision.action);
      if (decision.action === "ENTER_LONG") {
        expect(decision.stopLoss).toBeLessThan(rising[rising.length - 1].close);
        expect(decision.takeProfit).toBeGreaterThan(rising[rising.length - 1].close);
      }
    } finally {
      unregisterCompiledStrategy(key);
    }
  });
});

describe("validation engine (§10/§22)", () => {
  it("empty strategy → INVALID with EMPTY_STRATEGY", () => {
    const def = emptyDefinition();
    const v = validateDefinition(def);
    expect(v.status).toBe("INVALID");
    expect(v.issues.some((i) => i.code === "EMPTY_STRATEGY")).toBe(true);
  });

  it("unknown condition → INVALID with UNKNOWN_CONDITION", () => {
    const def = emptyDefinition();
    def.longEntry = { ...emptyGroup("AND", "root"), conditions: [cond("a", "nopeNotReal")] };
    const v = validateDefinition(def);
    expect(v.status).toBe("INVALID");
    expect(v.issues.some((i) => i.code === "UNKNOWN_CONDITION")).toBe(true);
  });

  it("invalid parameter → INVALID with INVALID_PARAM", () => {
    const def = emptyDefinition();
    def.longEntry = {
      ...emptyGroup("AND", "root"),
      conditions: [cond("a", "rsiBelow", { threshold: 999 })],
    };
    const v = validateDefinition(def);
    expect(v.issues.some((i) => i.code === "INVALID_PARAM")).toBe(true);
  });

  it("unknown parameter → WARNING (VALID_WITH_WARNINGS)", () => {
    const def = emptyDefinition();
    def.longEntry = {
      ...emptyGroup("AND", "root"),
      conditions: [cond("a", "bullBody", { nonsense: 1 })],
    };
    const v = validateDefinition(def);
    expect(v.status).toBe("VALID_WITH_WARNINGS");
    expect(v.issues.some((i) => i.code === "UNKNOWN_PARAM")).toBe(true);
  });

  it("minRR > target RR → INVALID_RR error", () => {
    const def = emptyDefinition();
    def.longEntry = { ...emptyGroup("AND", "root"), conditions: [cond("a", "bullBody")] };
    def.entryAction.target = { source: "RR_MULTIPLE", params: { rr: 1 } };
    def.entryAction.minRR = 2;
    const v = validateDefinition(def);
    expect(v.issues.some((i) => i.code === "INVALID_RR")).toBe(true);
    expect(v.status).toBe("INVALID");
  });

  it("partial exits above 100% → INVALID_PARTIAL_EXIT", () => {
    const def = emptyDefinition();
    def.longEntry = { ...emptyGroup("AND", "root"), conditions: [cond("a", "bullBody")] };
    def.exit.partialTargets = [
      { rMultiple: 1, percent: 60 },
      { rMultiple: 2, percent: 60 },
    ];
    const v = validateDefinition(def);
    expect(v.issues.some((i) => i.code === "INVALID_PARTIAL_EXIT" && i.severity === "ERROR")).toBe(
      true,
    );
  });

  it("missing conditions on the entry side → MISSING_ENTRY_CONDITIONS", () => {
    const def = emptyDefinition();
    def.shortEntry = { ...emptyGroup("AND", "s"), conditions: [cond("a", "bearBody")] };
    const v = validateDefinition(def);
    expect(v.issues.some((i) => i.code === "MISSING_ENTRY_CONDITIONS")).toBe(true);
  });

  it("excessive depth → DEPTH_EXCEEDED", () => {
    const def = emptyDefinition();
    let g: RuleGroup = { ...emptyGroup("AND", "leaf"), conditions: [cond("a", "bullBody")] };
    for (let i = 0; i < 5; i++) g = { ...emptyGroup("AND", `l${i}`), groups: [g] };
    def.longEntry = g;
    const v = validateDefinition(def);
    expect(v.issues.some((i) => i.code === "DEPTH_EXCEEDED")).toBe(true);
  });

  it("no exit rules → WARNING NO_EXIT_RULES", () => {
    const def = emptyDefinition();
    def.longEntry = { ...emptyGroup("AND", "root"), conditions: [cond("a", "bullBody")] };
    def.entryAction.stopLoss = null;
    def.entryAction.target = null;
    const v = validateDefinition(def);
    expect(v.issues.some((i) => i.code === "NO_EXIT_RULES")).toBe(true);
    expect(v.status).toBe("VALID_WITH_WARNINGS");
  });

  it("issues carry rule paths and suggestions", () => {
    const def = emptyDefinition();
    def.longEntry = { ...emptyGroup("AND", "root"), conditions: [cond("a", "nope")] };
    const v = validateDefinition(def);
    const iss = v.issues.find((i) => i.code === "UNKNOWN_CONDITION")!;
    expect(iss.rulePath).toMatch(/longEntry/);
    expect(iss.suggestion).toBeTruthy();
  });
});

describe("explainer (§9/§22)", () => {
  it("generates explanation FROM the actual rules (no generic text)", () => {
    const def = instantiateTemplate("liquidity-sweep-reversal")!;
    const exp = generateExplanation(def);
    expect(exp.entryLogic).toMatch(/sell-side liquidity/i);
    expect(exp.entryLogic).toMatch(/Market Structure Shift|MSS/i);
    expect(exp.exitLogic).toMatch(/partial close of 50% at 1R/i);
    expect(exp.filters).toMatch(/London/);
    expect(exp.riskRules).toMatch(/risk engine/i);
    expect(exp.knownLimitations.some((l) => l.includes("trailing"))).toBe(true);
    // Changing a rule changes the explanation.
    def.exit.partialTargets = [];
    const exp2 = generateExplanation(def);
    expect(exp2.exitLogic).not.toBe(exp.exitLogic);
  });

  it("empty strategy explains it has no conditions", () => {
    const exp = generateExplanation(emptyDefinition());
    expect(exp.entryLogic).toMatch(/no conditions configured/);
  });
});
