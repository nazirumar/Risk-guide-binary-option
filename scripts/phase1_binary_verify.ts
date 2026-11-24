/**
 * Phase 1 audit — independent verification of RiskGuard's binary-options math.
 * Re-derives every expected value from first principles (Decimal.js) and
 * compares against the repo's pure functions. NOT a repo test file — lives
 * outside the repo and imports repo source by absolute path.
 */
import Decimal from "decimal.js";

import {
  calculateProfit,
  calculateLoss,
  calculateBreakevenWinRate,
  calculateExpectedValue,
} from "../src/lib/calc/payout";
import {
  computeTradeProfitLoss,
  potentialLoss,
  riskAsPercentOfBalance,
  breakEvenWinRate,
} from "../src/lib/calc/trade";
import {
  computeNextStake,
  martingaleWorstCaseExposure,
  martingaleCapHitProbability,
  kellyFullFraction,
  isMartingale,
  DEFAULT_CONFIGS,
} from "../src/lib/staking/plans";
import { simulateOnce } from "../src/lib/staking/monte-carlo";
import { riskOfRuin, lossesToRuin, consistencyScore } from "../src/lib/calc/risk";
import {
  recomputeAccountBalance,
  signedTransactionAmount,
  equityWalk,
  reconcileDifference,
} from "../src/lib/calc/account-balance";

let pass = 0,
  fail = 0;
function check(name: string, actual: unknown, expected: string | number | boolean, tol = 0) {
  const ok = (() => {
    if (typeof expected === "boolean") return actual === expected;
    if (typeof expected === "number") {
      const a = Number(actual);
      const e = expected;
      return Math.abs(a - e) <= (tol > 0 ? tol : Math.max(1e-9, Math.abs(e) * 1e-9));
    }
    // string: Decimal/string compare
    try {
      return new Decimal(String(actual)).equals(new Decimal(expected));
    } catch {
      return String(actual) === expected;
    }
  })();
  if (ok) {
    pass++;
    console.log(`PASS  ${name}  (${actual})`);
  } else {
    fail++;
    console.log(`FAIL  ${name}  actual=${actual} expected=${expected}`);
  }
}

// ── 1. Payout math ──────────────────────────────────────────────────────────
check("calculateProfit(100, 0.85) = 85", calculateProfit(100, 0.85), "85");
check("calculateLoss(100) = -100", calculateLoss(100), "-100");
check(
  "breakeven(0.85) ≈ 1/1.85 (float, tol 1e-12)",
  calculateBreakevenWinRate(0.85),
  1 / 1.85,
  1e-12,
);
// NOTE: float version differs from Decimal at the 16th digit — recorded as a precision finding.
check(
  "breakeven Decimal(0.85) = 1/1.85",
  breakEvenWinRate("0.85").toString(),
  new Decimal(1).div(1.85).toString(),
);
// Independent EV: 0.55*85 - 0.45*100 = 46.75 - 45 = 1.75 (float tol — payout.ts uses JS numbers)
check(
  "EV(win 0.55, payout 0.85, stake 100) ≈ 1.75 (float tol 1e-10)",
  calculateExpectedValue(0.55, 0.85, 100),
  1.75,
  1e-10,
);

// ── 2. Trade P/L ────────────────────────────────────────────────────────────
check("PL WIN 100 @0.85 = +85", computeTradeProfitLoss(100, 0.85, "WIN").toString(), "85");
check("PL LOSS 100 = -100", computeTradeProfitLoss(100, 0.85, "LOSS").toString(), "-100");
check("PL TIE = 0", computeTradeProfitLoss(100, 0.85, "TIE").toString(), "0");
check("PL OPEN = 0", computeTradeProfitLoss(100, 0.85, "OPEN").toString(), "0");
check("potentialLoss(250) = -250", potentialLoss(250).toString(), "-250");
check("riskAsPercent(20 of 1000) = 0.02", riskAsPercentOfBalance(20, 1000).toString(), "0.02");

// ── 3. Kelly ────────────────────────────────────────────────────────────────
// Independent: edge = 0.55*(1+0.85)-1 = 0.0175; f = 0.0175/0.85
const kellyF = kellyFullFraction(0.55, 0.85);
check(
  "kellyFullFraction(0.55, 0.85) = 0.0175/0.85",
  kellyF,
  new Decimal("0.0175").div("0.85").toNumber(),
  1e-12,
);
check("kellyFullFraction negative edge (0.50, 0.85) = 0", kellyFullFraction(0.5, 0.85), 0);
// Kelly plan stake: balance 1000, fraction 0.5 → 1000 * (0.0175/0.85) * 0.5
const kellyStake = computeNextStake(
  {
    balance: 1000,
    recentResults: [],
    consecutiveLosses: 0,
    consecutiveWins: 0,
    tradeNumber: 1,
    payoutPercent: 0.85,
    winRate: 0.55,
  },
  DEFAULT_CONFIGS.KELLY_FRACTION,
);
check("Kelly plan stake (half-Kelly, bal 1000)", kellyStake, 1000 * (0.0175 / 0.85) * 0.5, 1e-9);

// ── 4. Martingale ───────────────────────────────────────────────────────────
const mCtx = (losses: number) => ({
  balance: 1000,
  recentResults: [] as ("WIN" | "LOSS" | "TIE")[],
  consecutiveLosses: losses,
  consecutiveWins: 0,
  tradeNumber: 1,
  payoutPercent: 0.85,
  winRate: 0.55,
});
check(
  "Martingale stake after 3 losses (base 1, cap 5) = 8",
  computeNextStake(mCtx(3), DEFAULT_CONFIGS.MARTINGALE),
  "8",
);
check(
  "Martingale stake capped at maxSteps (7 losses) = 32",
  computeNextStake(mCtx(7), DEFAULT_CONFIGS.MARTINGALE),
  "32",
);
check("martingaleWorstCaseExposure(1,5) = 2^6-1 = 63", martingaleWorstCaseExposure(1, 5), "63");
check(
  "martingaleCapHitProbability(0.5,5) = 0.5^6",
  martingaleCapHitProbability(0.5, 5),
  Math.pow(0.5, 6),
  1e-15,
);
check("isMartingale(MARTINGALE)=true", isMartingale(DEFAULT_CONFIGS.MARTINGALE), true);

// ── 5. Fibonacci / Anti-Martingale ──────────────────────────────────────────
check(
  "Fibonacci after 4 losses (base 1, cap 8) = 5",
  computeNextStake(mCtx(4), DEFAULT_CONFIGS.FIBONACCI),
  "5",
);
check(
  "Fibonacci beyond cap (12 losses → idx 8) = 34",
  computeNextStake(mCtx(12), DEFAULT_CONFIGS.FIBONACCI),
  "34",
);
const am = {
  method: "ANTI_MARTINGALE" as const,
  basePercent: 0.02,
  increaseFactor: 1.5,
  capPercent: 0.06,
};
const amCtx = {
  balance: 1000,
  recentResults: [] as ("WIN" | "LOSS" | "TIE")[],
  consecutiveLosses: 0,
  consecutiveWins: 3,
  tradeNumber: 4,
  payoutPercent: 0.85,
  winRate: 0.55,
};
// raw = 0.02 * 1.5^3 = 0.0675 → capped 0.06 → 60
check("Anti-Martingale 3 wins (capped 6%) = 60", computeNextStake(amCtx, am), "60");

// ── 6. Risk of ruin / losses to ruin ────────────────────────────────────────
const edge = 0.55 * 1.85 - 1;
const riskUnits = Math.log(0.5) / Math.log(0.98);
const expectedRoR = Math.pow((1 - edge) / (1 + edge), riskUnits);
check(
  "riskOfRuin(0.55, 0.85, 0.02, 0.5) formula match",
  riskOfRuin(0.55, 0.85, 0.02, 0.5),
  expectedRoR,
  1e-12,
);
check("riskOfRuin negative edge = 1", riskOfRuin(0.5, 0.85, 0.02, 0.5), 1);
check("lossesToRuin(1000, 20, 0.5) = 25", lossesToRuin(1000, 20, 0.5), "25");
check(
  "consistencyScore known series",
  (() => {
    const t = [
      { stake: 100, payoutPercent: 0.85, profitLoss: 85, result: "WIN" as const },
      { stake: 100, payoutPercent: 0.85, profitLoss: -100, result: "LOSS" as const },
      { stake: 100, payoutPercent: 0.85, profitLoss: 85, result: "WIN" as const },
      { stake: 100, payoutPercent: 0.85, profitLoss: -100, result: "LOSS" as const },
    ];
    // returns: 0.85, -1, 0.85, -1 → mean=-0.075, sd=0.92871…
    const rets = [0.85, -1, 0.85, -1];
    const mean = rets.reduce((a, b) => a + b, 0) / 4;
    const sd = Math.sqrt(rets.reduce((a, r) => a + (r - mean) ** 2, 0) / 4);
    return consistencyScore(t as never);
  })(),
  (() => {
    const rets = [0.85, -1, 0.85, -1];
    const mean = rets.reduce((a, b) => a + b, 0) / 4;
    return mean / Math.sqrt(rets.reduce((a, r) => a + (r - mean) ** 2, 0) / 4);
  })(),
  1e-12,
);

// ── 7. Balance recompute ────────────────────────────────────────────────────
check(
  "balance: 1000 +500dep -200wd +85 -50 = 1335",
  recomputeAccountBalance(
    1000,
    [
      { type: "DEPOSIT", amount: 500 },
      { type: "WITHDRAWAL", amount: 200 },
    ],
    [{ profitLoss: 85 }, { profitLoss: -50 }],
  ).toString(),
  "1335",
);
check(
  "signed WITHDRAWAL 200 = -200",
  signedTransactionAmount({ type: "WITHDRAWAL", amount: 200 }).toString(),
  "-200",
);
check(
  "signed ADJUSTMENT keeps sign",
  signedTransactionAmount({ type: "ADJUSTMENT", amount: -37.5 }).toString(),
  "-37.5",
);
const walk = equityWalk(1000, [
  { profitLoss: 85, openedAt: new Date("2026-01-02") },
  { profitLoss: -50, openedAt: new Date("2026-01-01") },
]);
// Chronological order: Jan 1 (-50) → 950, then Jan 2 (+85) → 1035.
check("equityWalk chronological: [950, 1035]", walk.map((d) => d.toString()).join(","), "950,1035");
check(
  "reconcileDifference(broker 900, books 950) = -50",
  reconcileDifference(950, 900).toString(),
  "-50",
);

// ── 8. Monte Carlo determinism ──────────────────────────────────────────────
const rngA = (() => {
  let a = 12345 >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
})();
const s1 = simulateOnce(1000, 50, 0.55, 0.85, DEFAULT_CONFIGS.FIXED_AMOUNT, rngA, 0);
const rngB = (() => {
  let a = 12345 >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
})();
const s2 = simulateOnce(1000, 50, 0.55, 0.85, DEFAULT_CONFIGS.FIXED_AMOUNT, rngB, 0);
check(
  "Monte Carlo seeded determinism",
  s1.endingBalance === s2.endingBalance && s1.ruined === s2.ruined,
  true,
);
// FIXED_AMOUNT 10, 50 trades, winRate 0.55: independent expected balance = 1000 + 50 trades EV… verify by replay
const replay = (() => {
  let bal = 1000;
  const r = rngA2();
  for (let i = 0; i < 50; i++) {
    const roll = r();
    if (roll < 0.55) bal += 10 * 0.85;
    else if (roll >= 0.57) bal -= 10;
  }
  return bal;
})();
function rngA2() {
  let a = 12345 >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
check("Monte Carlo hand-replay of 50 trades matches", s1.endingBalance, replay, 1e-9);

console.log(`\n==== RESULT: ${pass} passed, ${fail} failed ====`);
process.exit(fail > 0 ? 1 : 0);
