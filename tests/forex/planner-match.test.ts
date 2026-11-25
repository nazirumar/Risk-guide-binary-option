/**
 * Phase 7 — Plan ↔ MT5 position matching tests (spec §12/§17).
 * Symbol alone is NEVER sufficient; matches are reviewable suggestions.
 */
import { describe, it, expect } from "vitest";
import { scorePlanPositionMatch, rankPlanPositionMatches } from "@/lib/forex-planner";
import type { PlanMatchFingerprint, PositionMatchFingerprint } from "@/lib/forex-planner";

const plan: PlanMatchFingerprint = {
  symbol: "EURUSD",
  direction: "BUY",
  plannedEntry: 1.085,
  plannedVolume: 0.33,
  plannedEntryTime: "2026-11-24T10:00:00.000Z",
  executedAt: "2026-11-24T10:02:00.000Z",
};

const pos = (over: Partial<PositionMatchFingerprint> = {}): PositionMatchFingerprint => ({
  positionId: "pos-1",
  symbol: "EURUSD",
  direction: "LONG",
  volumeLots: 0.33,
  entryPrice: 1.08501,
  openTime: "2026-11-24T10:03:00.000Z",
  ...over,
});

describe("match scoring (§12)", () => {
  it("gives STRONG to an obvious match (all criteria agree)", () => {
    const s = scorePlanPositionMatch(plan, pos());
    expect(s.strength).toBe("STRONG");
    expect(s.score).toBeGreaterThanOrEqual(75);
    expect(s.matched).toContain("symbol");
    expect(s.matched).toContain("direction");
  });

  it("REJECTS a different symbol outright — symbol alone is not enough, either", () => {
    const s = scorePlanPositionMatch(plan, pos({ symbol: "GBPUSD" }));
    expect(s.strength).toBe("REJECT");
    expect(s.score).toBe(0);
    expect(s.mismatches[0]).toContain("symbol");
  });

  it("penalizes a direction mismatch (cannot reach STRONG)", () => {
    const s = scorePlanPositionMatch(plan, pos({ direction: "SHORT" }));
    expect(s.matched).not.toContain("direction");
    expect(s.strength).not.toBe("STRONG");
    expect(s.score).toBeGreaterThanOrEqual(50); // still POSSIBLE — human decides
  });

  it("treats a 0.12-lot volume deviation as a mismatch", () => {
    const s = scorePlanPositionMatch(plan, pos({ volumeLots: 0.45 }));
    expect(s.mismatches.join(" ")).toContain("volume differs");
  });

  it("treats a 0.05-lot deviation as a close (partial credit, reviewable)", () => {
    const s = scorePlanPositionMatch(plan, pos({ volumeLots: 0.28 }));
    expect(s.matched.join(" ")).toContain("volume close");
  });

  it("flags a large entry-price deviation", () => {
    const s = scorePlanPositionMatch(plan, pos({ entryPrice: 1.09 }));
    expect(s.mismatches.join(" ")).toContain("entry price differs");
  });

  it("flags a large time deviation", () => {
    const s = scorePlanPositionMatch(plan, pos({ openTime: "2026-11-24T18:00:00.000Z" }));
    expect(s.mismatches.join(" ")).toContain("time differs");
  });

  it("normalizes broker symbol spellings (EURUSD.m ≡ EURUSD)", () => {
    const s = scorePlanPositionMatch(plan, pos({ symbol: "EURUSD.m" }));
    expect(s.matched).toContain("symbol");
  });
});

describe("ranking", () => {
  it("sorts STRONG first and drops REJECT candidates", () => {
    const ranked = rankPlanPositionMatches(plan, [
      pos({
        positionId: "weak",
        direction: "SHORT",
        volumeLots: 1.0,
        entryPrice: 1.09,
        openTime: "2026-11-24T18:00:00.000Z",
      }),
      pos({ positionId: "strong" }),
      pos({ positionId: "other-symbol", symbol: "USDJPY" }),
    ]);
    expect(ranked.map((r) => r.positionId)).toEqual(["strong", "weak"]);
    expect(ranked[0].strength).toBe("STRONG");
  });
});
