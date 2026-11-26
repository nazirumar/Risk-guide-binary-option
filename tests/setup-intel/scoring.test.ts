/**
 * Phase 9 — Scoring engine unit tests (spec §13: scoring, profiles, data
 * quality, determinism). All pure — no DB.
 */
import { describe, it, expect } from "vitest";
import { computeSetupScore, computeRewardRatio } from "@/lib/setup-intel/scoring";
import { assessDataQuality } from "@/lib/setup-intel/data-quality";
import {
  setupProfileSchema,
  setupProfileWeightsSchema,
  setupProfileConfigSchema,
  DEFAULT_PROFILES,
} from "@/lib/setup-intel/profiles";
import { SETUP_CATEGORIES } from "@/lib/setup-intel/types";
import type { SetupEvaluationInput } from "@/lib/setup-intel/types";
import type { RiskEngineSummary, NewsEngineSummary } from "@/lib/setup-intel/analyzers";

const NOW = new Date("2026-12-01T12:00:00.000Z");
const USER = {
  source: "USER" as const,
  capturedAt: "2026-12-01T11:50:00.000Z",
  mode: "manual" as const,
};

/** A fully-aligned LONG setup (all evidence bullish, 2:1 RR). */
function fullConfluenceInput(): SetupEvaluationInput {
  return {
    symbol: "EURUSD",
    direction: "LONG",
    entryPrice: "1.08500",
    stopLossPrice: "1.08200",
    targetPrices: ["1.09100"],
    plannedEntryTime: "2026-12-01T12:30:00.000Z",
    timeframe: "M15",
    marketContext: { regime: "TREND", provenance: USER },
    htfBias: { direction: "BULLISH", timeframe: "H4", provenance: USER },
    structure: {
      events: [
        {
          type: "HH",
          direction: "BULLISH",
          occurredAt: "2026-12-01T10:00:00.000Z",
          provenance: USER,
        },
        {
          type: "HL",
          direction: "BULLISH",
          occurredAt: "2026-12-01T10:30:00.000Z",
          provenance: USER,
        },
        {
          type: "BOS",
          direction: "BULLISH",
          occurredAt: "2026-12-01T11:00:00.000Z",
          provenance: USER,
        },
      ],
      alignment: "ALIGNED",
      provenance: USER,
    },
    liquidity: {
      events: [
        {
          type: "SWEEP_CONFIRMED",
          direction: "BULLISH",
          priceLevel: "1.08100",
          occurredAt: "2026-12-01T11:30:00.000Z",
          provenance: USER,
        },
      ],
      provenance: USER,
    },
    confirmations: [
      { type: "FVG", direction: "BULLISH", note: "M15 FVG at entry", provenance: USER },
      { type: "DISCOUNT_ZONE", direction: "BULLISH", provenance: USER },
    ],
    session: { name: "LONDON", provenance: USER },
    volatility: { atrValue: "0.0012", atrTimeframe: "M15", spreadPips: "1.2", provenance: USER },
    rangeContext: { swingHigh: "1.09600", swingLow: "1.08000", provenance: USER },
  };
}

const RISK_ALLOW: RiskEngineSummary = {
  outcome: "ALLOW",
  severity: "INFO",
  reasonCodes: [],
  plannedRiskPercent: 1,
  positionSizeLots: "0.35",
  remainingDailyRiskPercent: 4,
  marginUtilizationPercent: 12,
  violations: [],
};
const NEWS_ALLOW: NewsEngineSummary = {
  outcome: "ALLOW",
  blackoutStatus: "NONE",
  severity: "NONE",
  nextRelevantEvent: null,
};

describe("setup scoring — determinism (§13)", () => {
  it("identical inputs + profile produce IDENTICAL results (deep-equal, twice)", () => {
    const profile = setupProfileSchema.parse({ name: "T", strategyType: "CUSTOM", weights: {} });
    const a = computeSetupScore({
      evaluation: fullConfluenceInput(),
      profile,
      now: NOW,
      risk: RISK_ALLOW,
      news: NEWS_ALLOW,
    });
    const b = computeSetupScore({
      evaluation: fullConfluenceInput(),
      profile,
      now: NOW,
      risk: RISK_ALLOW,
      news: NEWS_ALLOW,
    });
    expect(JSON.stringify(a.categories)).toBe(JSON.stringify(b.categories));
    expect(a.weightedPercent).toBe(b.weightedPercent);
    expect(a.outcome).toBe(b.outcome);
    expect(a.classification).toBe(b.classification);
  });

  it("full confluence scores high and recommends a candidate", () => {
    const profile = setupProfileSchema.parse({ name: "T", strategyType: "ICT", weights: {} });
    const r = computeSetupScore({
      evaluation: fullConfluenceInput(),
      profile,
      now: NOW,
      risk: RISK_ALLOW,
      news: NEWS_ALLOW,
    });
    expect(r.weightedPercent).toBeGreaterThanOrEqual(85);
    expect(r.classification).toBe("EXCELLENT");
    expect(r.outcome).toBe("TRADE_CANDIDATE");
    expect(r.rewardRatio).toBe(2);
    // BOS+MSS-style correlation did not double count: BOS only here, but the
    // structural narrative is one group.
    expect(r.confluence.conflicting.filter((c) => c.severity === "CRITICAL")).toHaveLength(0);
  });
});

describe("setup scoring — evidence effects (§13)", () => {
  it("opposing HTF bias + opposing structure → conflicts, INVALID, NO_TRADE", () => {
    const input = fullConfluenceInput();
    input.htfBias = { direction: "BEARISH", timeframe: "H4", provenance: USER };
    input.structure = {
      events: [
        {
          type: "LL",
          direction: "BEARISH",
          occurredAt: "2026-12-01T10:00:00.000Z",
          provenance: USER,
        },
        {
          type: "LH",
          direction: "BEARISH",
          occurredAt: "2026-12-01T10:30:00.000Z",
          provenance: USER,
        },
        {
          type: "MSS",
          direction: "BEARISH",
          occurredAt: "2026-12-01T11:00:00.000Z",
          provenance: USER,
        },
      ],
      alignment: "CONFLICTED",
      provenance: USER,
    };
    const profile = setupProfileSchema.parse({ name: "T", strategyType: "CUSTOM", weights: {} });
    const r = computeSetupScore({
      evaluation: input,
      profile,
      now: NOW,
      risk: RISK_ALLOW,
      news: NEWS_ALLOW,
    });
    expect(r.classification).toBe("INVALID");
    expect(r.outcome).toBe("NO_TRADE");
    expect(r.confluence.conflicting.some((c) => c.severity === "CRITICAL")).toBe(true);
  });

  it("NO context at all → INSUFFICIENT_DATA outcome with an honest reason", () => {
    const input: SetupEvaluationInput = {
      symbol: "EURUSD",
      direction: "LONG",
      entryPrice: "1.08500",
      stopLossPrice: "1.08200",
      targetPrices: ["1.09100"],
      plannedEntryTime: "2026-12-01T12:30:00.000Z",
    };
    const profile = setupProfileSchema.parse({ name: "T", strategyType: "CUSTOM", weights: {} });
    const r = computeSetupScore({
      evaluation: input,
      profile,
      now: NOW,
      risk: RISK_ALLOW,
      news: NEWS_ALLOW,
    });
    expect(r.outcome).toBe("INSUFFICIENT_DATA");
    expect(r.outcomeReasons[0].code).toBe("NO_MARKET_CONTEXT");
    expect(r.dataQuality.status).toBe("INSUFFICIENT");
  });

  it("risk BLOCK caps the outcome NO_TRADE regardless of a perfect score", () => {
    const profile = setupProfileSchema.parse({ name: "T", strategyType: "CUSTOM", weights: {} });
    const r = computeSetupScore({
      evaluation: fullConfluenceInput(),
      profile,
      now: NOW,
      risk: {
        ...RISK_ALLOW,
        outcome: "BLOCK",
        severity: "HIGH",
        violations: [
          { code: "TRADE_RISK_EXCEEDS_LIMIT", action: "BLOCK", message: "risk exceeds limit" },
        ],
      },
      news: NEWS_ALLOW,
    });
    expect(r.outcome).toBe("NO_TRADE");
    expect(r.outcomeReasons[0].code).toBe("RISK_ENGINE_BLOCK");
    // The RISK category itself is conflicted → INVALID classification too.
    expect(r.classification).toBe("INVALID");
  });

  it("news BLOCK (mandatory blackout) caps the outcome NO_TRADE", () => {
    const profile = setupProfileSchema.parse({ name: "T", strategyType: "CUSTOM", weights: {} });
    const r = computeSetupScore({
      evaluation: fullConfluenceInput(),
      profile,
      now: NOW,
      risk: RISK_ALLOW,
      news: {
        outcome: "BLOCK",
        blackoutStatus: "ACTIVE",
        severity: "HIGH",
        nextRelevantEvent: "Fed decision",
      },
    });
    expect(r.outcome).toBe("NO_TRADE");
    expect(r.outcomeReasons[0].code).toBe("NEWS_BLACKOUT");
  });

  it("news INSUFFICIENT_DATA never silently allows — warning added, candidate downgraded", () => {
    const profile = setupProfileSchema.parse({ name: "T", strategyType: "CUSTOM", weights: {} });
    const r = computeSetupScore({
      evaluation: fullConfluenceInput(),
      profile,
      now: NOW,
      risk: RISK_ALLOW,
      news: {
        outcome: "INSUFFICIENT_DATA",
        blackoutStatus: "NONE",
        severity: "NONE",
        nextRelevantEvent: null,
      },
    });
    expect(r.outcome).toBe("TRADE_CANDIDATE_WITH_WARNINGS");
    expect(r.outcomeReasons.some((x) => x.code === "NEWS_DATA_UNPROVEN")).toBe(true);
  });

  it("risk ALLOW_WITH_WARNING → TRADE_CANDIDATE_WITH_WARNINGS", () => {
    const profile = setupProfileSchema.parse({ name: "T", strategyType: "CUSTOM", weights: {} });
    const r = computeSetupScore({
      evaluation: fullConfluenceInput(),
      profile,
      now: NOW,
      risk: {
        ...RISK_ALLOW,
        outcome: "ALLOW_WITH_WARNING",
        severity: "MEDIUM",
        violations: [{ code: "NEWS_BLACKOUT", action: "WARN", message: "news warning" }],
      },
      news: NEWS_ALLOW,
    });
    expect(r.outcome).toBe("TRADE_CANDIDATE_WITH_WARNINGS");
    expect(r.outcomeReasons.some((x) => x.code === "RISK_WARNINGS")).toBe(true);
  });

  it("RR below the profile minimum is a conflict and weakens the setup", () => {
    const input = fullConfluenceInput();
    input.targetPrices = ["1.08600"]; // RR = 1/3
    const profile = setupProfileSchema.parse({
      name: "T",
      strategyType: "CUSTOM",
      weights: {},
      config: { minRewardRisk: 1 },
    });
    const r = computeSetupScore({
      evaluation: input,
      profile,
      now: NOW,
      risk: RISK_ALLOW,
      news: NEWS_ALLOW,
    });
    const rr = r.categories.find((c) => c.category === "RR")!;
    expect(rr.status).toBe("CONFLICTED");
    expect(rr.contradictions[0]).toMatch(/below 1|below the profile minimum/);
    // Relative to the same setup with a healthy 2:1 RR, the poor-RR variant
    // must score strictly lower (deterministic, not an arbitrary bound).
    const baseline = computeSetupScore({
      evaluation: fullConfluenceInput(),
      profile,
      now: NOW,
      risk: RISK_ALLOW,
      news: NEWS_ALLOW,
    });
    expect(r.weightedPercent).toBeLessThan(baseline.weightedPercent);
  });
});

describe("setup scoring — configuration (§6/§13)", () => {
  it("minScorePercent gate: a moderate setup becomes NO_TRADE under a strict profile", () => {
    const input = fullConfluenceInput();
    delete input.liquidity; // remove the sweep → moderate score
    input.confirmations = [];
    const loose = setupProfileSchema.parse({
      name: "L",
      strategyType: "CUSTOM",
      weights: {},
      config: { minScorePercent: 40 },
    });
    const strict = setupProfileSchema.parse({
      name: "S",
      strategyType: "CUSTOM",
      weights: {},
      config: { minScorePercent: 95 },
    });
    const looseRun = computeSetupScore({
      evaluation: input,
      profile: loose,
      now: NOW,
      risk: RISK_ALLOW,
      news: NEWS_ALLOW,
    });
    const strictRun = computeSetupScore({
      evaluation: input,
      profile: strict,
      now: NOW,
      risk: RISK_ALLOW,
      news: NEWS_ALLOW,
    });
    expect(looseRun.weightedPercent).toBeLessThan(95);
    expect(looseRun.outcome).not.toBe("NO_TRADE");
    expect(strictRun.outcome).toBe("NO_TRADE");
    expect(strictRun.outcomeReasons[0].code).toBe("SCORE_BELOW_MINIMUM");
  });

  it("classification thresholds are configurable", () => {
    const profile = setupProfileSchema.parse({
      name: "T",
      strategyType: "CUSTOM",
      weights: {},
      config: { classificationThresholds: { excellent: 99, strong: 98, moderate: 10 } },
    });
    const r = computeSetupScore({
      evaluation: fullConfluenceInput(),
      profile,
      now: NOW,
      risk: RISK_ALLOW,
      news: NEWS_ALLOW,
    });
    expect(r.weightedPercent).toBeLessThan(98);
    expect(["MODERATE", "WEAK"]).toContain(r.classification);
  });

  it("disabled categories are excluded from scoring and the denominator", () => {
    const profile = setupProfileSchema.parse({
      name: "T",
      strategyType: "CUSTOM",
      weights: {},
      config: { disabledCategories: ["SESSION", "VOLATILITY", "CONFLUENCE"] },
    });
    const r = computeSetupScore({
      evaluation: fullConfluenceInput(),
      profile,
      now: NOW,
      risk: RISK_ALLOW,
      news: NEWS_ALLOW,
    });
    expect(r.categories.some((c) => c.category === "SESSION")).toBe(false);
    expect(r.categories.some((c) => c.category === "VOLATILITY")).toBe(false);
    expect(r.categories.length).toBe(7);
  });

  it("mandatory evidence missing → NO_TRADE even with a high score", () => {
    const profile = setupProfileSchema.parse({
      name: "T",
      strategyType: "ICT",
      weights: {},
      config: { mandatoryEvidence: ["LIQUIDITY_SWEEP_OR_MSS"] },
    });
    const input = fullConfluenceInput();
    delete input.liquidity;
    input.structure!.events = input.structure!.events.filter((e) => e.type !== "MSS");
    const r = computeSetupScore({
      evaluation: input,
      profile,
      now: NOW,
      risk: RISK_ALLOW,
      news: NEWS_ALLOW,
    });
    expect(r.confluence.missingConfirmations).toContain("LIQUIDITY_SWEEP_OR_MSS");
    expect(r.outcome).toBe("NO_TRADE");
    expect(r.outcomeReasons[0].code).toBe("MANDATORY_EVIDENCE_MISSING");
  });

  it("invalid weights (all zero) are rejected by the schema", () => {
    const zeros = Object.fromEntries(SETUP_CATEGORIES.map((k) => [k, 0]));
    expect(setupProfileWeightsSchema.safeParse(zeros).success).toBe(false);
    expect(setupProfileWeightsSchema.safeParse({ ...zeros, STRUCTURE: 10 }).success).toBe(true);
    expect(setupProfileWeightsSchema.safeParse({ ...zeros, STRUCTURE: 101 }).success).toBe(false);
  });

  it("descending classification thresholds are enforced", () => {
    expect(
      setupProfileConfigSchema.safeParse({
        classificationThresholds: { excellent: 50, strong: 70, moderate: 30 },
      }).success,
    ).toBe(false);
    expect(
      setupProfileConfigSchema.safeParse({
        classificationThresholds: { excellent: 85, strong: 70, moderate: 50 },
      }).success,
    ).toBe(true);
  });

  it("profile templates ship with distinct weights (ICT vs Trend vs Custom)", () => {
    const ict = DEFAULT_PROFILES.find((p) => p.strategyType === "ICT")!;
    const trend = DEFAULT_PROFILES.find((p) => p.strategyType === "TREND_FOLLOWING")!;
    expect(ict.weights.LIQUIDITY).toBeGreaterThan(trend.weights.LIQUIDITY);
    expect(trend.weights.HTF_BIAS).toBeGreaterThan(ict.weights.HTF_BIAS);
    expect(ict.config.mandatoryEvidence).toContain("LIQUIDITY_SWEEP_OR_MSS");
  });
});

describe("confluence dependency rules (§7)", () => {
  it("BOS + MSS same direction are CORRELATED — not two independent confirmations", () => {
    const input = fullConfluenceInput();
    input.structure!.events.push({
      type: "MSS",
      direction: "BULLISH",
      occurredAt: "2026-12-01T11:15:00.000Z",
      provenance: USER,
    });
    const profile = setupProfileSchema.parse({ name: "T", strategyType: "CUSTOM", weights: {} });
    const r = computeSetupScore({
      evaluation: input,
      profile,
      now: NOW,
      risk: RISK_ALLOW,
      news: NEWS_ALLOW,
    });
    expect(r.confluence.correlated.some((c) => c.rule === "BOS_MSS_SAME_DIRECTION")).toBe(true);
  });

  it("duplicate observations are reported and not double-counted", () => {
    const input = fullConfluenceInput();
    input.confirmations!.push({
      type: "FVG",
      direction: "BULLISH",
      note: "M15 FVG at entry",
      provenance: USER,
    });
    const profile = setupProfileSchema.parse({ name: "T", strategyType: "CUSTOM", weights: {} });
    const r = computeSetupScore({
      evaluation: input,
      profile,
      now: NOW,
      risk: RISK_ALLOW,
      news: NEWS_ALLOW,
    });
    expect(r.confluence.duplicates.length).toBeGreaterThanOrEqual(1);
  });

  it("unconfirmed sweep flags missing confirmation honestly", () => {
    const input = fullConfluenceInput();
    input.liquidity!.events = [{ type: "SWEEP", direction: "BULLISH", provenance: USER }];
    const profile = setupProfileSchema.parse({ name: "T", strategyType: "CUSTOM", weights: {} });
    const r = computeSetupScore({
      evaluation: input,
      profile,
      now: NOW,
      risk: RISK_ALLOW,
      news: NEWS_ALLOW,
    });
    const liq = r.categories.find((c) => c.category === "LIQUIDITY")!;
    expect(liq.missing).toContain("sweep confirmation");
    expect(liq.score).toBeLessThan(10);
  });

  it("long entry in the PREMIUM zone is flagged as chasing", () => {
    const input = fullConfluenceInput();
    input.rangeContext = { swingHigh: "1.08600", swingLow: "1.08000", provenance: USER }; // entry near the top
    const profile = setupProfileSchema.parse({ name: "T", strategyType: "CUSTOM", weights: {} });
    const r = computeSetupScore({
      evaluation: input,
      profile,
      now: NOW,
      risk: RISK_ALLOW,
      news: NEWS_ALLOW,
    });
    const entry = r.categories.find((c) => c.category === "ENTRY")!;
    expect(entry.contradictions.some((x) => x.includes("PREMIUM"))).toBe(true);
  });

  it("spread above the profile maximum is a conflict", () => {
    const input = fullConfluenceInput();
    input.volatility = { atrValue: "0.0012", spreadPips: "9", provenance: USER };
    const profile = setupProfileSchema.parse({
      name: "T",
      strategyType: "CUSTOM",
      weights: {},
      config: { maxSpreadPips: 3 },
    });
    const r = computeSetupScore({
      evaluation: input,
      profile,
      now: NOW,
      risk: RISK_ALLOW,
      news: NEWS_ALLOW,
    });
    const vol = r.categories.find((c) => c.category === "VOLATILITY")!;
    expect(vol.contradictions.some((x) => x.includes("exceeds"))).toBe(true);
  });

  it("session is derived from the timestamp deterministically when not supplied", () => {
    const input = fullConfluenceInput();
    delete input.session;
    const profile = setupProfileSchema.parse({ name: "T", strategyType: "CUSTOM", weights: {} });
    const r = computeSetupScore({
      evaluation: input,
      profile,
      now: NOW,
      risk: RISK_ALLOW,
      news: NEWS_ALLOW,
    });
    const sess = r.categories.find((c) => c.category === "SESSION")!;
    expect(sess.evidence.some((e) => e.code === "SESSION_DERIVED")).toBe(true);
    expect(sess.explanation).toContain("derived");
  });
});

describe("RR arithmetic (§14 — no floats)", () => {
  it("computes RR from decimal strings for LONG and SHORT", () => {
    expect(
      computeRewardRatio({
        symbol: "EURUSD",
        direction: "LONG",
        entryPrice: "1.08500",
        stopLossPrice: "1.08200",
        targetPrices: ["1.09100"],
      }),
    ).toBe(2);
    expect(
      computeRewardRatio({
        symbol: "EURUSD",
        direction: "SHORT",
        entryPrice: "1.08500",
        stopLossPrice: "1.08800",
        targetPrices: ["1.07600"],
      }),
    ).toBe(3);
  });

  it("returns null for invalid geometry instead of guessing", () => {
    expect(
      computeRewardRatio({
        symbol: "EURUSD",
        direction: "LONG",
        entryPrice: "1.08500",
        stopLossPrice: "1.08500",
        targetPrices: ["1.09100"],
      }),
    ).toBeNull();
    expect(
      computeRewardRatio({
        symbol: "EURUSD",
        direction: "LONG",
        entryPrice: "1.08500",
        stopLossPrice: "1.08200",
        targetPrices: [],
      }),
    ).toBeNull();
  });
});

describe("data quality (§8)", () => {
  it("fresh USER provenance → MANUAL_ONLY (legitimate user-entered analysis)", () => {
    const q = assessDataQuality(fullConfluenceInput(), NOW);
    expect(q.status).toBe("MANUAL_ONLY");
    expect(q.blocksEvaluation).toBe(false);
  });

  it("stale provenance is reported as stale, never upgraded", () => {
    const input = fullConfluenceInput();
    input.htfBias!.provenance = {
      source: "MT5",
      capturedAt: "2026-11-30T08:00:00.000Z",
      mode: "cached",
    };
    const q = assessDataQuality(input, NOW);
    expect(q.staleFields).toContain("htfBias");
    expect(q.status).toBe("MIXED_SOURCES");
  });

  it("absent context is INSUFFICIENT with explicit missing fields", () => {
    const q = assessDataQuality(
      {
        symbol: "EURUSD",
        direction: "LONG",
        entryPrice: "1.085",
        stopLossPrice: "1.082",
        targetPrices: ["1.091"],
      },
      NOW,
    );
    expect(q.status).toBe("INSUFFICIENT");
    expect(q.missingFields.join(" ")).toMatch(/market context/);
  });
});
