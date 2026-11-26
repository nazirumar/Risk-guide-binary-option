/**
 * Phase 15 — Trading psychology & behavior tracker schema + behavioral
 * analytics engine (spec §5/§6). Pure + deterministic.
 *
 * PRIVACY + HONESTY (§5/§20): behavioral records are optional and private.
 * All analytics gate on MINIMUM SAMPLE SIZES, and every result carries the
 * correlation≠causation note — an emotion never "causes" a loss merely by
 * co-occurring (§6). Nothing here is a medical/psychological diagnosis.
 */
import { z } from "zod";

// ─── §5 Tracker vocabulary ───────────────────────────────────────────────────

export const EMOTIONAL_STATES = [
  "CALM",
  "CONFIDENT",
  "FOCUSED",
  "ANXIOUS",
  "FEARFUL",
  "FRUSTRATED",
  "IMPATIENT",
  "OVERCONFIDENT",
  "TIRED",
  "DISTRACTED",
] as const;
export type EmotionalState = (typeof EMOTIONAL_STATES)[number];

export const MOTIVATIONS = [
  "VALID_SETUP",
  "FOMO",
  "REVENGE",
  "RECOVERY",
  "BOREDOM",
  "IMPULSIVE",
  "NEWS_REACTION",
  "FOLLOWING_PLAN",
] as const;
export type Motivation = (typeof MOTIVATIONS)[number];

export const DISCIPLINE_QUESTIONS = [
  "FOLLOWED_PLAN",
  "RESPECTED_STOP",
  "RESPECTED_RISK_LIMITS",
  "ENTERED_WITHOUT_CONFIRMATION",
  "OVERTRADED",
  "CLOSED_ON_FEAR",
  "INCREASED_RISK_AFTER_LOSS",
] as const;
export type DisciplineQuestion = (typeof DISCIPLINE_QUESTIONS)[number];
/** true = yes (disciplined for positive questions / violation for negative). */
export type DisciplineAnswer = boolean | "UNSURE";

export const behaviorLogSchema = z.object({
  tradeId: z.string().cuid().nullable().default(null),
  /** BEFORE_TRADE | AFTER_TRADE | STANDALONE */
  timing: z.enum(["BEFORE_TRADE", "AFTER_TRADE", "STANDALONE"]).default("AFTER_TRADE"),
  emotionalState: z.enum(EMOTIONAL_STATES).nullable().default(null),
  motivation: z.enum(MOTIVATIONS).nullable().default(null),
  disciplineAnswers: z
    .array(
      z.object({
        question: z.enum(DISCIPLINE_QUESTIONS),
        answer: z.union([z.boolean(), z.literal("UNSURE")]),
      }),
    )
    .max(DISCIPLINE_QUESTIONS.length)
    .default([])
    .transform(
      (arr) =>
        Object.fromEntries(arr.map((a) => [a.question, a.answer])) as Partial<
          Record<DisciplineQuestion, boolean | "UNSURE">
        >,
    ),
  tags: z.array(z.string().min(1).max(40)).max(20).default([]),
  notes: z.string().max(4000).default(""),
  /** ISO date the entry refers to (timezone-safe day bucket). */
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
export type BehaviorLogInput = z.output<typeof behaviorLogSchema>;

// ─── §6 Behavioral analytics ─────────────────────────────────────────────────

export interface BehavioralTrade {
  /** Join key: trade id (when the log is tied to a trade). */
  tradeId: string | null;
  emotionalState: EmotionalState | null;
  motivation: Motivation | null;
  disciplineAnswers: Partial<Record<DisciplineQuestion, boolean | "UNSURE">>;
  /** Outcome metrics of the linked trade (null when the log is standalone). */
  netPnl: number | null;
  rMultiple: number | null;
  holdingMs: number | null;
  /** Consecutive losses BEFORE this trade (from the chronological ledger). */
  consecutiveLossesBefore: number;
  /** Consecutive wins BEFORE this trade. */
  consecutiveWinsBefore: number;
  /** Trades taken earlier the same day (overtrading context). */
  dayTradeIndex: number;
  /** Entry session (journal classification). */
  session: string | null;
  entryTime: number;
}

export interface BehaviorGroupStat {
  key: string;
  trades: number;
  wins: number;
  winRatePercent: number | null;
  averageR: number | null;
  expectancy: number | null;
  netPnl: number | null;
  averageWin: number | null;
  averageLoss: number | null;
  maxDrawdown: number | null; // currency-space sub-curve
  averageHoldingMs: number | null;
  planAdherenceRate: number | null; // share FOLLOWED_PLAN=true
  ruleViolationRate: number | null;
  reliability: string;
}

export interface BehaviorAnalyticsResult {
  byEmotion: BehaviorGroupStat[];
  byMotivation: BehaviorGroupStat[];
  afterConsecutiveLosses: BehaviorGroupStat[]; // buckets: 0, 1-2, 3+
  afterConsecutiveWins: BehaviorGroupStat[];
  byDayTradeIndex: { earlyDay: BehaviorGroupStat; lateDay: BehaviorGroupStat };
  planFollowed: BehaviorGroupStat | null;
  planNotFollowed: BehaviorGroupStat | null;
  discipline: {
    followedPlanRate: number | null;
    stopRespectedRate: number | null;
    riskLimitsRespectedRate: number | null;
    violationFrequency: number | null;
  };
  issues: string[];
  disclaimer: string;
}

/** Minimum linked trades for a group's statistics to be reported (§6). */
export const MIN_GROUP_SAMPLE = 5;

function groupStat(key: string, trades: BehavioralTrade[]): BehaviorGroupStat {
  const linked = trades.filter((t) => t.rMultiple != null || t.netPnl != null);
  const rVals = linked.map((t) => t.rMultiple).filter((r): r is number => r != null);
  const pnls = linked.map((t) => t.netPnl).filter((p): p is number => p != null);
  const wins = pnls.filter((p) => p > 0);
  const losses = pnls.filter((p) => p < 0);
  let equity = 0;
  let peak = 0;
  let maxDd = 0;
  for (const t of [...linked].sort((a, b) => a.entryTime - b.entryTime)) {
    equity += t.netPnl ?? 0;
    peak = Math.max(peak, equity);
    maxDd = Math.max(maxDd, peak - equity);
  }
  const adherenceAnswers = linked
    .map((t) => t.disciplineAnswers.FOLLOWED_PLAN)
    .filter((a): a is boolean => a === true);
  const violations = linked.map((t) => {
    const negative = [
      t.disciplineAnswers.ENTERED_WITHOUT_CONFIRMATION,
      t.disciplineAnswers.OVERTRADED,
      t.disciplineAnswers.CLOSED_ON_FEAR,
      t.disciplineAnswers.INCREASED_RISK_AFTER_LOSS,
    ];
    const positive = [
      t.disciplineAnswers.FOLLOWED_PLAN,
      t.disciplineAnswers.RESPECTED_STOP,
      t.disciplineAnswers.RESPECTED_RISK_LIMITS,
    ];
    return negative.some((a) => a === true) || positive.some((a) => a === false);
  });
  const holding = linked.map((t) => t.holdingMs).filter((h): h is number => h != null);
  return {
    key,
    trades: linked.length,
    wins: wins.length,
    winRatePercent: pnls.length > 0 ? Math.round((wins.length / pnls.length) * 1000) / 10 : null,
    averageR:
      rVals.length > 0
        ? Math.round((rVals.reduce((a, b) => a + b, 0) / rVals.length) * 1000) / 1000
        : null,
    expectancy:
      pnls.length > 0
        ? Math.round((pnls.reduce((a, b) => a + b, 0) / pnls.length) * 100) / 100
        : null,
    netPnl: pnls.length > 0 ? Math.round(pnls.reduce((a, b) => a + b, 0) * 100) / 100 : null,
    averageWin:
      wins.length > 0
        ? Math.round((wins.reduce((a, b) => a + b, 0) / wins.length) * 100) / 100
        : null,
    averageLoss:
      losses.length > 0
        ? Math.round((losses.reduce((a, b) => a + b, 0) / losses.length) * 100) / 100
        : null,
    maxDrawdown: maxDd > 0 ? Math.round(maxDd * 100) / 100 : null,
    averageHoldingMs:
      holding.length > 0 ? Math.round(holding.reduce((a, b) => a + b, 0) / holding.length) : null,
    planAdherenceRate:
      linked.length > 0 ? Math.round((adherenceAnswers.length / linked.length) * 1000) / 10 : null,
    ruleViolationRate:
      linked.length > 0
        ? Math.round((violations.filter(Boolean).length / linked.length) * 1000) / 10
        : null,
    reliability:
      linked.length < MIN_GROUP_SAMPLE
        ? `INSUFFICIENT_SAMPLE — only ${linked.length} linked trade(s) (< ${MIN_GROUP_SAMPLE}); treat as anecdote, not statistics`
        : `${linked.length} linked trades`,
  };
}

function bucketStreak(trades: BehavioralTrade[], kind: "losses" | "wins"): BehaviorGroupStat[] {
  const field = kind === "losses" ? "consecutiveLossesBefore" : "consecutiveWinsBefore";
  const buckets: { key: string; min: number; max: number }[] = [
    { key: kind === "losses" ? "0 losses before" : "0 wins before", min: 0, max: 0 },
    { key: kind === "losses" ? "1-2 losses before" : "1-2 wins before", min: 1, max: 2 },
    {
      key: kind === "losses" ? "3+ losses before" : "3+ wins before",
      min: 3,
      max: Number.MAX_SAFE_INTEGER,
    },
  ];
  return buckets
    .map((b) =>
      groupStat(
        b.key,
        trades.filter((t) => t[field] >= b.min && t[field] <= b.max),
      ),
    )
    .filter((s) => s.trades > 0);
}

/** Deterministic behavioral breakdown (§6). Standalone logs (no trade link)
 *  are counted in `issues` and excluded from outcome stats — never mixed. */
export function analyzeBehavior(trades: BehavioralTrade[]): BehaviorAnalyticsResult {
  const issues: string[] = [];
  const linked = trades.filter((t) => t.tradeId != null);
  const standalone = trades.length - linked.length;
  if (standalone > 0)
    issues.push(
      `${standalone} behavioral log(s) have no linked trade — excluded from outcome statistics.`,
    );
  const totalLinked = linked.length;
  const disclaimer =
    "Behavioral statistics describe CO-OCCURRENCE between recorded states and outcomes. They are descriptive research correlations — NOT causal claims and NOT medical or psychological diagnoses. An emotion never 'causes' a loss merely because the two occurred together.";
  if (totalLinked < MIN_GROUP_SAMPLE) {
    issues.push(
      `Only ${totalLinked} trade-linked behavioral record(s) — group statistics require at least ${MIN_GROUP_SAMPLE} to be reported.`,
    );
    return {
      byEmotion: [],
      byMotivation: [],
      afterConsecutiveLosses: [],
      afterConsecutiveWins: [],
      byDayTradeIndex: {
        earlyDay: groupStat("first 3 trades of the day", []),
        lateDay: groupStat("after the first 3 trades", []),
      },
      planFollowed: null,
      planNotFollowed: null,
      discipline: {
        followedPlanRate: null,
        stopRespectedRate: null,
        riskLimitsRespectedRate: null,
        violationFrequency: null,
      },
      issues,
      disclaimer,
    };
  }
  const planFollowed = groupStat(
    "plan followed",
    linked.filter((t) => t.disciplineAnswers.FOLLOWED_PLAN === true),
  );
  const planNotFollowed = groupStat(
    "plan NOT followed",
    linked.filter((t) => t.disciplineAnswers.FOLLOWED_PLAN === false),
  );
  const followedRate =
    linked.filter((t) => t.disciplineAnswers.FOLLOWED_PLAN === true).length / totalLinked;
  const stopRate =
    linked.filter((t) => t.disciplineAnswers.RESPECTED_STOP !== false).length / totalLinked;
  const riskRate =
    linked.filter((t) => t.disciplineAnswers.RESPECTED_RISK_LIMITS !== false).length / totalLinked;
  return {
    byEmotion: [
      ...new Set(linked.map((t) => t.emotionalState).filter((e): e is EmotionalState => e != null)),
    ]
      .map((e) =>
        groupStat(
          e,
          linked.filter((t) => t.emotionalState === e),
        ),
      )
      .filter((s) => s.trades > 0)
      .sort((a, b) => b.trades - a.trades),
    byMotivation: [
      ...new Set(linked.map((t) => t.motivation).filter((m): m is Motivation => m != null)),
    ]
      .map((m) =>
        groupStat(
          m,
          linked.filter((t) => t.motivation === m),
        ),
      )
      .filter((s) => s.trades > 0)
      .sort((a, b) => b.trades - a.trades),
    afterConsecutiveLosses: bucketStreak(linked, "losses"),
    afterConsecutiveWins: bucketStreak(linked, "wins"),
    byDayTradeIndex: {
      earlyDay: groupStat(
        "first 3 trades of the day",
        linked.filter((t) => t.dayTradeIndex < 3),
      ),
      lateDay: groupStat(
        "after the first 3 trades",
        linked.filter((t) => t.dayTradeIndex >= 3),
      ),
    },
    planFollowed: planFollowed.trades >= MIN_GROUP_SAMPLE ? planFollowed : null,
    planNotFollowed: planNotFollowed.trades >= MIN_GROUP_SAMPLE ? planNotFollowed : null,
    discipline: {
      followedPlanRate: Math.round(followedRate * 1000) / 10,
      stopRespectedRate: Math.round(stopRate * 1000) / 10,
      riskLimitsRespectedRate: Math.round(riskRate * 1000) / 10,
      violationFrequency:
        Math.round(
          (linked.filter((t) => {
            const negative = [
              t.disciplineAnswers.ENTERED_WITHOUT_CONFIRMATION,
              t.disciplineAnswers.OVERTRADED,
              t.disciplineAnswers.CLOSED_ON_FEAR,
              t.disciplineAnswers.INCREASED_RISK_AFTER_LOSS,
            ];
            const positive = [
              t.disciplineAnswers.FOLLOWED_PLAN,
              t.disciplineAnswers.RESPECTED_STOP,
              t.disciplineAnswers.RESPECTED_RISK_LIMITS,
            ];
            return negative.some((a) => a === true) || positive.some((a) => a === false);
          }).length /
            totalLinked) *
            1000,
        ) / 10,
    },
    issues,
    disclaimer,
  };
}

/** Enrich a chronological ledger with streak/day-index context (pure). */
export function withBehaviorContext<
  T extends {
    tradeId: string;
    netPnl: number | null;
    entryTime: number;
    disciplineAnswers?: Partial<Record<DisciplineQuestion, boolean | "UNSURE">>;
  },
>(
  rows: T[],
): (T & {
  consecutiveLossesBefore: number;
  consecutiveWinsBefore: number;
  dayTradeIndex: number;
})[] {
  const sorted = [...rows].sort((a, b) => a.entryTime - b.entryTime);
  let losses = 0;
  let wins = 0;
  let lastDay = "";
  let dayIdx = 0;
  return sorted.map((t) => {
    const day = new Date(t.entryTime).toISOString().slice(0, 10);
    if (day !== lastDay) {
      lastDay = day;
      dayIdx = 0;
    }
    const out = {
      ...t,
      consecutiveLossesBefore: losses,
      consecutiveWinsBefore: wins,
      dayTradeIndex: dayIdx++,
    };
    if (t.netPnl != null && t.netPnl > 0) {
      wins++;
      losses = 0;
    } else if (t.netPnl != null && t.netPnl < 0) {
      losses++;
      wins = 0;
    }
    return out;
  });
}
