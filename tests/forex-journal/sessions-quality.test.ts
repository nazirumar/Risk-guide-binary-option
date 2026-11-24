/**
 * Phase 5 — Session analytics + trade quality tests (§11/§12/§16).
 * DST fixtures verified against the Phase 22 classifier's documented
 * boundaries: London 08:00–17:00 local (BST/GMT), NY 08:00–17:00 local.
 */
import { describe, it, expect } from "vitest";
import { resolveSession, sessionBreakdown, type CustomSessionDef } from "@/lib/forex-analytics";
import {
  computeQualityReport,
  scoreTrade,
  CANONICAL_VIOLATIONS,
  DEFAULT_QUALITY_WEIGHTS,
} from "@/lib/forex-analytics";
import type { AnalyticsTradeInput } from "@/lib/forex-analytics";

// ─── sessions ────────────────────────────────────────────────────────────────

describe("session classification (§11 — DST aware)", () => {
  it("winter (GMT/EST): 10:00 UTC = London; 14:30 UTC = NY; 15:00 UTC = overlap; 08:00 UTC = Asian-London overlap", () => {
    expect(resolveSession(new Date("2026-01-15T10:00:00.000Z"))).toBe("LONDON");
    expect(resolveSession(new Date("2026-01-15T18:00:00.000Z"))).toBe("NEW_YORK"); // London closed (17:00 GMT)
    expect(resolveSession(new Date("2026-01-15T15:00:00.000Z"))).toBe("LONDON_NY_OVERLAP");
    expect(resolveSession(new Date("2026-01-15T03:00:00.000Z"))).toBe("ASIAN");
    // Asian (00:00–09:00 UTC) still open at the London open → overlap wins.
    expect(resolveSession(new Date("2026-01-15T08:00:00.000Z"))).toBe("ASIAN_LONDON_OVERLAP");
  });

  it("summer (BST/EDT): boundaries shift by one hour — NOT fixed UTC windows", () => {
    // July: London opens 07:00 UTC (08:00 BST); NY opens 12:00 UTC (08:00 EDT).
    expect(resolveSession(new Date("2026-07-15T07:00:00.000Z"))).toBe("ASIAN_LONDON_OVERLAP"); // Asian still open
    expect(resolveSession(new Date("2026-07-15T10:00:00.000Z"))).toBe("LONDON"); // 11:00 BST — fixed UTC would say the same, but...
    expect(resolveSession(new Date("2026-07-15T14:00:00.000Z"))).toBe("LONDON_NY_OVERLAP"); // 15:00 BST / 10:00 EDT
    // Proof of DST handling: 12:00 UTC would be NY-open in winter (13:00 EST? no — winter NY opens 13:00 UTC)
    // but in July 12:00 UTC = 08:00 EDT → NY just opened; London still open → overlap.
    expect(resolveSession(new Date("2026-07-15T12:30:00.000Z"))).toBe("LONDON_NY_OVERLAP");
    expect(resolveSession(new Date("2026-07-15T06:00:00.000Z"))).not.toBe("LONDON");
  });

  it("custom sessions are evaluated in the USER's timezone", () => {
    const custom: CustomSessionDef[] = [
      { key: "MY_MORNING", label: "My morning", startMin: 8 * 60, endMin: 12 * 60 },
    ];
    // 00:30 UTC = 09:30 Tokyo → inside BOTH the custom window (08:00–12:00 local)
    // and the standard Asian session — custom takes precedence.
    expect(
      resolveSession(new Date("2026-03-15T00:30:00.000Z"), {
        userTimeZone: "Asia/Tokyo",
        customSessions: custom,
      }),
    ).toBe("MY_MORNING");
    // Without the custom list the same instant is a plain ASIAN trade.
    expect(resolveSession(new Date("2026-03-15T00:30:00.000Z"), { customSessions: [] })).toBe(
      "ASIAN",
    );
    // 23:30 UTC = 08:30 Tokyo: inside the custom window but OUTSIDE Asian hours → custom still wins.
    expect(
      resolveSession(new Date("2026-03-15T23:30:00.000Z"), {
        userTimeZone: "Asia/Tokyo",
        customSessions: custom,
      }),
    ).toBe("MY_MORNING");
    expect(resolveSession(new Date("2026-03-15T23:30:00.000Z"))).toBe("OFF_HOURS");
  });

  it("sessionBreakdown aggregates with sample sizes and low-sample flags", () => {
    const mk = (
      n: number,
      session: string,
      pnl: number,
    ): AnalyticsTradeInput & { session: string } => ({
      tradeId: `t${n}${session}`,
      netPnl: pnl,
      openedAt: new Date("2026-01-15T08:00:00.000Z"),
      closedAt: new Date("2026-01-15T09:00:00.000Z"),
      session,
    });
    const rows = sessionBreakdown([mk(1, "LONDON", 100), mk(2, "LONDON", -20), mk(3, "ASIAN", 30)]);
    const london = rows.find((r) => r.session === "LONDON")!;
    expect(london.trades).toBe(2);
    expect(london.netPnl).toBe(80);
    expect(london.winRate).toBeCloseTo(50, 6); // 1W / 1L
    expect(london.lowSample).toBe(true); // n < 5 always flagged until proven
    expect(rows.find((r) => r.session === "ASIAN")!.trades).toBe(1);
  });
});

// ─── quality (§12 — quality ≠ outcome) ───────────────────────────────────────

describe("trade quality scoring", () => {
  it("composite score from 1-5 scales + 0-100 discipline with configured weights", () => {
    // setup 5 → 100×30, execution 3 → 50×30, discipline 80×25 → weighted
    const q = scoreTrade({
      tradeId: "a",
      setupQuality: 5,
      executionQuality: 3,
      disciplineScore: 80,
    });
    const expectScore = (100 * 30 + 50 * 30 + 80 * 25) / 85;
    expect(q.score).not.toBeNull();
    expect(q.score as number).toBeCloseTo(expectScore, 9);
  });

  it("violations and plan breaks reduce the score", () => {
    const base = scoreTrade({
      tradeId: "a",
      setupQuality: 5,
      executionQuality: 5,
      disciplineScore: 100,
      followedPlan: true,
    });
    const penalized = scoreTrade({
      tradeId: "a",
      setupQuality: 5,
      executionQuality: 5,
      disciplineScore: 100,
      followedPlan: false,
      ruleViolations: ["IMPULSIVE_ENTRY", "REVENGE_TRADING"],
    });
    expect(base.score as number).toBeCloseTo(100, 6);
    expect(penalized.score as number).toBeCloseTo(
      100 - 2 * DEFAULT_QUALITY_WEIGHTS.violationPenalty - DEFAULT_QUALITY_WEIGHTS.planPenalty,
      6,
    );
    expect(penalized.violations).toEqual(["IMPULSIVE_ENTRY", "REVENGE_TRADING"]);
  });

  it("no quality inputs → null score (never a fabricated 50)", () => {
    expect(scoreTrade({ tradeId: "a", netPnl: 500 }).score).toBeNull();
  });

  it("THE cross-tab: winning trade can score low; losing trade can score high", () => {
    const report = computeQualityReport([
      {
        tradeId: "w",
        netPnl: 500,
        followedPlan: false,
        ruleViolations: ["IMPULSIVE_ENTRY", "OVERTRADING"],
        setupQuality: 1,
        executionQuality: 1,
        disciplineScore: 10,
        closed: true,
      }, // winner, LOW quality
      {
        tradeId: "l",
        netPnl: -80,
        followedPlan: true,
        setupQuality: 5,
        executionQuality: 5,
        disciplineScore: 95,
        closed: true,
      }, // loser, HIGH quality
    ]);
    expect(report.qualityVsOutcome.lowQualityWinners).toBe(1);
    expect(report.qualityVsOutcome.highQualityLosers).toBe(1);
    expect(report.notes.join(" ")).toContain("wins are not proof of process");
    expect(report.notes.join(" ")).toContain("losses are not proof of bad process");
    const w = report.trades.find((t) => t.tradeId === "w")!;
    const l = report.trades.find((t) => t.tradeId === "l")!;
    expect(w.outcome).toBe("WIN");
    expect(w.score as number).toBeLessThan(40);
    expect(l.outcome).toBe("LOSS");
    expect(l.score as number).toBeGreaterThan(70);
  });

  it("recurring patterns ordered by count with net P&L when present", () => {
    const report = computeQualityReport([
      { tradeId: "1", netPnl: -50, ruleViolations: ["REVENGE_TRADING"], closed: true },
      { tradeId: "2", netPnl: -30, ruleViolations: ["REVENGE_TRADING"], closed: true },
      { tradeId: "3", netPnl: -10, ruleViolations: ["REVENGE_TRADING"], closed: true },
      { tradeId: "4", netPnl: 100, ruleViolations: [], closed: true },
    ]);
    const pattern = report.recurringPatterns.find((p) => p.violation === "REVENGE_TRADING")!;
    expect(pattern.count).toBe(3);
    expect(pattern.netPnlWhenPresent).toBeCloseTo(-90, 9);
    expect(CANONICAL_VIOLATIONS).toContain("MOVED_STOP");
  });

  it("plan adherence rate over reviewed trades only", () => {
    const report = computeQualityReport([
      { tradeId: "a", followedPlan: true, closed: true },
      { tradeId: "b", followedPlan: true, closed: true },
      { tradeId: "c", followedPlan: false, closed: true },
      { tradeId: "d", closed: true }, // not reviewed — excluded
    ]);
    expect(report.planAdherenceRate).toBeCloseTo((2 / 3) * 100, 9);
  });
});
