/**
 * Phase 17 — pure Forex Market Scanner unit tests.
 * No DB, no network, no mocks: only deterministic helpers under src/lib/scanner.
 */
import { describe, expect, it } from "vitest";

import {
  DEFAULT_RANKING_CONFIG,
  DEFAULT_SCORING_CONFIG,
  SCANNER_CONFIG_LIMITS,
  SCANNER_EXPIRY_MULTIPLIER,
  computeAnalytics,
  correlatedEvidenceGroups,
} from "@/lib/scanner";
import {
  alertDedupeKey,
  buildTradePlan,
  candidateDedupeKey,
  concentrationGroup,
  decideLifecycle,
  evaluationDedupeKey,
  expiryFor,
  isExpired,
  normalizeProfiles,
  normalizeSymbol,
  normalizeTimeframes,
  rankCandidates,
  scoreEvaluation,
  sessionAllowed,
  sessionAt,
  setupIdentityOf,
  stableHash,
  validateScannerConfigInput,
  validateWatchlistInstruments,
  type ScannerAnalyticsRow,
  type ScannerCandidateSnapshot,
  type ScannerEvidence,
  type ScannerEvidenceCategory,
  type ScannerEvaluationInput,
  type ScannerRankingConfig,
  type ScannerScoringConfig,
} from "@/lib/scanner";

// ─── Shared fixtures ──────────────────────────────────────────────────────────

const NOW = new Date("2026-10-26T14:30:00.000Z"); // Monday

function evidence(
  category: ScannerEvidenceCategory,
  code: string,
  status: ScannerEvidence["status"],
  observedAt = "2026-10-26T13:00:00.000Z",
  weight?: number,
): ScannerEvidence {
  return {
    category,
    code,
    label: code,
    status,
    detail: "fixture evidence",
    weight,
    source: "unit-test",
    timeframe: "H4",
    observedAt,
  };
}

function config(overrides: Partial<ScannerScoringConfig> = {}): ScannerScoringConfig {
  return {
    ...DEFAULT_SCORING_CONFIG,
    weights: { ...DEFAULT_SCORING_CONFIG.weights },
    ...overrides,
  };
}

function identity() {
  return {
    symbol: "EURUSD",
    strategyId: "ICT",
    strategyVersion: "1.0.0",
    direction: "LONG" as const,
    timeframe: "H4",
    setupKind: "MSS_RETEST",
    anchorTime: Date.parse("2026-10-26T10:00:00.000Z"),
  };
}

function evaluation(overrides: Partial<ScannerEvaluationInput> = {}): ScannerEvaluationInput {
  return {
    symbol: "EURUSD",
    evaluatedAt: "2026-10-26T14:00:00.000Z",
    timezone: "UTC",
    session: "LONDON_NEW_YORK_OVERLAP",
    timeframes: ["H4", "H1", "M15"],
    strategy: {
      strategyId: "ICT",
      strategyVersion: "1.0.0",
      profile: "ICT",
      passed: true,
      requiredConditionsPassed: 1,
      requiredConditionsFailed: 0,
      conditionResults: [
        {
          id: "MSS",
          scope: "STRUCTURE",
          result: "PASS",
          text: "MSS confirmed",
          required: true,
        },
      ],
      explanation: "fixture",
      definitionHash: "def-hash-1",
    },
    data: [
      {
        symbol: "EURUSD",
        timeframe: "H4",
        provider: "fixture",
        freshness: "FRESH",
        quality: "OK",
        completeCandle: true,
        stalenessWarning: null,
        newestCandleAt: "2026-10-26T12:00:00.000Z",
        candles: 120,
        usable: true,
      },
    ],
    evidence: [
      evidence("HTF_BIAS", "HTF_BULLISH", "PASS"),
      evidence("STRUCTURE", "MSS", "PASS"),
      evidence("LIQUIDITY", "SWEEP_EQH", "PASS"),
      evidence("ENTRY", "FVG_RETEST", "PASS"),
      evidence("RR", "RR_COMPUTED", "PASS"),
      evidence("SESSION", "SESSION_OPEN", "PASS"),
      evidence("VOLATILITY", "ATR_OK", "PASS"),
      evidence("CONFLUENCE", "CONFLUENCE_OK", "PASS"),
      evidence("STRATEGY", "STRATEGY_PASS", "PASS"),
    ],
    alignment: [
      { timeframe: "H4", analysis: "bullish", status: "SUPPORTIVE" },
      { timeframe: "H1", analysis: "confirming", status: "CONFIRMED" },
    ],
    news: {
      outcome: "ALLOW",
      blackoutStatus: "NONE",
      reasons: [],
      relevantEvents: [],
      dataStatus: "AVAILABLE",
    },
    risk: {
      outcome: "ALLOW",
      reasonCodes: [],
      warnings: [],
      violatedRules: [],
      accountId: null,
      assumptions: [],
    },
    plan: null,
    config: config(),
    identity: identity(),
    strategyRequiredConditionIds: ["MSS"],
    ...overrides,
  };
}

function candidate(overrides: Partial<ScannerCandidateSnapshot> = {}): ScannerCandidateSnapshot {
  return {
    id: "cand-1",
    symbol: "EURUSD",
    direction: "LONG",
    strategyId: "ICT",
    strategyVersion: "1.0.0",
    timeframe: "H4",
    status: "READY",
    score: 88,
    quality: "EXCELLENT",
    decision: "TRADE_CANDIDATE",
    dedupeKey: "candidate:abc",
    setupIdentity: "setup-abc",
    lastEvaluatedAt: "2026-10-26T14:00:00.000Z",
    riskStatus: "ALLOW",
    dataStatus: "USABLE",
    ...overrides,
  };
}

// ─── identity ─────────────────────────────────────────────────────────────────

describe("identity — stableHash", () => {
  it("is identical for the same value with different key order", () => {
    expect(stableHash({ a: 1, b: [2, 3] })).toBe(stableHash({ b: [2, 3], a: 1 }));
  });

  it("is stable across arrays, nested objects, dates, maps and sets", () => {
    const a = stableHash({ when: new Date("2026-01-01T00:00:00.000Z"), tags: new Set(["b", "a"]) });
    const b = stableHash({ tags: new Set(["a", "b"]), when: "2026-01-01T00:00:00.000Z" as never });
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    // Date and ISO string are deliberately distinct types.
    expect(a).not.toBe(b);
    expect(
      stableHash(
        new Map([
          ["b", 2],
          ["a", 1],
        ]),
      ),
    ).toBe(
      stableHash(
        new Map([
          ["a", 1],
          ["b", 2],
        ]),
      ),
    );
  });

  it("changes when any value changes and treats -0 as 0", () => {
    expect(stableHash({ n: 1 })).not.toBe(stableHash({ n: 2 }));
    expect(stableHash({ n: -0 })).toBe(stableHash({ n: 0 }));
  });
});

describe("identity — dedupe keys", () => {
  it("setupIdentityOf is case/order insensitive but anchor-sensitive", () => {
    const original = identity();
    const reordered = {
      anchorTime: original.anchorTime,
      setupKind: "mss_retest",
      timeframe: "h4",
      direction: "long" as "LONG",
      strategyVersion: "1.0.0",
      strategyId: "ict",
      symbol: "eurusd",
    };
    expect(setupIdentityOf(original)).toBe(setupIdentityOf(reordered));
    expect(candidateDedupeKey(original)).toBe(`candidate:${setupIdentityOf(original)}`);
    expect(candidateDedupeKey({ ...original, anchorTime: original.anchorTime + 1 })).not.toBe(
      candidateDedupeKey(original),
    );
    expect(candidateDedupeKey({ ...original, direction: "SHORT" })).not.toBe(
      candidateDedupeKey(original),
    );
  });

  it("evaluationDedupeKey ignores evidence order/config key order but not evaluatedAt", () => {
    const base = evaluation();
    const reordered = evaluation({
      evidence: [...base.evidence].reverse(),
      timeframes: ["M15", "H1", "H4"],
      config: { ...config(), weights: { ...DEFAULT_SCORING_CONFIG.weights } },
    });
    expect(evaluationDedupeKey(base)).toBe(evaluationDedupeKey(reordered));
    expect(evaluationDedupeKey(base)).not.toBe(
      evaluationDedupeKey(evaluation({ evaluatedAt: "2026-10-26T14:15:00.000Z" })),
    );
  });

  it("alertDedupeKey buckets by time and separates kinds/candidates", () => {
    const key = candidateDedupeKey(identity());
    const first = alertDedupeKey(
      "CANDIDATE_READY",
      key,
      300_000,
      Date.parse("2026-10-26T14:01:00Z"),
    );
    const sameBucket = alertDedupeKey(
      "CANDIDATE_READY",
      key,
      300_000,
      Date.parse("2026-10-26T14:04:59Z"),
    );
    const nextBucket = alertDedupeKey(
      "CANDIDATE_READY",
      key,
      300_000,
      Date.parse("2026-10-26T14:05:00Z"),
    );
    expect(first).toBe(sameBucket);
    expect(first).not.toBe(nextBucket);
    expect(first).not.toBe(
      alertDedupeKey("RISK_BLOCKED", key, 300_000, Date.parse("2026-10-26T14:01:00Z")),
    );
    expect(first).not.toBe(
      alertDedupeKey(
        "CANDIDATE_READY",
        "candidate:other",
        300_000,
        Date.parse("2026-10-26T14:01:00Z"),
      ),
    );
  });
});

// ─── filters ──────────────────────────────────────────────────────────────────

describe("filters — normalization", () => {
  it("normalizes symbols by trimming, uppercasing and stripping separators", () => {
    expect(normalizeSymbol(" eur/usd ")).toBe("EURUSD");
    expect(normalizeSymbol("xau-usd")).toBe("XAUUSD");
    expect(normalizeSymbol("us30")).toBe("US30");
    // Unsupported characters are preserved so validation rejects them.
    expect(normalizeSymbol("eur!usd")).toBe("EUR!USD");
  });

  it("normalizes timeframes to valid, unique, shortest-first order with the cap", () => {
    expect(normalizeTimeframes([" h4 ", "M5", "H4", "nope", "H1"])).toEqual(["M5", "H1", "H4"]);
    const many = ["M1", "M2", "M3", "M5", "M10", "M15", "M20", "H1"];
    expect(normalizeTimeframes(many)).toHaveLength(SCANNER_CONFIG_LIMITS.maxTimeframesPerScan);
  });

  it("normalizes profiles to canonical order with the cap", () => {
    expect(normalizeProfiles(["smc", "ICT", "SMC", "UNKNOWN"])).toEqual(["ICT", "SMC"]);
    expect(
      normalizeProfiles([
        "CUSTOM",
        "FVG_CONTINUATION",
        "LIQUIDITY_SWEEP",
        "RANGE_TRADING",
        "REVERSAL",
        "BREAKOUT",
      ]),
    ).toHaveLength(SCANNER_CONFIG_LIMITS.maxStrategiesPerInstrument);
  });
});

describe("filters — concentration groups", () => {
  it("groups majors, crosses, metals, indices and other products", () => {
    expect(concentrationGroup("EUR/USD")).toBe("USD_MAJORS");
    expect(concentrationGroup("USDJPY")).toBe("USD_MAJORS");
    expect(concentrationGroup("EURGBP")).toBe("CROSSES");
    expect(concentrationGroup("XAUUSD")).toBe("METALS");
    expect(concentrationGroup("US30")).toBe("INDICES");
    expect(concentrationGroup("USDTRY")).toBe("OTHER");
    expect(concentrationGroup("BTCUSD")).toBe("OTHER");
  });
});

describe("filters — sessions", () => {
  it("maps weekday local hours to the documented sessions", () => {
    expect(sessionAt(new Date("2026-10-26T05:00:00Z"), "UTC")).toBe("ASIA");
    expect(sessionAt(new Date("2026-10-26T09:00:00Z"), "UTC")).toBe("LONDON");
    expect(sessionAt(new Date("2026-10-26T12:59:00Z"), "UTC")).toBe("LONDON");
    expect(sessionAt(new Date("2026-10-26T13:00:00Z"), "UTC")).toBe("LONDON_NEW_YORK_OVERLAP");
    expect(sessionAt(new Date("2026-10-26T15:59:00Z"), "UTC")).toBe("LONDON_NEW_YORK_OVERLAP");
    expect(sessionAt(new Date("2026-10-26T18:00:00Z"), "UTC")).toBe("NEW_YORK");
    expect(sessionAt(new Date("2026-10-26T23:00:00Z"), "UTC")).toBe("ASIA");
  });

  it("uses the supplied IANA timezone and treats weekends as OFF_HOURS", () => {
    // 21:00 UTC Monday = 17:00 New York (EDT).
    expect(sessionAt(new Date("2026-10-26T21:00:00Z"), "America/New_York")).toBe("NEW_YORK");
    expect(sessionAt(new Date("2026-10-26T21:00:00Z"), "UTC")).toBe("ASIA");
    expect(sessionAt(new Date("2026-10-31T12:00:00Z"), "UTC")).toBe("OFF_HOURS");
    expect(sessionAt(new Date("2026-10-26T14:00:00Z"), "Invalid/Zone")).toBe(
      "LONDON_NEW_YORK_OVERLAP",
    );
  });

  it("supports ANY/ALL/CUSTOM/empty and explicit filters", () => {
    expect(sessionAllowed("ASIA", [])).toBe(true);
    expect(sessionAllowed("ASIA", ["ANY"])).toBe(true);
    expect(sessionAllowed("ASIA", ["all"])).toBe(true);
    expect(sessionAllowed("ASIA", ["CUSTOM"])).toBe(true);
    expect(sessionAllowed("ASIA", ["London", "Asia"])).toBe(true);
    expect(sessionAllowed("ASIA", ["LONDON"])).toBe(false);
    expect(sessionAllowed("OFF_HOURS", ["ASIA", "LONDON"])).toBe(false);
  });
});

describe("filters — validation", () => {
  it("validates and normalizes watchlist instruments", () => {
    expect(validateWatchlistInstruments(["eur/usd", "GBPUSD"])).toEqual({
      ok: true,
      symbols: ["EURUSD", "GBPUSD"],
    });
    expect(validateWatchlistInstruments([]).ok).toBe(false);
    expect(validateWatchlistInstruments(["EURUSD", "eur/usd"]).ok).toBe(false);
    expect(validateWatchlistInstruments(["EU"]).ok).toBe(false);
    expect(validateWatchlistInstruments(["EUR USD"]).ok).toBe(false);
    expect(
      validateWatchlistInstruments(
        Array.from(
          { length: SCANNER_CONFIG_LIMITS.maxInstrumentsPerWatchlist + 1 },
          (_, i) => `PAIR${i}`,
        ),
      ).ok,
    ).toBe(false);
  });

  it("validates config types, ranges and list limits", () => {
    expect(
      validateScannerConfigInput({
        enabled: false,
        scanIntervalMinutes: 15,
        minScore: 72,
        timeframes: [" h4 ", "M5", "H4"],
        strategyProfiles: ["ict", "smc", "ICT"],
        sessionFilters: ["london", "ANY"],
        scoreWeights: { HTF_BIAS: 10, STRUCTURE: 20 },
        extraFutureField: "kept",
      }),
    ).toMatchObject({
      ok: true,
      value: {
        timeframes: ["M5", "H4"],
        strategyProfiles: ["ICT", "SMC"],
        sessionFilters: ["LONDON", "ANY"],
        extraFutureField: "kept",
      },
    });
    expect(validateScannerConfigInput(null).ok).toBe(false);
    expect(validateScannerConfigInput({ scanIntervalMinutes: 1 }).ok).toBe(false);
    expect(validateScannerConfigInput({ timeframes: ["NOPE"] }).ok).toBe(false);
    expect(validateScannerConfigInput({ strategyProfiles: ["MADE_UP"] }).ok).toBe(false);
    expect(validateScannerConfigInput({ sessionFilters: ["MARS"] }).ok).toBe(false);
    expect(validateScannerConfigInput({ scoreWeights: { BOGUS: 12 } }).ok).toBe(false);
    expect(
      validateScannerConfigInput({
        timeframes: Array.from(
          { length: SCANNER_CONFIG_LIMITS.maxTimeframesPerScan + 1 },
          () => "M5",
        ),
      }).ok,
    ).toBe(false);
  });
});

// ─── scoring ──────────────────────────────────────────────────────────────────

describe("scoring — transparent evidence components", () => {
  it("produces a bounded 0..100 score, quality and one component per category", () => {
    const result = scoreEvaluation(evaluation());
    expect(result.score).toBeGreaterThanOrEqual(0);
    expect(result.score).toBeLessThanOrEqual(100);
    expect(result.score).toBeGreaterThanOrEqual(DEFAULT_SCORING_CONFIG.minScore);
    expect(result.decision).toBe("TRADE_CANDIDATE");
    expect(result.quality).toBe("EXCELLENT");
    expect(result.components).toHaveLength(12);
    for (const component of result.components) {
      expect(Math.abs(component.weighted)).toBeLessThanOrEqual(component.weight);
      expect(Math.abs(component.raw)).toBeLessThanOrEqual(component.weight);
    }
    expect(result.hardBlocks).toEqual([]);
  });

  it("counts PASS positively and FAIL negatively with deterministic components", () => {
    const passing = scoreEvaluation(evaluation());
    const failing = scoreEvaluation(
      evaluation({
        evidence: evaluation().evidence.map((item) =>
          item.category === "STRUCTURE" ? { ...item, status: "FAIL" } : item,
        ),
      }),
    );
    expect(failing.score).toBeLessThan(passing.score);
    const structure = failing.components.find((c) => c.category === "STRUCTURE");
    expect(structure?.status).toBe("FAIL");
    expect(structure?.weighted).toBeLessThan(0);
    expect(correlatedEvidenceGroups().MSS).toBe("STRUCTURE_CONFIRMATION");
  });

  it("is deterministic under evidence reordering and repeated calls", () => {
    const base = evaluation();
    const shuffled = evaluation({ evidence: [...base.evidence].reverse() });
    expect(scoreEvaluation(shuffled)).toEqual(scoreEvaluation(base));
  });
});

describe("scoring — correlated evidence de-duplication", () => {
  it("counts correlated PASS codes once and reports excluded duplicates", () => {
    const base = evaluation();
    const withDuplicates = evaluation({
      evidence: [
        ...base.evidence,
        evidence("STRUCTURE", "BOS", "PASS", "2026-10-26T13:10:00Z"),
        evidence("STRUCTURE", "HH", "PASS", "2026-10-26T13:20:00Z"),
      ],
    });
    const result = scoreEvaluation(withDuplicates);
    expect(result.countedEvidenceCodes).toContain("MSS");
    expect(result.excludedDuplicateCodes).toEqual(["BOS", "HH"]);
    expect(result.score).toBe(scoreEvaluation(base).score);
  });

  it("does not hide a conflicting FAIL behind a correlated PASS", () => {
    const result = scoreEvaluation(
      evaluation({
        evidence: [
          ...evaluation().evidence,
          evidence("STRUCTURE", "BOS", "FAIL", "2026-10-26T13:30:00Z"),
        ],
      }),
    );
    expect(result.countedEvidenceCodes).toContain("BOS");
    expect(result.components.find((c) => c.category === "STRUCTURE")?.status).toBe("FAIL");
  });

  it("de-duplicates liquidity sweeps and FVG/OB entry confirmations", () => {
    const groups = correlatedEvidenceGroups();
    expect(groups.EQH).toBe(groups.LIQUIDITY_SWEEP);
    expect(groups.FVG).toBe(groups.ORDER_BLOCK_RETEST);
    const result = scoreEvaluation(
      evaluation({
        evidence: [
          ...evaluation().evidence,
          evidence("LIQUIDITY", "EQH", "PASS", "2026-10-26T13:40:00Z"),
          evidence("LIQUIDITY", "LIQUIDITY_SWEEP", "PASS", "2026-10-26T13:41:00Z"),
          evidence("ENTRY", "OB_RETEST", "PASS", "2026-10-26T13:42:00Z"),
        ],
      }),
    );
    expect(result.excludedDuplicateCodes).toContain("LIQUIDITY_SWEEP");
    expect(result.excludedDuplicateCodes).toContain("OB_RETEST");
  });
});

describe("scoring — hard gates and downgrades", () => {
  it("blocks unusable data before anything else", () => {
    const result = scoreEvaluation(
      evaluation({
        data: [
          {
            ...evaluation().data[0],
            usable: false,
            freshness: "STALE",
            stalenessWarning: "no candles since 09:00",
          },
        ],
      }),
    );
    expect(result.decision).toBe("INSUFFICIENT_DATA");
    expect(result.quality).toBe("INSUFFICIENT_DATA");
    expect(result.hardBlocks.some((block) => block.startsWith("DATA_UNUSABLE"))).toBe(true);
    expect(result.decision).not.toBe("TRADE_CANDIDATE");
  });

  it("escalates to BLOCKED when news blocks even with bad data", () => {
    const result = scoreEvaluation(
      evaluation({
        data: [{ ...evaluation().data[0], usable: false }],
        news: {
          outcome: "BLOCK",
          blackoutStatus: "ACTIVE",
          reasons: [{ code: "CPI", message: "blackout" }],
          relevantEvents: [],
          dataStatus: "AVAILABLE",
        },
      }),
    );
    expect(result.decision).toBe("BLOCKED");
    expect(result.hardBlocks).toContain("NEWS_BLOCK");
    expect(result.quality).toBe("INSUFFICIENT_DATA");
  });

  it("treats missing news per config and never promotes it", () => {
    const missingNews = {
      outcome: "INSUFFICIENT_DATA" as const,
      blackoutStatus: "UNAVAILABLE" as const,
      reasons: [],
      relevantEvents: [],
      dataStatus: "UNAVAILABLE" as const,
    };
    expect(scoreEvaluation(evaluation({ news: missingNews })).decision).toBe("BLOCKED");
    expect(
      scoreEvaluation(
        evaluation({
          news: missingNews,
          config: config({ treatMissingNewsAsBlock: false }),
        }),
      ).decision,
    ).toBe("INSUFFICIENT_DATA");
  });

  it("blocks on risk BLOCK and downgrades on risk INSUFFICIENT_DATA", () => {
    const input = evaluation();
    const blocked = scoreEvaluation(
      evaluation({
        risk: {
          ...input.risk,
          outcome: "BLOCK",
          violatedRules: [{ code: "DAILY_LOSS", message: "limit hit", action: "BLOCK" }],
        },
      }),
    );
    expect(blocked.decision).toBe("BLOCKED");
    expect(blocked.hardBlocks).toContain("RISK_BLOCK");
    expect(blocked.conflicts).toContain("RISK:DAILY_LOSS");

    const missing = scoreEvaluation(
      evaluation({ risk: { ...input.risk, outcome: "INSUFFICIENT_DATA" } }),
    );
    expect(missing.decision).toBe("INSUFFICIENT_DATA");
    expect(missing.hardBlocks).toContain("RISK_DATA_MISSING");
  });

  it("downgrades for failed/missing strategy conditions, HTF and structure", () => {
    const base = evaluation();
    const failed = scoreEvaluation(
      evaluation({
        strategy: {
          ...base.strategy,
          passed: false,
          conditionResults: [{ ...base.strategy.conditionResults[0], result: "FAIL" }],
        },
      }),
    );
    expect(failed.decision).toBe("NO_TRADE");
    expect(failed.hardBlocks.some((h) => h.startsWith("REQUIRED_STRATEGY_CONDITIONS_FAILED"))).toBe(
      true,
    );

    const noHtf = scoreEvaluation(evaluation({ alignment: [] }));
    expect(noHtf.decision).toBe("WATCH");
    expect(noHtf.missing).toContain("HTF_ALIGNMENT");
    expect(noHtf.hardBlocks).toContain("HTF_ALIGNMENT_REQUIRED");

    const noStructure = scoreEvaluation(
      evaluation({ evidence: base.evidence.filter((item) => item.category !== "STRUCTURE") }),
    );
    expect(noStructure.decision).toBe("WATCH");
    expect(noStructure.missing).toContain("STRUCTURE_CONFIRMATION");
    expect(noStructure.hardBlocks).toContain("STRUCTURE_CONFIRMATION_REQUIRED");
  });

  it("downgrades warnings and low score but never fabricates a candidate", () => {
    const warned = scoreEvaluation(
      evaluation({
        risk: { ...evaluation().risk, outcome: "ALLOW_WITH_WARNING" },
      }),
    );
    expect(warned.decision).toBe("TRADE_CANDIDATE_WITH_WARNINGS");

    const low = scoreEvaluation(
      evaluation({
        evidence: evaluation().evidence.filter((item) => item.category === "STRUCTURE"),
        config: config({ requireStructureConfirmation: false, requireHtfAlignment: false }),
      }),
    );
    expect(low.score).toBeLessThan(DEFAULT_SCORING_CONFIG.minScore);
    expect(["WATCH", "NO_TRADE"]).toContain(low.decision);
    expect(low.hardBlocks.some((h) => h.startsWith("SCORE_BELOW_MINIMUM"))).toBe(true);
  });
});

// ─── ranking ──────────────────────────────────────────────────────────────────

describe("ranking", () => {
  const rankingConfig: ScannerRankingConfig = {
    ...DEFAULT_RANKING_CONFIG,
    weights: { STRUCTURE: 2, ENTRY: 1, RISK: 9 },
    correlationGroupBonusPenalty: 8,
    maxConcentrationPerGroup: 3,
  };

  it("ranks only eligible trade candidates and starts at rank 1", () => {
    const ranked = rankCandidates(
      [
        candidate(),
        candidate({ id: "cand-blocked", decision: "BLOCKED" }),
        candidate({ id: "cand-watch", decision: "WATCH" }),
        candidate({ id: "cand-risk", riskStatus: "BLOCK" }),
        candidate({ id: "cand-stale", dataStatus: "STALE" }),
      ],
      rankingConfig,
    );
    expect(ranked).toHaveLength(1);
    expect(ranked[0]).toMatchObject({ id: "cand-1", rank: 1, score: 88 });
  });

  it("adds small bounded category bonuses and sorts stably by id on ties", () => {
    const ranked = rankCandidates(
      [
        candidate({ id: "b", score: 80 }),
        candidate({ id: "a", score: 80 }),
        candidate({ id: "top", score: 90 }),
      ],
      { ...rankingConfig, correlationGroupBonusPenalty: 0 },
    );
    expect(ranked.map((row) => row.id)).toEqual(["top", "a", "b"]);
    // Snapshot-derived bonuses: ENTRY 1 + RISK 9 (capped at 5) = 6.
    expect(ranked[2].rankScore).toBe(86);
    expect(ranked[0].rank).toBe(1);
  });

  it("penalizes extra candidates in an over-concentrated group", () => {
    const group = [
      candidate({ id: "a", symbol: "EURUSD", score: 90 }),
      candidate({ id: "b", symbol: "EUR/USD", score: 85 }),
      candidate({ id: "c", symbol: "GBPUSD", score: 80 }),
      candidate({ id: "d", symbol: "AUDUSD", score: 75 }),
    ];
    const ranked = rankCandidates(group, rankingConfig);
    expect(ranked).toHaveLength(4);
    expect(ranked.every((row) => row.concentrationGroup === "USD_MAJORS")).toBe(true);
    expect(ranked.every((row) => row.concentrationWarning)).toBe(true);
    // 'd' is the fourth USD major in preliminary order: full bonus minus 8.
    expect(ranked.find((row) => row.id === "d")?.rankScore).toBe(75 + 6 - 8);
    expect(ranked.find((row) => row.id === "d")?.conflicts).toContain("CONCENTRATION_PENALTY");
    expect(ranked.every((row, index) => row.rank === index + 1)).toBe(true);
  });
});

// ─── lifecycle ────────────────────────────────────────────────────────────────

describe("lifecycle — expiry", () => {
  it("uses the slowest timeframe and the expiry multiplier", () => {
    const expires = expiryFor(["M5", "H4", "H1"], NOW);
    expect(expires.getTime()).toBe(NOW.getTime() + 240 * 60_000 * SCANNER_EXPIRY_MULTIPLIER);
    expect(expiryFor([], NOW).getTime()).toBe(
      NOW.getTime() + 5 * 60_000 * SCANNER_EXPIRY_MULTIPLIER,
    );
  });

  it("treats missing/invalid expiry as expired and the boundary as expired", () => {
    const expiresAt = expiryFor(["H4"], NOW).toISOString();
    expect(isExpired({ expiresAt, lastEvaluatedAt: NOW.toISOString() }, NOW)).toBe(false);
    expect(
      isExpired({ expiresAt, lastEvaluatedAt: NOW.toISOString() }, new Date(Date.parse(expiresAt))),
    ).toBe(true);
    expect(isExpired({ expiresAt: null, lastEvaluatedAt: null }, NOW)).toBe(true);
  });
});

describe("lifecycle — transitions", () => {
  const base = {
    decision: "TRADE_CANDIDATE" as const,
    quality: "EXCELLENT" as const,
    riskStatus: "ALLOW",
    newsStatus: "ALLOW",
    dataStatus: "USABLE",
    confirmationPending: false,
    pinned: false,
    dismissed: false,
    expired: false,
    invalidated: false,
    now: NOW,
  };

  it("promotes fully confirmed candidates to READY", () => {
    expect(decideLifecycle(base)).toMatchObject({ status: "READY", events: ["ENTRY_CONFIRMED"] });
  });

  it("applies dismissal, invalidation and expiry ahead of all other states", () => {
    expect(
      decideLifecycle({ ...base, dismissed: true, invalidated: true, expired: true }).status,
    ).toBe("DISMISSED");
    expect(decideLifecycle({ ...base, invalidated: true, expired: true }).status).toBe(
      "INVALIDATED",
    );
    expect(decideLifecycle({ ...base, expired: true }).status).toBe("EXPIRED");
  });

  it("never promotes blocked or insufficient-data candidates", () => {
    const blocked = decideLifecycle({ ...base, decision: "BLOCKED", riskStatus: "BLOCK" });
    expect(blocked.status).toBe("BLOCKED");
    expect(blocked.events).toContain("RISK_BLOCKED");

    const newsBlocked = decideLifecycle({ ...base, newsStatus: "BLOCK" });
    expect(newsBlocked.status).toBe("BLOCKED");
    expect(newsBlocked.events).toContain("NEWS_BLOCKED");

    const insufficient = decideLifecycle({
      ...base,
      decision: "INSUFFICIENT_DATA",
      quality: "INSUFFICIENT_DATA",
    });
    expect(insufficient.status).toBe("INSUFFICIENT_DATA");
    expect(insufficient.status).not.toBe("READY");
  });

  it("handles stale data, waiting, pinned, alerted and viewed priorities", () => {
    expect(decideLifecycle({ ...base, dataStatus: "STALE" })).toMatchObject({
      status: "INSUFFICIENT_DATA",
      events: ["DATA_STALE"],
    });
    expect(decideLifecycle({ ...base, confirmationPending: true }).status).toBe(
      "WAITING_FOR_CONFIRMATION",
    );
    expect(decideLifecycle({ ...base, decision: "WATCH", pinned: true }).status).toBe(
      "WAITING_FOR_CONFIRMATION",
    );
    expect(decideLifecycle({ ...base, pinned: true, alerted: true }).status).toBe("PINNED");
    expect(decideLifecycle({ ...base, alerted: true, viewed: true }).status).toBe("ALERTED");
    expect(decideLifecycle({ ...base, viewed: true }).status).toBe("VIEWED");
  });

  it("records data recovery when a previously blocked setup becomes ready", () => {
    const recovered = decideLifecycle({ ...base, status: "BLOCKED" });
    expect(recovered.status).toBe("READY");
    expect(recovered.events).toEqual(["DATA_RECOVERED", "ENTRY_CONFIRMED"]);
  });
});

// ─── plan ─────────────────────────────────────────────────────────────────────

describe("plan", () => {
  it("builds a LONG plan from supplied geometry with deterministic RR", () => {
    const plan = buildTradePlan({
      direction: "LONG",
      entryZone: { low: 1.1, high: 1.12 },
      stopLoss: 1.08,
      takeProfits: [1.2, 1.16],
      riskPercent: "1",
      assumptions: ["custom assumption"],
    });
    expect(plan).not.toBeNull();
    expect(plan?.entryZone).toEqual({ low: 1.1, high: 1.12 });
    expect(plan?.takeProfits).toEqual([1.16, 1.2]);
    expect(plan?.stopLoss).toBe(1.08);
    expect(plan?.entryTrigger).toContain("bullish");
    // midpoint 1.11, risk 0.03, nearest TP 1.16 → 0.05/0.03 = 1.67
    expect(plan?.rr).toBe(1.67);
    expect(plan?.positionSizeEstimate).toBeNull();
    expect(plan?.riskPercent).toBe("1");
    expect(plan?.assumptions).toContain("custom assumption");
    expect(plan?.assumptions.some((text) => text.includes("Position size is not calculated"))).toBe(
      true,
    );
  });

  it("builds a SHORT plan with descending targets", () => {
    const plan = buildTradePlan({
      direction: "SHORT",
      entryZone: { low: 1.25, high: 1.27 },
      stopLoss: 1.3,
      takeProfits: [1.18, 1.22],
    });
    expect(plan?.takeProfits).toEqual([1.22, 1.18]);
    expect(plan?.entryTrigger).toContain("bearish");
    expect(plan?.rr).toBeGreaterThan(0);
  });

  it("returns null rather than inventing levels for incomplete geometry", () => {
    expect(
      buildTradePlan({ direction: "LONG", entryZone: null, stopLoss: 1, takeProfits: [2] }),
    ).toBeNull();
    expect(
      buildTradePlan({
        direction: "LONG",
        entryZone: { low: 1.2, high: 1.1 },
        stopLoss: 1,
        takeProfits: [2],
      }),
    ).toBeNull();
    expect(
      buildTradePlan({
        direction: "LONG",
        entryZone: { low: 1.1, high: 1.2 },
        stopLoss: null,
        takeProfits: [2],
      }),
    ).toBeNull();
    expect(
      buildTradePlan({
        direction: "LONG",
        entryZone: { low: 1.1, high: 1.2 },
        stopLoss: 1.15,
        takeProfits: [2],
      }),
    ).toBeNull();
    expect(
      buildTradePlan({
        direction: "SHORT",
        entryZone: { low: 1.1, high: 1.2 },
        stopLoss: 1,
        takeProfits: [0.9],
      }),
    ).toBeNull();
    expect(
      buildTradePlan({
        direction: "LONG",
        entryZone: { low: 1.1, high: 1.2 },
        stopLoss: 1,
        takeProfits: [],
      }),
    ).toBeNull();
    expect(
      buildTradePlan({
        direction: "LONG",
        entryZone: { low: Number.NaN, high: 1.2 },
        stopLoss: 1,
        takeProfits: [2],
      }),
    ).toBeNull();
  });
});

// ─── analytics ────────────────────────────────────────────────────────────────

describe("analytics", () => {
  const rows: ScannerAnalyticsRow[] = [
    {
      symbol: "EURUSD",
      direction: "LONG",
      status: "READY",
      decision: "TRADE_CANDIDATE",
      quality: "EXCELLENT",
      score: 90,
      riskStatus: "ALLOW",
      createdAt: "2026-10-26T10:00:00.000Z",
      evaluatedAt: "2026-10-26T09:59:00.000Z",
    },
    {
      symbol: "EURUSD",
      direction: "SHORT",
      status: "BLOCKED",
      decision: "BLOCKED",
      quality: "INVALID",
      score: 20,
      riskStatus: "BLOCK",
      createdAt: "2026-10-26T12:00:00.000Z",
      evaluatedAt: "2026-10-26T12:00:30.000Z",
    },
    {
      symbol: "GBPUSD",
      direction: "LONG",
      status: "INSUFFICIENT_DATA",
      decision: "INSUFFICIENT_DATA",
      quality: "INSUFFICIENT_DATA",
      score: 0,
      riskStatus: "INSUFFICIENT_DATA",
      createdAt: "2026-10-27T01:00:00.000Z",
      evaluatedAt: "2026-10-27T01:05:00.000Z",
    },
  ];

  it("counts decisions, qualities, directions and per-symbol averages deterministically", () => {
    const result = computeAnalytics(rows, 3);
    expect(result.totalCandidates).toBe(3);
    expect(result.byDecision).toEqual({
      BLOCKED: 1,
      INSUFFICIENT_DATA: 1,
      TRADE_CANDIDATE: 1,
    });
    expect(result.byQuality.EXCELLENT).toBe(1);
    expect(result.byDirection.LONG).toBe(2);
    expect(result.bySymbol).toEqual([
      { symbol: "EURUSD", count: 2, averageScore: 55 },
      { symbol: "GBPUSD", count: 1, averageScore: 0 },
    ]);
    expect(result.alertsSent).toBe(3);
  });

  it("buckets by UTC day, counts integrity warnings and checks lookahead skew", () => {
    const result = computeAnalytics(rows);
    expect(result.daily).toEqual([
      { date: "2026-10-26", detected: 2, ready: 1, blocked: 1 },
      { date: "2026-10-27", detected: 1, ready: 0, blocked: 0 },
    ]);
    expect(result.dataIntegrityWarnings).toBe(2);
    // row 2 is within the documented 60s tolerance; row 3 exceeds it.
    expect(result.lookaheadChecksPassed).toBe(2);
    expect(computeAnalytics([], -5).alertsSent).toBe(0);
  });

  it("is independent of row order and empty input is well-formed", () => {
    expect(computeAnalytics([...rows].reverse(), 7)).toEqual(computeAnalytics(rows, 7));
    expect(computeAnalytics([])).toMatchObject({
      totalCandidates: 0,
      byDecision: {},
      byQuality: {},
      bySymbol: [],
      byDirection: {},
      daily: [],
      alertsSent: 0,
      dataIntegrityWarnings: 0,
      lookaheadChecksPassed: 0,
    });
  });
});
