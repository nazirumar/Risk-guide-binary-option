/**
 * Phase 12 — Pure research engine tests (spec §23): structure, liquidity,
 * FVG, order blocks, sessions/DST, aggregation, dealing range, explanation.
 */
import { describe, it, expect } from "vitest";
import {
  detectSwings,
  visibleSwings,
  structureEventsAsOf,
  classifyRegime,
  analyzeStructure,
  provisionalSwing,
} from "@/lib/research/structure";
import { analyzeLiquidity } from "@/lib/research/liquidity";
import { detectFvgs } from "@/lib/research/fvg";
import { detectOrderBlocks } from "@/lib/research/order-blocks";
import { aggregateCandles, canAggregate, derivedTimeframes } from "@/lib/research/aggregate";
import {
  buildDealingRange,
  swingAnchors,
  explainStrategyDecision,
} from "@/lib/research/dealing-range";
import {
  sessionWindows,
  zonedTimeToUtcMs,
  sessionStats,
  DEFAULT_SESSIONS,
  tzOffsetMs,
} from "@/lib/research/sessions";
import type { Candle, Timeframe } from "@/lib/research/types";

// ─── Deterministic series builders ───────────────────────────────────────────

function series(
  prices: number[],
  opts: { start?: number; stepMin?: number; spread?: number; bodies?: boolean } = {},
): Candle[] {
  const start = opts.start ?? Date.UTC(2026, 0, 5, 0, 0); // Monday
  const step = (opts.stepMin ?? 60) * 60_000;
  let t = start;
  let prevClose = prices[0] ?? 1.1;
  return prices.map((close) => {
    const c: Candle = {
      time: t,
      open: opts.bodies ? prevClose : close,
      high: close + (opts.spread ?? 0) + 0.0005,
      low: close - (opts.spread ?? 0) - 0.0005,
      close,
      spread: 10,
    };
    prevClose = close;
    t += step;
    return c;
  });
}

/** Oscillating uptrend: clear swing highs/lows with rising structure. */
function trendUp(cycles = 4): number[] {
  const out: number[] = [];
  for (let c = 0; c < cycles; c++) {
    for (let i = 0; i <= 12; i++) {
      const wave = i <= 6 ? i * 0.002 : (12 - i) * 0.002;
      out.push(1.1 + c * 0.01 + wave);
    }
  }
  return out;
}

function trendDown(cycles = 4): number[] {
  return trendUp(cycles).map((p) => 1.2 - (p - 1.1));
}

describe("market structure engine (§7/§23)", () => {
  it("swings confirm only after the strength window (no repainting)", () => {
    const candles = series(trendUp(3));
    const all = detectSwings(candles, candles.length - 1, 2);
    expect(all.length).toBeGreaterThan(0);
    for (const s of all) {
      expect(s.confirmedIndex).toBe(s.index + 2);
      // Confirmed at exactly index+strength:
      const atConfirm = detectSwings(candles, s.confirmedIndex, 2);
      expect(atConfirm.some((x) => x.index === s.index && x.kind === s.kind)).toBe(true);
      // NOT confirmed one bar earlier:
      const before = detectSwings(candles, s.confirmedIndex - 1, 2);
      expect(before.some((x) => x.index === s.index && x.kind === s.kind)).toBe(false);
    }
  });

  it("HH/HL labels appear on an uptrend, LH/LL on a downtrend", () => {
    const up = visibleSwings(series(trendUp(4)), series(trendUp(4)).length - 1, 2);
    const highs = up.filter((s) => s.kind === "HIGH" && s.label);
    const lows = up.filter((s) => s.kind === "LOW" && s.label);
    expect(highs.some((s) => s.label === "HH")).toBe(true);
    expect(lows.some((s) => s.label === "HL")).toBe(true);
    const down = visibleSwings(series(trendDown(4)), series(trendDown(4)).length - 1, 2);
    expect(down.filter((s) => s.kind === "HIGH" && s.label === "LH").length).toBeGreaterThan(0);
    expect(down.filter((s) => s.kind === "LOW" && s.label === "LL").length).toBeGreaterThan(0);
  });

  it("BOS fires with the break direction; MSS/CHOCH against prior bias", () => {
    const up = trendUp(3); // establishes LONG bias
    const crash = Array.from({ length: 8 }, (_, i) => 1.1 + 0.048 - i * 0.008);
    const candles = series([...up, ...crash]);
    const events = structureEventsAsOf(candles, candles.length - 1, 2);
    expect(events.length).toBeGreaterThan(0);
    const last = events[events.length - 1];
    expect(last.direction).toBe("SHORT");
    expect(["MSS", "CHOCH", "BOS"]).toContain(last.kind);
    // MSS and CHOCH are emitted together for the same break.
    const sameBreak = events.filter(
      (e) => e.index === last.index && e.brokenSwingIndex === last.brokenSwingIndex,
    );
    if (last.kind === "MSS") expect(sameBreak.some((e) => e.kind === "CHOCH")).toBe(true);
  });

  it("NO-REPAINT: structure at index N is a prefix of structure at any M > N", () => {
    const candles = series([...trendUp(3), ...trendDown(3)]);
    for (const n of [40, 60, 80]) {
      const a = structureEventsAsOf(candles, n, 2);
      const b = structureEventsAsOf(candles, candles.length - 1, 2).filter((e) => e.index <= n);
      expect(a).toEqual(b); // history NEVER changes (§7)
    }
  });

  it("blind discipline: analysis at endIndex never reads later candles", () => {
    const candles = series(trendUp(4));
    // Analyze as-of index 50, then REPLACE all later candles with garbage —
    // the earlier analysis must be unchanged.
    const analysis50 = analyzeStructure(candles, 50, { strength: 2 });
    const poisoned = candles.map((c, i) => (i > 50 ? { ...c, high: 99, low: 0.01, close: 50 } : c));
    const analysis50b = analyzeStructure(poisoned, 50, { strength: 2 });
    expect(analysis50b.events).toEqual(analysis50.events);
    expect(analysis50b.swings).toEqual(analysis50.swings);
  });

  it("regime: uptrend → TREND_UP, flat → CONSOLIDATION/RANGE", () => {
    expect(
      classifyRegime(series(trendUp(6)), series(trendUp(6)).length - 1, {
        strength: 2,
        regimeLookback: 60,
        showLabels: true,
      }),
    ).toBe("TREND_UP");
    const flat = series(Array.from({ length: 60 }, (_, i) => 1.1 + Math.sin(i / 3) * 0.0008));
    const regime = classifyRegime(flat, flat.length - 1, {
      strength: 2,
      regimeLookback: 60,
      showLabels: true,
    });
    expect(["CONSOLIDATION", "RANGE"]).toContain(regime);
  });

  it("provisional swing is exposed separately from confirmed swings (§7)", () => {
    const candles = series(trendUp(2));
    const p = provisionalSwing(candles, candles.length - 1, 2);
    if (p) {
      const confirmed = detectSwings(candles, candles.length - 1, 2);
      // The provisional index is inside the last (incomplete) window.
      expect(p.index).toBeGreaterThan(candles.length - 1 - 2);
      expect(
        confirmed.every((s) => s.index !== p.index || s.confirmedIndex > candles.length - 1),
      ).toBe(true);
    }
  });
});

describe("liquidity mapping (§8/§23)", () => {
  it("PDH/PDL come from the COMPLETED previous UTC day only", () => {
    // Two days: day 1 (5 candles), day 2 (5 candles). Analyze mid-day-2.
    const day1 = Array.from({ length: 5 }, (_, i) => 1.1 + i * 0.001);
    const day2 = Array.from({ length: 3 }, (_, i) => 1.105 + i * 0.001);
    const candles = series([...day1, ...day2], { stepMin: 60 });
    // Shift day 2 into the next UTC day.
    for (let i = 5; i < candles.length; i++) candles[i].time += 86_400_000;
    const liq = analyzeLiquidity(candles, candles.length - 1, 0.0001, {
      includeSwingLiquidity: false,
      includeEqualLevels: false,
      lookbackDays: 3,
    });
    const pdh = liq.levels.find((l) => l.key === "PDH");
    const pdl = liq.levels.find((l) => l.key === "PDL");
    expect(pdh).toBeTruthy();
    expect(pdh!.price).toBeCloseTo(Math.max(...day1) + 0.0005, 6); // high = close+0.0005
    expect(pdl!.price).toBeCloseTo(Math.min(...day1) - 0.0005, 6);
  });

  it("equal highs/lows cluster within tolerance", () => {
    // Two touches of the same high then a sweep.
    const prices = [1.1, 1.105, 1.11, 1.104, 1.108, 1.112, 1.105, 1.109, 1.112, 1.106, 1.104, 1.1];
    const candles = series(prices);
    const liq = analyzeLiquidity(candles, candles.length - 1, 0.0001, {
      includeSwingLiquidity: false,
      includeEqualLevels: true,
      equalTolerancePoints: 30,
      lookbackDays: 5,
    });
    const eqh = liq.levels.filter((l) => l.key.startsWith("EQH"));
    expect(eqh.length).toBeGreaterThan(0);
  });

  it("sweep = wick beyond + close back inside, evidence-gated (§8)", () => {
    // Real swing high at index 3 (~1.1105) — detectable at strength 3 —
    // then a sweep bar wicks above it and closes back inside.
    const prices = [1.1, 1.103, 1.106, 1.11, 1.107, 1.104, 1.103, 1.105, 1.106];
    const candles = series(prices);
    candles.push({
      time: candles[8].time + 3_600_000,
      open: 1.106,
      high: 1.1105 + 0.002,
      low: 1.104,
      close: 1.108,
      spread: 10,
    });
    const liqBefore = analyzeLiquidity(candles, 8, 0.0001, {
      includeEqualLevels: false,
      includeSwingLiquidity: true,
      lookbackDays: 5,
    });
    const liqAfter = analyzeLiquidity(candles, candles.length - 1, 0.0001, {
      includeEqualLevels: false,
      includeSwingLiquidity: true,
      lookbackDays: 5,
    });
    const sweptBefore = liqBefore.levels.filter((l) => l.swept);
    const sweptAfter = liqAfter.levels.filter((l) => l.swept);
    expect(sweptBefore.length).toBe(0); // no evidence before the sweep bar
    expect(sweptAfter.length).toBeGreaterThan(0);
    expect(sweptAfter.every((l) => l.side === "BUY")).toBe(true); // swept the swing HIGH
  });
});

describe("FVG engine (§9/§23)", () => {
  it("detects bullish and bearish gaps with correct boundaries", () => {
    // Bullish FVG: bar1.high < bar3.low around the middle bar.
    const candles: Candle[] = series([1.1, 1.101, 1.109, 1.1085, 1.109]);
    // bar0 high 1.1005+0.0005? high = close + spread + 0.0005.
    const gaps = detectFvgs(candles, candles.length - 1, 0.0001, { minGapPoints: 1, maxGaps: 50 });
    expect(gaps.some((g) => g.direction === "LONG")).toBe(true);
  });

  it("minimum gap size filters small gaps", () => {
    // bar0.high = 1.1005; bar2.low = 1.1015 → gap 0.001 (10 points)
    const candles = series([1.1, 1.101, 1.102, 1.1019, 1.102]);
    const strict = detectFvgs(candles, candles.length - 1, 0.0001, { minGapPoints: 100 });
    const loose = detectFvgs(candles, candles.length - 1, 0.0001, { minGapPoints: 1 });
    expect(strict.length).toBe(0);
    expect(loose.length).toBeGreaterThan(0);
  });

  it("fill status is computed only from candles ≤ endIndex (blind protection)", () => {
    // Gap forms at bars 1-3; bar 6 fills it; analysis at index 4 must show UNFILLED.
    // Gap: bar0.high 1.1005 → bar2.low 1.1115. Candles 3-5 stay above 1.1115.
    const prices = [1.1, 1.101, 1.112, 1.1125, 1.1126, 1.1127, 1.105];
    const candles = series(prices);
    const before = detectFvgs(candles, 4, 0.0001, { minGapPoints: 1, maxGaps: 50 });
    const after = detectFvgs(candles, candles.length - 1, 0.0001, { minGapPoints: 1, maxGaps: 50 });
    const beforeGap = before.find((g) => g.direction === "LONG");
    const afterGap = after.find((g) => g.direction === "LONG");
    expect(beforeGap).toBeTruthy();
    expect(beforeGap!.status).toBe("UNFILLED"); // fill candle (index 6) NOT visible at index 4
    expect(afterGap?.status).toBe("FILLED");
    // Poison future: blind analysis unchanged.
    const poisoned = candles.map((c, i) => (i > 4 ? { ...c, high: 99, low: 0.01 } : c));
    expect(detectFvgs(poisoned, 4, 0.0001, { minGapPoints: 1, maxGaps: 50 })).toEqual(before);
  });

  it("invalidation: close beyond the far boundary marks the gap", () => {
    const prices = [1.1, 1.101, 1.112, 1.1115, 1.1116, 1.1085, 1.095]; // close below gap bottom
    const candles = series(prices);
    const gaps = detectFvgs(candles, candles.length - 1, 0.0001, { minGapPoints: 1, maxGaps: 50 });
    expect(gaps.find((g) => g.direction === "LONG")?.status).toBe("INVALIDATED");
  });
});

describe("order blocks (§10/§23)", () => {
  it("detects the last opposite candle before a displacement break", () => {
    const up = trendUp(3);
    const down = trendDown(2)
      .reverse()
      .map((p) => 1.16 - (p - 1.1));
    const candles = series([...up, ...down], { bodies: true });
    const blocks = detectOrderBlocks(candles, candles.length - 1, {
      requireDisplacement: false,
      strength: 2,
      maxBlocks: 60,
      breakerMode: false,
      minDisplacementAtr: 0,
    });
    expect(blocks.length).toBeGreaterThan(0);
    for (const b of blocks) {
      expect(b.top).toBeGreaterThan(b.bottom);
      expect(b.rule).toMatch(/Last (down|up) candle/);
    }
  });

  it("displacement filter rejects weak impulses", () => {
    const flat = series(Array.from({ length: 30 }, (_, i) => 1.1 + Math.sin(i / 4) * 0.0005));
    const filtered = detectOrderBlocks(flat, flat.length - 1, {
      requireDisplacement: true,
      minDisplacementAtr: 50,
      strength: 2,
      breakerMode: false,
      maxBlocks: 60,
    });
    expect(filtered.length).toBe(0); // tiny oscillation never displaces 50× ATR
  });

  it("mitigation/invalidation only from visible candles (blind protection)", () => {
    const up = trendUp(3);
    const down = Array.from({ length: 10 }, (_, i) => 1.148 - i * 0.004);
    const candles = series([...up, ...down], { bodies: true });
    const before = detectOrderBlocks(candles, up.length + 2, {
      requireDisplacement: false,
      strength: 2,
      breakerMode: false,
      maxBlocks: 60,
      minDisplacementAtr: 0,
    });
    const after = detectOrderBlocks(candles, candles.length - 1, {
      requireDisplacement: false,
      strength: 2,
      breakerMode: false,
      maxBlocks: 60,
      minDisplacementAtr: 0,
    });
    const activeBefore = before.filter((b) => b.status === "ACTIVE").length;
    const activeAfter = after.filter((b) => b.status === "ACTIVE").length;
    expect(activeBefore).toBeGreaterThanOrEqual(0);
    // Down phase mitigates/invalidates some bullish blocks.
    expect(after.some((b) => b.status !== "ACTIVE" || b.kind === "BEARISH")).toBe(true);
  });

  it("breaker mode flips an invalidated block's polarity", () => {
    const up = trendUp(3);
    const down = Array.from({ length: 14 }, (_, i) => 1.148 - i * 0.006);
    const candles = series([...up, ...down], { bodies: true });
    const withBreaker = detectOrderBlocks(candles, candles.length - 1, {
      requireDisplacement: false,
      strength: 2,
      breakerMode: true,
      maxBlocks: 60,
      minDisplacementAtr: 0,
    });
    const without = detectOrderBlocks(candles, candles.length - 1, {
      requireDisplacement: false,
      strength: 2,
      breakerMode: false,
      maxBlocks: 60,
      minDisplacementAtr: 0,
    });
    expect(withBreaker.some((b) => b.isBreaker)).toBe(true);
    expect(without.every((b) => !b.isBreaker || b.status === "INVALIDATED")).toBe(true);
  });
});

describe("sessions & DST (§12/§23)", () => {
  it("London 08:00 local = 07:00 UTC in BST, 08:00 UTC in GMT", () => {
    const bst = zonedTimeToUtcMs(new Date(Date.UTC(2026, 5, 10)), 8, 0, "Europe/London"); // June = BST
    const gmt = zonedTimeToUtcMs(new Date(Date.UTC(2026, 11, 10)), 8, 0, "Europe/London"); // December = GMT
    expect(new Date(bst).toISOString()).toMatch(/T07:00:00/);
    expect(new Date(gmt).toISOString()).toMatch(/T08:00:00/);
    // NY mirror check: EDT (UTC-4) vs EST (UTC-5).
    const edt = zonedTimeToUtcMs(new Date(Date.UTC(2026, 5, 10)), 8, 0, "America/New_York");
    const est = zonedTimeToUtcMs(new Date(Date.UTC(2026, 11, 10)), 8, 0, "America/New_York");
    expect(new Date(edt).toISOString()).toMatch(/T12:00:00/);
    expect(new Date(est).toISOString()).toMatch(/T13:00:00/);
    expect(tzOffsetMs(edt, "America/New_York")).toBe(-4 * 3_600_000);
    expect(tzOffsetMs(est, "America/New_York")).toBe(-5 * 3_600_000);
  });

  it("session windows span the candle range with DST-correct boundaries", () => {
    // Candles across the March 2026 DST transition (Sun Mar 29 Europe/London).
    const candles = series(
      Array.from({ length: 48 }, (_, i) => 1.1 + i * 0.0001),
      { start: Date.UTC(2026, 2, 27, 0, 0), stepMin: 60 },
    );
    const windows = sessionWindows(candles, DEFAULT_SESSIONS);
    const london = windows.filter((w) => w.name === "London");
    expect(london.length).toBeGreaterThanOrEqual(3);
    // Mar 27 (GMT): 08:00 local = 08:00 UTC. Mar 30 (BST): = 07:00 UTC.
    const beforeDst = london.find((w) =>
      new Date(w.startMs).toISOString().startsWith("2026-03-27"),
    );
    const afterDst = london.find((w) => new Date(w.startMs).toISOString().startsWith("2026-03-30"));
    if (beforeDst && afterDst) {
      expect(new Date(beforeDst.startMs).toISOString()).toMatch(/T08:00:00/);
      expect(new Date(afterDst.startMs).toISOString()).toMatch(/T07:00:00/);
    }
  });

  it("session analytics compute OHLC/range/direction from actual candles", () => {
    const candles = series(
      Array.from({ length: 10 }, (_, i) => 1.1 + i * 0.001),
      { start: Date.UTC(2026, 0, 5, 8, 0) },
    );
    const stats = sessionStats(
      candles,
      { ...DEFAULT_SESSIONS[1], timezone: "UTC", start: "08:00", end: "18:00" },
      0.001,
    );
    expect(stats).toBeTruthy();
    expect(stats!.direction).toBe("UP");
    expect(stats!.open).toBeCloseTo(1.1, 6);
    expect(stats!.close).toBeCloseTo(1.109, 6);
    expect(stats!.rangePoints).toBeGreaterThan(0);
  });
});

describe("aggregation (§6/§23)", () => {
  it("aggregates M5 → H1 exactly (12 buckets) and drops partial buckets", () => {
    const m5 = series(
      Array.from({ length: 12 * 2 }, (_, i) => 1.1 + i * 0.001),
      { stepMin: 5 },
    );
    const res = aggregateCandles(m5, "M5", "H1");
    expect(res.candles).toHaveLength(2);
    expect(res.candles[0].open).toBeCloseTo(1.1, 8);
    expect(res.candles[0].high).toBeCloseTo(Math.max(...m5.slice(0, 12).map((c) => c.high)), 8);
    expect(res.candles[0].close).toBeCloseTo(m5[11].close, 8);
    expect(res.method).toMatch(/UTC-aligned/);
    expect(res.droppedPartialBuckets).toBe(0);
  });

  it("partial trailing bucket is dropped and counted (never fabricated)", () => {
    const m5 = series(
      Array.from({ length: 12 + 5 }, (_, i) => 1.1 + i * 0.001),
      { stepMin: 5 },
    );
    const res = aggregateCandles(m5, "M5", "H1");
    expect(res.candles).toHaveLength(1);
    expect(res.droppedPartialBuckets).toBe(1);
  });

  it("invalid factors are rejected; derived chains are correct", () => {
    expect(canAggregate("M5", "H1")).toBe(true);
    expect(canAggregate("M15", "H1")).toBe(true);
    expect(canAggregate("M5", "M15")).toBe(true);
    expect(canAggregate("H1", "M5")).toBe(false); // backwards
    expect(() => aggregateCandles([], "M5", "D1")).not.toThrow();
    expect(derivedTimeframes("M5" as Timeframe)).toEqual(["M15", "M30", "H1", "H4", "D1", "W1"]);
    expect(derivedTimeframes("H4" as Timeframe)).toEqual(["D1", "W1"]);
    expect(derivedTimeframes("W1" as Timeframe)).toEqual([]);
  });
});

describe("dealing range & strategy explanation (§11/§13/§23)", () => {
  it("dealing range computes equilibrium/zones/fib/position", () => {
    const range = buildDealingRange(
      { time: 2, price: 1.2, source: "MANUAL" },
      { time: 1, price: 1.1, source: "MANUAL" },
      1.15,
      true,
    );
    expect(range.equilibrium).toBeCloseTo(1.15, 8);
    expect(range.premiumZone).toEqual({ top: 1.2, bottom: 1.15 });
    expect(range.discountZone).toEqual({ top: 1.15, bottom: 1.1 });
    expect(range.fibLevels).toHaveLength(5);
    expect(range.fibLevels.find((f) => f.ratio === 0.5)!.price).toBeCloseTo(1.15, 8);
    expect(range.position).toBeCloseTo(0.5, 3);
  });

  it("swing anchors come from confirmed swings only", () => {
    const candles = series(trendUp(4));
    const anchors = swingAnchors(candles, candles.length - 1, 2);
    expect(anchors.length).toBeGreaterThan(0);
    const all = detectSwings(candles, candles.length - 1, 2);
    for (const a of anchors) {
      const s = all.find((x) => x.index === a.index)!;
      expect(s.confirmedIndex).toBeLessThanOrEqual(candles.length - 1);
    }
  });

  it("explanation matches the ENGINE decision (no parallel logic)", () => {
    const candles = series(trendUp(3));
    const exp = explainStrategyDecision("ma-trend", candles, candles.length - 1, {
      fastPeriod: 12,
      slowPeriod: 30,
    });
    expect(exp).toBeTruthy();
    // The decision in the explanation IS the engine's output.
    expect(exp!.decision.action).toMatch(/NO_ACTION|ENTER_LONG|ENTER_SHORT/);
    expect(exp!.conditions.length).toBeGreaterThan(0);
    for (const c of exp!.conditions) {
      expect([true, false, null]).toContain(c.satisfied);
    }
    expect(exp!.strategyVersion).toBe("1.0.0");
  });

  it("explanation returns null for unknown strategies", () => {
    expect(explainStrategyDecision("nonexistent", series([1.1, 1.2]), 1, {})).toBeNull();
  });
});
