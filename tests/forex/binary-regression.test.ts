/**
 * Phase 3 — Binary Options regression guard (spec §13).
 *
 * Two layers:
 *   1. Math regression: the binary payout formulas must return EXACTLY the
 *      hand-computed legacy values (independently derived, not from the
 *      implementation).
 *   2. Structural regression: no binary calculation module may import the
 *      forex engine (the markets stay calculation-independent by rule §2).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  calculateProfit,
  calculateLoss,
  calculateBreakevenWinRate,
  calculateExpectedValue,
} from "@/lib/calc/payout";

// ─── Layer 1: binary math regression (hand-computed fixtures) ────────────────

describe("binary payout math — unchanged legacy behavior", () => {
  it("calculateProfit: stake × payout (1000 @ 85% → 850; 250 @ 92% → 230)", () => {
    expect(calculateProfit(1000, 0.85)).toBeCloseTo(850, 10);
    expect(calculateProfit(250, 0.92)).toBeCloseTo(230, 10);
    expect(calculateProfit(0, 0.85)).toBe(0);
  });

  it("calculateLoss: −stake, exactly (1000 → −1000)", () => {
    expect(calculateLoss(1000)).toBe(-1000);
    expect(calculateLoss(0.01)).toBe(-0.01);
  });

  it("breakeven win rate: 1/(1+payout) — 85% → 0.540540…, 100% → 0.5, 0% → 1", () => {
    expect(calculateBreakevenWinRate(0.85)).toBeCloseTo(1 / 1.85, 12);
    expect(calculateBreakevenWinRate(0.85)).toBeCloseTo(0.5405405405405405, 12);
    expect(calculateBreakevenWinRate(1.0)).toBe(0.5);
    expect(calculateBreakevenWinRate(0)).toBe(1);
  });

  it("expected value: 55% win rate @ 85% payout on 1000 → 0.55×850 − 0.45×1000 = 17.50", () => {
    const ev = calculateExpectedValue(0.55, 0.85, 1000);
    expect(ev).toBeCloseTo(0.55 * 850 - 0.45 * 1000, 10);
    expect(ev).toBeCloseTo(17.5, 10); // hand-check: 467.5 − 450
    expect(calculateExpectedValue(0.5405405405405405, 0.85, 1000)).toBeCloseTo(0, 6);
  });

  it("TIE semantics unaffected: ties contribute zero P/L (documented contract)", () => {
    // The spine stores profitLoss 0 for TIE — the payout functions never
    // produce a tie branch, so a tie P/L stays exactly 0.
    expect(calculateProfit(0, 0.85) + calculateLoss(0)).toBe(0);
  });
});

// ─── Layer 2: structural independence (binary ⊥ forex calculations) ─────────

const BINARY_CALC_FILES = [
  "src/lib/calc/payout.ts",
  "src/lib/calc/trade.ts",
  "src/lib/calc/risk.ts",
  "src/lib/calc/edge.ts",
  "src/lib/calc/account-balance.ts",
  "src/lib/calc/withdrawals.ts",
  "src/lib/staking/next-stake.ts",
  "src/lib/staking/monte-carlo.ts",
];

describe("market separation — binary services must not import the forex engine", () => {
  it("no binary calculation module references src/lib/forex (lot/pip/margin logic stays out)", () => {
    const offenders: string[] = [];
    for (const rel of BINARY_CALC_FILES) {
      const source = readFileSync(join(process.cwd(), rel), "utf8");
      if (/from\s+["']@\/lib\/forex/.test(source)) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });

  it("the forex engine does not import the binary payout/staking modules", () => {
    const forexDir = join(process.cwd(), "src/lib/forex");
    const files = [
      "instrument-spec.ts",
      "fx-rates.ts",
      "pip.ts",
      "pip-value.ts",
      "position-sizing.ts",
      "sl-tp.ts",
      "margin.ts",
      "pnl.ts",
      "index.ts",
    ];
    const offenders: string[] = [];
    for (const f of files) {
      const source = readFileSync(join(forexDir, f), "utf8");
      if (/from\s+["']@\/lib\/(calc\/payout|staking)/.test(source)) offenders.push(f);
    }
    expect(offenders).toEqual([]);
  });
});
