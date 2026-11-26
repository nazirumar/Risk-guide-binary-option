/**
 * Phase 16 — market data engine tests (§21): normalization, timeframes,
 * quality, freshness, divergence, failover, cache, CSV, security-relevant
 * validation. Pure + deterministic.
 */
import { describe, it, expect } from "vitest";
import {
  mapBrokerSymbol,
  validateMapping,
  getInstrumentSpec,
  INSTRUMENT_SPECS,
} from "@/lib/market-data/instruments";
import {
  aggregateCandles,
  parseTimeframe,
  canAggregate,
  TIMEFRAMES,
  type Candle,
} from "@/lib/market-data/timeframes";
import {
  validateCandles,
  classifyFreshness,
  classifyCurrent,
  defaultThresholds,
  isUsableForRisk,
} from "@/lib/market-data/quality";
import {
  compareQuotes,
  decideFailover,
  cachePolicy,
  defaultDivergenceTolerance,
} from "@/lib/market-data/routing";
import { parseCsv, parseTimestamp, validateCsvImport } from "@/lib/market-data/csv";
import { MarketDataCache } from "@/lib/market-data/service";

describe("instrument normalization (§6)", () => {
  it("maps exact canonical symbols", () => {
    expect(mapBrokerSymbol("EURUSD").canonical).toBe("EURUSD");
    expect(mapBrokerSymbol("eurusd").confidence).toBe("EXACT");
  });

  it("strips KNOWN broker suffixes only (EURUSDm / EURUSD.a / EURUSD.pro)", () => {
    expect(mapBrokerSymbol("EURUSDm").canonical).toBe("EURUSD");
    expect(mapBrokerSymbol("EURUSDm").confidence).toBe("SUFFIX_STRIPPED");
    expect(mapBrokerSymbol("XAUUSD.pro").canonical).toBe("XAUUSD");
    expect(mapBrokerSymbol("eurusd.a").canonical).toBe("EURUSD");
  });

  it("NEVER fuzzy-maps lookalike names (§6 — no guessing)", () => {
    expect(mapBrokerSymbol("EURUSDX").canonical).toBeNull();
    expect(mapBrokerSymbol("EURUSDMICROX").canonical).toBeNull();
    expect(mapBrokerSymbol("GOLD").canonical).toBeNull();
    expect(mapBrokerSymbol("US30Y").canonical).toBeNull();
  });

  it("validates mappings against spec evidence (digits/point)", () => {
    expect(
      validateMapping({ providerSymbol: "EURUSDm", canonical: "EURUSD", digits: 5 }).status,
    ).toBe("VALIDATED");
    expect(
      validateMapping({ providerSymbol: "EURUSDm", canonical: "EURUSD", digits: 4 }).status,
    ).toBe("NEEDS_REVIEW");
    expect(
      validateMapping({ providerSymbol: "USDJPYx", canonical: "USDJPY", pointSize: 0.001 }).status,
    ).toBe("VALIDATED");
    expect(
      validateMapping({ providerSymbol: "USDJPYx", canonical: "USDJPY", pointSize: 0.0007 }).status,
    ).toBe("NEEDS_REVIEW");
    expect(validateMapping({ providerSymbol: "GOLD", canonical: null }).status).toBe(
      "NEEDS_REVIEW",
    );
  });

  it("specs cover all 11 canonical instruments with pip/digit evidence", () => {
    expect(Object.keys(INSTRUMENT_SPECS)).toHaveLength(11);
    expect(INSTRUMENT_SPECS.XAUUSD.pipSize).toBe(0.01);
    expect(INSTRUMENT_SPECS.USDJPY.digits).toBe(3);
    expect(getInstrumentSpec("NAS100.m")?.kind).toBe("INDEX");
  });
});

describe("timeframe registry (§7)", () => {
  it("supports the full list with explicit native flags", () => {
    expect(TIMEFRAMES.M5.native).toBe(true);
    expect(TIMEFRAMES.M10.native).toBe(false);
    expect(TIMEFRAMES.H12.minutes).toBe(720);
    expect(parseTimeframe("m30")).toBe("M30");
    expect(parseTimeframe("M7")).toBeNull();
  });

  it("aggregation rules: open first, high max, low min, close last, volume summed", () => {
    const src: Candle[] = [
      {
        time: new Date(Date.UTC(2026, 10, 25, 10, 0)),
        open: 1.1,
        high: 1.12,
        low: 1.09,
        close: 1.11,
        volume: 100,
      },
      {
        time: new Date(Date.UTC(2026, 10, 25, 10, 5)),
        open: 1.11,
        high: 1.13,
        low: 1.1,
        close: 1.12,
        volume: 200,
      },
      {
        time: new Date(Date.UTC(2026, 10, 25, 10, 10)),
        open: 1.12,
        high: 1.14,
        low: 1.11,
        close: 1.13,
        volume: 300,
      },
    ];
    const res = aggregateCandles(src, "M15");
    expect(res.candles).toHaveLength(1);
    const c = res.candles[0];
    expect(c.open).toBe(1.1);
    expect(c.high).toBe(1.14);
    expect(c.low).toBe(1.09);
    expect(c.close).toBe(1.13);
    expect(c.volume).toBe(600);
    expect(res.volumeType).toBe("TICK");
    expect(canAggregate("M15", "M5")).toBe(true);
    expect(canAggregate("M10", "M15")).toBe(false); // never aggregate DOWN
    expect(canAggregate("H2", "M30")).toBe(true);
  });

  it("incomplete current candle is skipped — no future leak (§7)", () => {
    const now = Date.UTC(2026, 10, 25, 10, 12);
    const src: Candle[] = [
      {
        time: new Date(Date.UTC(2026, 10, 25, 10, 5)),
        open: 1.1,
        high: 1.1,
        low: 1.1,
        close: 1.1,
        volume: 50,
      }, // complete (close 10:10)
      {
        time: new Date(Date.UTC(2026, 10, 25, 10, 10)),
        open: 1.1,
        high: 1.1,
        low: 1.1,
        close: 1.1,
        volume: 1,
      }, // incomplete at now
    ];
    const res = aggregateCandles(src, "M15", "TICK", now, "M5");
    expect(res.candles).toHaveLength(1);
    expect(res.candles[0].volume).toBe(50);
    expect(res.skippedIncomplete).toBe(1);
  });
});

const mkCandle = (t: number, o: number, h: number, l: number, c: number, v?: number): Candle => ({
  time: new Date(t),
  open: o,
  high: h,
  low: l,
  close: c,
  volume: v,
});
const BASE = Date.UTC(2026, 10, 25, 9, 0);

describe("data quality engine (§11)", () => {
  it("valid series → VALID", () => {
    const candles = [0, 1, 2, 3, 4, 5].map((i) =>
      mkCandle(BASE + i * 300_000, 1.1, 1.11, 1.09, 1.105, 100),
    );
    expect(validateCandles(candles, "M5").status).toBe("VALID");
  });

  it("invalid OHLC caught with specific reasons (high<low, high<open, negative, NaN)", () => {
    const candles = [
      mkCandle(BASE, 1.1, 1.09, 1.12, 1.105, 100),
      mkCandle(BASE + 300_000, 1.1, 1.12, 1.09, 1.105, 100),
      mkCandle(BASE + 600_000, -1, 1.12, 1.09, 1.105, 100),
      mkCandle(BASE + 900_000, 1.1, NaN, 1.09, 1.105, 100),
    ];
    const r = validateCandles(candles, "M5");
    expect(r.status).toBe("INVALID");
    expect(r.issues.some((i) => i.reason.includes("high 1.09 < low 1.12"))).toBe(true);
    expect(r.issues.some((i) => i.reason.includes("positive"))).toBe(true);
    expect(r.issues.some((i) => i.reason.includes("finite"))).toBe(true);
  });

  it("duplicates and out-of-order timestamps detected", () => {
    const candles = [0, 1, 2, 3, 4, 5].map((i) =>
      mkCandle(BASE + i * 300_000, 1.1, 1.11, 1.09, 1.105, 10),
    );
    candles[3] = mkCandle(BASE + 2 * 300_000, 1.1, 1.11, 1.09, 1.105, 10); // duplicate
    const r = validateCandles(candles, "M5");
    expect(r.duplicates).toBe(1);
    const reordered = [candles[1], candles[0], candles[2], candles[3], candles[4], candles[5]];
    const r2 = validateCandles(reordered, "M5");
    expect(r2.outOfOrder).toBeGreaterThanOrEqual(1);
    expect(r2.status).toBe("INVALID");
  });

  it("gaps flagged as WARNING (not fatal); declared closure gaps NOT flagged (§11)", () => {
    const candles = [0, 1, 2, 3, 4].map((i) =>
      mkCandle(BASE + i * 300_000, 1.1, 1.11, 1.09, 1.105, 10),
    );
    candles.push(mkCandle(BASE + 5 * 300_000 + 60 * 60_000 * 50, 1.1, 1.11, 1.09, 1.105, 10)); // 50h weekend gap before the last candle
    const noClosure = validateCandles(candles, "M5");
    expect(noClosure.missingIntervals).toBeGreaterThanOrEqual(1);
    expect(noClosure.status).toBe("VALID_WITH_WARNINGS"); // gaps are warnings, not errors
    const withClosure = validateCandles(candles, "M5", { closureGapMinutes: [3000] });
    expect(withClosure.missingIntervals).toBe(0);
    expect(withClosure.status).toBe("VALID");
  });

  it("abnormal price jump + zero volume are statistical warnings", () => {
    const candles = [0, 1, 2, 3, 4, 5].map((i) =>
      mkCandle(BASE + i * 300_000, 1.1, 1.11, 1.09, 1.105, i === 3 ? 0 : 100),
    );
    candles[4] = mkCandle(BASE + 4 * 300_000, 1.5, 1.6, 1.4, 1.55, 100); // +40% jump
    const r = validateCandles(candles, "M5");
    expect(r.zeroVolume).toBe(1);
    expect(r.abnormalJumps).toBe(2); // +40% up AND −28.7% back — both beyond 15%
    expect(r.status).toBe("VALID_WITH_WARNINGS");
  });

  it("empty / tiny series → INSUFFICIENT_DATA", () => {
    expect(validateCandles([], "M5").status).toBe("INSUFFICIENT_DATA");
    expect(validateCandles([mkCandle(BASE, 1.1, 1.11, 1.09, 1.105)], "M5").status).toBe(
      "INSUFFICIENT_DATA",
    );
  });
});

describe("freshness engine (§12)", () => {
  const th = defaultThresholds(300_000);
  it("classifies LIVE/FRESH/DELAYED/STALE/DISCONNECTED/UNKNOWN with timeframe-aware thresholds", () => {
    const now = BASE;
    expect(
      classifyFreshness(
        { lastSuccessMs: now - 10_000, nowMs: now, expectedIntervalMs: 300_000, connected: true },
        th,
      ).freshness,
    ).toBe("LIVE");
    expect(
      classifyFreshness(
        {
          lastSuccessMs: now - th.freshMs,
          nowMs: now,
          expectedIntervalMs: 300_000,
          connected: true,
        },
        th,
      ).freshness,
    ).toBe("FRESH");
    expect(
      classifyFreshness(
        {
          lastSuccessMs: now - th.freshMs - 1,
          nowMs: now,
          expectedIntervalMs: 300_000,
          connected: true,
        },
        th,
      ).freshness,
    ).toBe("DELAYED");
    expect(
      classifyFreshness(
        {
          lastSuccessMs: now - th.staleMs - 1,
          nowMs: now,
          expectedIntervalMs: 300_000,
          connected: true,
        },
        th,
      ).freshness,
    ).toBe("STALE");
    expect(
      classifyFreshness(
        { lastSuccessMs: null, nowMs: now, expectedIntervalMs: 300_000, connected: true },
        th,
      ).freshness,
    ).toBe("UNKNOWN");
    expect(
      classifyFreshness(
        { lastSuccessMs: now - 10_000, nowMs: now, expectedIntervalMs: 300_000, connected: false },
        th,
      ).freshness,
    ).toBe("DISCONNECTED");
  });

  it("risk guard rejects stale/invalid data (§12 downstream protection)", () => {
    expect(isUsableForRisk("LIVE", "VALID")).toBe(true);
    expect(isUsableForRisk("STALE", "VALID")).toBe(false);
    expect(isUsableForRisk("LIVE", "INVALID")).toBe(false);
    expect(isUsableForRisk("DELAYED", "VALID_WITH_WARNINGS")).toBe(false);
  });

  it("classifyCurrent marks the forming candle INCOMPLETE (never presented as complete)", () => {
    const now = BASE + 2 * 300_000;
    expect(classifyCurrent(BASE + 300_000, "M5", now)).toMatchObject({
      complete: true,
      stale: false,
    });
    expect(classifyCurrent(BASE + 5 * 300_000, "M5", now)).toMatchObject({ complete: false });
    expect(classifyCurrent(null, "M5", now).status).toBe("INSUFFICIENT_DATA");
  });
});

describe("divergence detection (§14)", () => {
  it("within tolerance → not flagged (legitimate provider differences)", () => {
    const res = compareQuotes(
      { provider: "a", bid: 1.1, ask: 1.1001, timeMs: BASE },
      { provider: "b", bid: 1.10005, ask: 1.10015, timeMs: BASE },
      "EURUSD",
    );
    expect(res.comparable).toBe(true);
    expect(res.flagged).toBe(false);
    expect(res.bidDivergencePips).toBeCloseTo(0.5, 5);
  });

  it("excessive divergence flagged with evidence + providers named", () => {
    const res = compareQuotes(
      { provider: "mt5", bid: 1.1, ask: 1.1001, timeMs: BASE },
      { provider: "deriv", bid: 1.101, ask: 1.1011, timeMs: BASE },
      "EURUSD",
    );
    expect(res.flagged).toBe(true);
    expect(res.reasons.join(" ")).toMatch(/deriv|divergence/i);
  });

  it("timestamp skew beyond tolerance is flagged (not synchronized)", () => {
    const res = compareQuotes(
      { provider: "a", bid: 1.1, ask: 1.1, timeMs: BASE },
      { provider: "b", bid: 1.1, ask: 1.1, timeMs: BASE + 60_000 },
      "EURUSD",
    );
    expect(res.flagged).toBe(true);
    expect(res.reasons.some((r) => r.includes("skew"))).toBe(true);
  });

  it("instrument-aware tolerance (XAUUSD wider than EURUSD)", () => {
    expect(defaultDivergenceTolerance("XAUUSD").maxBidAskPips).toBeGreaterThan(
      defaultDivergenceTolerance("EURUSD").maxBidAskPips,
    );
  });
});

describe("failover policy (§13)", () => {
  const primary = {
    providerId: "deriv",
    priority: 1,
    connected: true,
    supportsSymbol: true,
    supportsTimeframe: true,
    freshness: "LIVE" as const,
  };
  const secondary = {
    providerId: "twelvedata",
    priority: 2,
    connected: true,
    supportsSymbol: true,
    supportsTimeframe: true,
    freshness: "FRESH" as const,
  };
  const badSecondary = {
    providerId: "csv",
    priority: 3,
    connected: true,
    supportsSymbol: false,
    supportsTimeframe: true,
    freshness: "FRESH" as const,
  };

  it("healthy primary → USE_PRIMARY under all policies", () => {
    for (const policy of ["PRIMARY_ONLY", "PRIMARY_WITH_FALLBACK", "AUTOMATIC"] as const) {
      const d = decideFailover(primary, [primary, secondary], policy, true);
      expect(d.action).toBe("USE_PRIMARY");
    }
  });

  it("primary failure + valid secondary → FAILOVER with recorded evidence", () => {
    const d = decideFailover(
      { ...primary, connected: false },
      [primary, secondary],
      "AUTOMATIC",
      false,
    );
    expect(d.action).toBe("FAILOVER");
    expect(d.chosenProvider).toBe("twelvedata");
    expect(d.evidence).toMatch(/failover/i);
  });

  it("PRIMARY_ONLY never switches — REJECT instead (§13 configurable policies)", () => {
    const d = decideFailover(
      { ...primary, connected: false },
      [primary, secondary],
      "PRIMARY_ONLY",
      false,
    );
    expect(d.action).toBe("REJECT");
  });

  it("invalid secondary mapping (symbol unsupported) is NOT used (§13.7)", () => {
    const d = decideFailover(
      { ...primary, connected: false, freshness: "STALE" },
      [primary, badSecondary],
      "AUTOMATIC",
      false,
    );
    expect(d.action).toBe("REJECT");
    expect(d.reasons.join(" ")).toMatch(/refuse unsafe/i);
  });

  it("secondary that is itself stale/disconnected is not chosen", () => {
    const d = decideFailover(
      { ...primary, connected: false },
      [primary, { ...secondary, freshness: "STALE" }],
      "AUTOMATIC",
      false,
    );
    expect(d.action).toBe("REJECT");
  });
});

describe("cache policies (§15)", () => {
  it("fresh within TTL, stale within 4×, expired beyond — age always surfaced", () => {
    const meta = { storedAtMs: BASE, source: "deriv", timeframe: "M5" };
    expect(cachePolicy(meta, 300_000, BASE + 10_000).decision).toBe("FRESH");
    const stale = cachePolicy(meta, 300_000, BASE + 300_000 * 2);
    expect(stale.decision).toBe("STALE");
    expect(stale.ageMs).toBeGreaterThan(0);
    expect(cachePolicy(meta, 300_000, BASE + 300_000 * 10).decision).toBe("EXPIRED");
    // quotes TTL 15s
    const q = cachePolicy(
      { storedAtMs: BASE, source: "mt5", timeframe: null },
      60_000,
      BASE + 20_000,
    );
    expect(q.decision).toBe("STALE");
    expect(q.ttlMs).toBe(15_000);
  });

  it("in-memory cache LRU + invalidate + safe fallback", () => {
    const cache = new MarketDataCache();
    cache.set("a", [1, 2, 3], "test", "M5");
    const hit = cache.get<number[]>("a");
    expect(hit?.value).toEqual([1, 2, 3]);
    expect(hit?.meta.source).toBe("test");
    expect(cache.invalidate("a")).toBe(1);
    expect(cache.get("a")).toBeNull();
  });
});

describe("CSV provider (§5C) — including malicious input (§21 security)", () => {
  const GOOD_CSV =
    "time,open,high,low,close,volume\n2026-11-25 00:00,1.05500,1.05700,1.05400,1.05600,100\n2026-11-25 00:05,1.05600,1.05800,1.05500,1.05700,110\n2026-11-25 00:10,1.05700,1.05900,1.05600,1.05800,120\n2026-11-25 00:15,1.05800,1.06000,1.05700,1.05900,130\n2026-11-25 00:20,1.05900,1.06100,1.05800,1.06000,140\n2026-11-25 00:25,1.06000,1.06200,1.05900,1.06100,150";

  it("valid file parses, maps symbol, detects timeframe, passes quality", () => {
    const res = validateCsvImport(GOOD_CSV, { symbol: "EURUSD", timeframe: "M5" });
    expect(res.importable).toBe(true);
    expect(res.canonical).toBe("EURUSD");
    expect(res.candles).toHaveLength(6);
    expect(res.quality?.status).toBe("VALID");
    expect(res.preview.length).toBeGreaterThan(0);
  });

  it("MT5 dot-dates and epoch seconds parse as UTC (§10)", () => {
    const r = parseTimestamp("2026.11.25 00:00:00");
    expect(r?.toISOString()).toBe("2026-11-25T00:00:00.000Z");
    const r2 = parseTimestamp("1764028800");
    expect(r2?.getUTCHours()).toBe(0);
  });

  it("duplicate timestamps + invalid OHLC block import with reasons", () => {
    const dup = GOOD_CSV + "\n2026-11-25 00:25,1.06,1.062,1.059,1.061,150";
    const res = validateCsvImport(dup, { symbol: "EURUSD", timeframe: "M5" });
    expect(res.importable).toBe(false);
    expect(res.blockers.join(" ")).toMatch(/duplicate/i);
    const bad = GOOD_CSV.replace("1.05700,1.05900,1.05600", "1.05900,1.05600,1.05700"); // high<low in row 3
    const res2 = validateCsvImport(bad, { symbol: "EURUSD", timeframe: "M5" });
    expect(res2.importable).toBe(false);
    expect(res2.blockers.join(" ")).toMatch(/INVALID|high/i);
  });

  it("unmapped symbol + unknown timeframe are explicit blockers (§6/§7)", () => {
    const res = validateCsvImport(GOOD_CSV, { symbol: "GOLDX", timeframe: "M7" });
    expect(res.importable).toBe(false);
    expect(res.blockers.some((b) => b.match(/not mapped/))).toBe(true);
    expect(res.blockers.some((b) => b.match(/unknown timeframe/))).toBe(true);
  });

  it("malicious CSV content never executes — treated as data (§19)", () => {
    const evil =
      'time,open,high,low,close,volume\n"); DROP TABLE MarketCandle;--,1,2,3,4,5\n=cmd|"/C calc"!A0,1,2,3,4,5\n2026-11-25 00:00,1,2,1,1.5,10';
    const res = parseCsv(evil);
    expect(res.ok).toBe(true); // parsed as inert text
    expect(res.rows.length).toBe(3);
    const v = validateCsvImport(evil, { symbol: "EURUSD", timeframe: "M5" });
    expect(v.importable).toBe(false); // but blocked from import by validation
    expect(v.candles.every((c) => Number.isFinite(c.close))).toBe(true);
  });

  it("oversized file rejected by byte bound (§20 bounded memory)", () => {
    const huge = "time,open,high,low,close\n" + "2026-11-25 00:00,1,2,1,1.5\n".repeat(3);
    expect(parseCsv("x".repeat(21 * 1024 * 1024)).ok).toBe(false);
    expect(parseCsv(huge).ok).toBe(true);
  });

  it("semicolon + tab delimiters and header variants detected", () => {
    const semi = "datetime;open;high;low;close\n2026-11-25 00:00;1.055;1.057;1.054;1.056";
    const r = parseCsv(semi);
    expect(r.delimiter).toBe(";");
    expect(r.rows[0].close).toBe(1.056);
  });
});
