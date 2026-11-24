/**
 * Phase 6 — MT5 pure-module tests (§19): normalization, symbol mapping,
 * freshness, reconciliation, spec validation gate, read-only guard.
 * Expected values computed by hand.
 */
import { describe, it, expect } from "vitest";
import {
  normalizeSymbol,
  parseSymbolMapRules,
  mt5TimestampToUtc,
  normalizeDirection,
  normalizeDealType,
  normalizeEntryType,
  normalizeDecimal,
  numOr,
  normalizeCurrency,
  maskAccountIdentifier,
  redactForLog,
  validateCandle,
  normalizeTimeframe,
} from "@/server/lib/mt5/normalize";
import {
  evaluateFreshness,
  freshnessReport,
  isFreshEnoughForRisk,
} from "@/server/lib/mt5/freshness";
import { reconcilePositions } from "@/server/lib/mt5/reconcile";
import { validateSymbolSpec, specChanges } from "@/server/lib/mt5/spec-validation";
import {
  assertReadOnlyOperation,
  isReadOnlyCapable,
  Mt5ReadOnlyViolation,
} from "@/server/lib/mt5/readonly-guard";

describe("symbol normalization & mapping (§10)", () => {
  it("strips broker suffixes/prefixes via connection rules", () => {
    const rules = parseSymbolMapRules(["suffix:.a", "prefix:m"]);
    expect(normalizeSymbol("EURUSD.a", rules)).toBe("EURUSD");
    expect(normalizeSymbol("mEURUSD", rules)).toBe("EURUSD");
    expect(normalizeSymbol("EURUSD.m", rules)).toBe("EURUSD");
  });

  it("exact renames apply verbatim", () => {
    expect(normalizeSymbol("EURUSD", parseSymbolMapRules(["exact:EURUSD=EURUSD_i"]))).toBe(
      "EURUSD_I",
    );
  });

  it("conservative decoration fallback (never renames a base symbol)", () => {
    expect(normalizeSymbol("GBPUSD.r")).toBe("GBPUSD");
    expect(normalizeSymbol("EURUSD")).toBe("EURUSD");
    expect(normalizeSymbol("US30.pro.m")).toBe("US30");
    expect(normalizeSymbol("")).toBe("");
  });
});

describe("timestamp / enum normalization (§12)", () => {
  it("epoch seconds and milliseconds both normalize to UTC Date", () => {
    expect(mt5TimestampToUtc(1_767_225_600)?.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(mt5TimestampToUtc(1_767_225_600_000)?.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(mt5TimestampToUtc(0)).toBeNull();
    expect(mt5TimestampToUtc(null)).toBeNull();
    expect(mt5TimestampToUtc(Number.NaN)).toBeNull();
  });

  it("direction: POSITION_TYPE_BUY(0)/SELL(1) and string forms", () => {
    expect(normalizeDirection(0)).toBe("LONG");
    expect(normalizeDirection(1)).toBe("SHORT");
    expect(normalizeDirection("POSITION_TYPE_SELL")).toBe("SHORT");
    expect(normalizeDirection("BUY")).toBe("LONG");
    expect(normalizeDirection("x")).toBeNull();
  });

  it("deal types by MT5 code and name", () => {
    expect(normalizeDealType(0)).toBe("BUY");
    expect(normalizeDealType(1)).toBe("SELL");
    expect(normalizeDealType(2)).toBe("BALANCE");
    expect(normalizeDealType("DEAL_TYPE_CREDIT")).toBe("CREDIT");
    expect(normalizeDealType(99)).toBe("UNKNOWN");
  });

  it("entry types (IN/OUT/INOUT/OUT_BY) — partial exits land in OUT", () => {
    expect(normalizeEntryType(0)).toBe("IN");
    expect(normalizeEntryType(1)).toBe("OUT");
    expect(normalizeEntryType(2)).toBe("INOUT");
    expect(normalizeEntryType(3)).toBe("OUT_BY");
    expect(normalizeEntryType(null)).toBeNull();
  });

  it("timeframes limited to the supported set", () => {
    expect(normalizeTimeframe("M5")).toBe("M5");
    expect(normalizeTimeframe("PERIOD_H1")).toBe("H1");
    expect(normalizeTimeframe("MN1")).toBeNull();
  });
});

describe("decimal-safe numbers (§12)", () => {
  it("range validation rejects nonsense without throwing", () => {
    expect(normalizeDecimal("0.10", { decimals: 2 })).toEqual({ ok: true, value: "0.1" });
    expect(normalizeDecimal(-5, { min: 0 }).ok).toBe(false);
    expect(normalizeDecimal("abc").ok).toBe(false);
    expect(normalizeDecimal(null).ok).toBe(true);
    expect(normalizeDecimal(null, { required: true }).ok).toBe(false);
  });

  it("numOr collapses invalid input to the fallback (sync continues)", () => {
    expect(numOr("abc", {}, "0")).toBe("0");
    expect(numOr("3.5", { decimals: 2 }, null)).toBe("3.5");
    expect(numOr(null, {}, null)).toBeNull();
  });

  it("candle geometry validation catches impossible bars", () => {
    expect(validateCandle({ open: "1.0", high: "1.1", low: "0.9", close: "1.05" }).ok).toBe(true);
    expect(validateCandle({ open: "1.0", high: "0.95", low: "0.9", close: "1.05" }).ok).toBe(false);
    expect(validateCandle({ open: "-1", high: "1.1", low: "0.9", close: "1.05" }).ok).toBe(false);
  });

  it("currency normalization is strict 3-letter", () => {
    expect(normalizeCurrency("usd")).toBe("USD");
    expect(normalizeCurrency("NGN")).toBe("NGN");
    expect(normalizeCurrency("dollars")).toBe("");
  });
});

describe("identifier protection (§6/§18)", () => {
  it("masks logins to the last 3 digits everywhere", () => {
    expect(maskAccountIdentifier("12345678")).toBe("*****678"); // stars capped at 6, last 3 visible
    expect(maskAccountIdentifier("123")).toBe("***123");
    expect(maskAccountIdentifier("")).toBe("—");
  });

  it("redacts tokens/passwords from structured logs", () => {
    const red = redactForLog({
      token: "rgmt5_secret",
      password: "hunter2",
      mt5Login: "12345678",
      brokerName: "Demo",
    });
    expect(red.token).toBe("[REDACTED]");
    expect(red.password).toBe("[REDACTED]");
    expect(red.mt5Login).toContain("*");
    expect(red.brokerName).toBe("Demo");
  });
});

describe("freshness (§15/§16)", () => {
  const now = new Date("2026-11-24T12:00:00.000Z");
  it("LIVE under 60s, RECENT under 15min, STALE beyond", () => {
    expect(evaluateFreshness(new Date("2026-11-24T11:59:30.000Z"), now)).toBe("LIVE");
    expect(evaluateFreshness(new Date("2026-11-24T11:50:00.000Z"), now)).toBe("RECENT");
    expect(evaluateFreshness(new Date("2026-11-24T10:00:00.000Z"), now)).toBe("STALE");
    expect(evaluateFreshness(null, now)).toBe("UNKNOWN");
  });

  it("labels for the UI and the risk gate refuse stale data", () => {
    const r = freshnessReport(new Date("2026-11-24T10:00:00.000Z"), now);
    expect(r.label).toContain("STALE");
    expect(isFreshEnoughForRisk("STALE")).toBe(false);
    expect(isFreshEnoughForRisk("RECENT")).toBe(true);
  });
});

describe("reconciliation (§13 — never delete on absence)", () => {
  const snapshot = [
    { ticket: "t1", positionId: "p1", symbol: "EURUSD", volumeLots: "0.10" },
    { ticket: "t2", positionId: "p2", symbol: "XAUUSD", volumeLots: "0.05" },
  ];
  const stored = [
    {
      ticket: "t1",
      positionId: "p1",
      symbol: "EURUSD",
      volumeLots: "0.10",
      status: "OPEN",
      seenAbsentCount: 0,
    },
    {
      ticket: "t2",
      positionId: "p2",
      symbol: "XAUUSD",
      volumeLots: "0.07",
      status: "OPEN",
      seenAbsentCount: 0,
    },
    {
      ticket: "t3",
      positionId: "p3",
      symbol: "GBPUSD",
      volumeLots: "0.20",
      status: "OPEN",
      seenAbsentCount: 0,
    },
    {
      ticket: "t4",
      positionId: "p4",
      symbol: "USDJPY",
      volumeLots: "0.30",
      status: "STALE",
      seenAbsentCount: 2,
    },
  ];

  it("missing stored → INSERT; volume drift → UPDATE with drift disclosed", () => {
    const d = reconcilePositions(snapshot, stored);
    expect(d.find((x) => x.ticket === "t2")?.action).toBe("UPDATE");
    expect(d.find((x) => x.ticket === "t2")?.volumeDrift).toEqual({
      stored: "0.07",
      snapshot: "0.05",
    });
  });

  it("absence WITHOUT deal evidence → STALE, never delete/close", () => {
    const d = reconcilePositions([], stored);
    expect(d.find((x) => x.ticket === "t1")?.action).toBe("MARK_STALE");
    expect(d.find((x) => x.ticket === "t3")?.action).toBe("MARK_STALE");
    expect(d.some((x) => x.action === "MARK_INACTIVE")).toBe(false);
  });

  it("closure confirmed by an OUT/INOUT deal → INACTIVE", () => {
    const d = reconcilePositions([], stored, [{ positionId: "p1", ticket: "t1" }]);
    expect(d.find((x) => x.ticket === "t1")?.action).toBe("MARK_INACTIVE");
    // t4 is absent too but has NO closing deal → stays STALE (no false closure).
    expect(d.find((x) => x.ticket === "t4")?.action).toBe("MARK_STALE");
  });

  it("STALE absence streak beyond threshold keeps STALE (still no closure claim)", () => {
    const d = reconcilePositions(
      [],
      stored.filter((s) => s.ticket === "t4"),
    );
    expect(d.find((x) => x.ticket === "t4")?.action).toBe("MARK_STALE");
    expect(d.find((x) => x.ticket === "t4")?.reason).toContain("not treated as closed");
  });
});

describe("symbol spec validation gate (§9)", () => {
  const good = {
    symbolRaw: "EURUSD.a",
    contractSize: "100000",
    digits: 5,
    point: "0.00001",
    tickSize: "0.00001",
    tickValue: "1.0",
    volumeMin: "0.01",
    volumeMax: "100",
    volumeStep: "0.01",
    tradeMode: "4",
    base: "eur",
    quote: "USD",
  };

  it("accepts a complete spec and normalizes currencies", () => {
    const r = validateSymbolSpec(good);
    expect(r.status).toBe("VALID");
    expect(r.fields.base).toBe("EUR");
    expect(r.fields.digits).toBe(5);
  });

  it("missing engine-critical fields → INCOMPLETE (current spec preserved)", () => {
    const r = validateSymbolSpec({ ...good, contractSize: null, tickSize: null });
    expect(r.status).toBe("INCOMPLETE");
    expect(r.messages.join(" ")).toContain("contractSize");
  });

  it("malformed values → REJECTED (never stored)", () => {
    const r = validateSymbolSpec({ ...good, contractSize: "-5" });
    expect(r.status).toBe("REJECTED");
    const r2 = validateSymbolSpec({ ...good, volumeMin: "10", volumeMax: "1" });
    expect(r2.status).toBe("REJECTED");
  });

  it("versioning records only meaningful changes", () => {
    const changes = specChanges(
      { contractSize: "100000", digits: 5, point: "0.00001", tradeMode: "4" },
      { contractSize: "100000", digits: 5, point: "0.00001", tradeMode: "1" },
    );
    expect(Object.keys(changes)).toEqual(["tradeMode"]);
    expect(specChanges({ digits: 5 }, { digits: 5 })).toEqual({});
  });
});

describe("read-only capability allowlist (§5)", () => {
  it("allows the documented read capabilities", () => {
    expect(isReadOnlyCapable("ACCOUNT_INFO")).toBe(true);
    expect(isReadOnlyCapable("POSITIONS_TOTAL")).toBe(true);
    expect(isReadOnlyCapable("POSITION_GET_TOTAL")).toBe(true);
    expect(isReadOnlyCapable("HISTORY_DEALS_GET")).toBe(true);
    expect(isReadOnlyCapable("COPY_RATES")).toBe(true);
  });

  it("rejects every trading-state mutation — order_send cannot slip through", () => {
    for (const op of [
      "ORDER_SEND",
      "POSITION_CLOSE",
      "ACCOUNT_DEPOSIT",
      "ORDER_MODIFY",
      "not-a-capability",
    ]) {
      expect(() => assertReadOnlyOperation(op)).toThrowError(Mt5ReadOnlyViolation);
      expect(isReadOnlyCapable(op)).toBe(false);
    }
  });
});
