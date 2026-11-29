/**
 * Phase 15 — Performance coaching engine (§13) + AI coaching integration
 * (§14). The DETERMINISTIC insight generator is the source of truth: every
 * insight carries title/explanation/supporting metrics/sample size/period/
 * evidence level/suggested action/limitations. AI only REWORDS verified
 * deterministic insights (or produces plainly-labeled narrative summaries)
 * — it never invents metrics; when no AI provider is configured the
 * deterministic output IS the coach (§14.7).
 */
import { z } from "zod";
import type { AnalyticsTrade, PerfSummary } from "./analytics";
import { breakdown, summarizePerformance } from "./analytics";
import type { BehaviorAnalyticsResult, BehaviorGroupStat } from "./behavior";

export const EVIDENCE_LEVELS = ["SUGGESTIVE", "MODERATE", "STRONG"] as const;
export type EvidenceLevel = (typeof EVIDENCE_LEVELS)[number];

export interface CoachingInsight {
  id: string;
  title: string;
  explanation: string;
  metrics: Record<string, number | string | null>;
  sampleSize: number;
  period: string;
  evidence: EvidenceLevel;
  suggestedAction: string;
  limitations: string;
}

export interface CoachingContext {
  trades: AnalyticsTrade[];
  /** Optional behavioral breakdown from §6. */
  behavior: BehaviorAnalyticsResult | null;
  /** Optional mistake counts by type (§7). */
  mistakeCounts: Record<string, number>;
  rulebookSessions: string[];
  rulebookMaxTradesPerDay: number | null;
  windowTrades: number; // e.g. last 30 for the §13 example framing
  periodStartIso: string;
  periodEndIso: string;
}

const MIN_SAMPLE = 8;
const MIN_SPLIT_SAMPLE = 5;
const LIMITATIONS =
  "Descriptive statistics over YOUR recorded journal data — correlation, not causation; small samples are flagged; no guarantee of improved profitability; not financial advice.";

function level(sampleA: number, sampleB: number): EvidenceLevel {
  if (sampleA >= 20 && sampleB >= 20) return "STRONG";
  if (sampleA >= MIN_SPLIT_SAMPLE * 2 && sampleB >= MIN_SPLIT_SAMPLE) return "MODERATE";
  return "SUGGESTIVE";
}

/**
 * Deterministic, evidence-gated insight generation (§13). Every rule requires
 * adequate sample sizes on BOTH sides of a comparison; nothing is manufactured
 * when data is thin (§13: "Do not manufacture insights when there is
 * insufficient data").
 */
export function generateCoachingInsights(ctx: CoachingContext): {
  insights: CoachingInsight[];
  summary: PerfSummary | null;
  note: string;
} {
  const insights: CoachingInsight[] = [];
  const summary = summarizePerformance(ctx.trades);
  const period = `${ctx.periodStartIso} → ${ctx.periodEndIso}`;
  const closed = ctx.trades.filter((t) => t.status !== "OPEN");

  if (summary.closedTrades < MIN_SAMPLE) {
    return {
      insights: [],
      summary,
      note: `Only ${summary.closedTrades} closed trade(s) in the journal window — coaching requires at least ${MIN_SAMPLE} closed trades before any pattern is reported No manufactured insights are reported. ${LIMITATIONS}`,
    };
  }

  const avgR = (arr: AnalyticsTrade[]): number | null => {
    const rs = arr.map((t) => t.rMultiple).filter((r): r is number => r != null);
    return rs.length > 0
      ? Math.round((rs.reduce((a, b) => a + b, 0) / rs.length) * 1000) / 1000
      : null;
  };
  const net = (arr: AnalyticsTrade[]): number =>
    Math.round(arr.reduce((s, t) => s + t.netPnl, 0) * 100) / 100;

  // 1) Early-entry / no-confirmation vs confirmation-checklist (the §13 example).
  const early = closed.filter(
    (t) => t.mistakeTypes.includes("EARLY_ENTRY") || t.mistakeTypes.includes("NO_CONFIRMATION"),
  );
  const cleanEntries = closed.filter(
    (t) => !t.mistakeTypes.includes("EARLY_ENTRY") && !t.mistakeTypes.includes("NO_CONFIRMATION"),
  );
  if (early.length >= MIN_SPLIT_SAMPLE && cleanEntries.length >= MIN_SPLIT_SAMPLE) {
    const earlyR = avgR(early);
    const cleanR = avgR(cleanEntries);
    if (earlyR != null && cleanR != null && earlyR < cleanR) {
      insights.push({
        id: "early-entry-underperforms",
        title: "Entries without confirmation underperform your confirmed entries",
        explanation: `Across the journal window, trades marked as early/no-confirmation entries averaged ${earlyR}R vs ${cleanR}R for entries that followed your confirmation checklist.`,
        metrics: {
          averageREarly: earlyR,
          averageRClean: cleanR,
          earlyTrades: early.length,
          cleanTrades: cleanEntries.length,
        },
        sampleSize: early.length + cleanEntries.length,
        period,
        evidence: level(early.length, cleanEntries.length),
        suggestedAction:
          "Review your entry confirmation rules; consider making the checklist a hard pre-entry step in the rulebook.",
        limitations: LIMITATIONS,
      });
    }
  }

  // 2) Session performance (§13: "You perform better during a particular session").
  const sessionRows = breakdown(ctx.trades, "session").filter(
    (r) => r.trades >= MIN_SPLIT_SAMPLE && r.netPnl != null,
  );
  if (sessionRows.length >= 2) {
    const best = sessionRows[0];
    const rest = sessionRows.slice(1);
    const restAvg = rest.reduce((s, r) => s + (r.expectancy ?? 0), 0) / rest.length;
    if (best.expectancy != null && best.expectancy > restAvg && best.expectancy > 0) {
      insights.push({
        id: "session-edge",
        title: `Your best performance comes from the ${best.key} session`,
        explanation: `${best.key} trades average ${best.expectancy} expectancy over ${best.trades} trades; the other sessions average ${Math.round(restAvg * 100) / 100}.`,
        metrics: {
          bestSession: best.key,
          bestExpectancy: best.expectancy,
          bestTrades: best.trades,
          otherSessionsAverage: Math.round(restAvg * 100) / 100,
        },
        sampleSize: sessionRows.reduce((s, r) => s + r.trades, 0),
        period,
        evidence: level(best.trades, best.trades),
        suggestedAction:
          "Consider concentrating your strategy sessions on this window (rulebook preferred sessions), or paper-trade the other sessions before sizing up.",
        limitations: LIMITATIONS,
      });
    }
  }

  // 3) Risk increases after consecutive losses (behavior §6 buckets).
  if (ctx.behavior) {
    const afterLosses = ctx.behavior.afterConsecutiveLosses.find((s) => s.key.startsWith("3+"));
    const baseline = ctx.behavior.afterConsecutiveLosses.find((s) => s.key.startsWith("0"));
    if (
      afterLosses &&
      baseline &&
      afterLosses.trades >= MIN_SPLIT_SAMPLE &&
      baseline.trades >= MIN_SPLIT_SAMPLE
    ) {
      insights.push({
        id: "risk-after-losses",
        title: "Your behavior changes after consecutive losses",
        explanation: `Trades taken after 3+ consecutive losses show rule-violation rate ${afterLosses.ruleViolationRate ?? "n/a"}% vs ${baseline.ruleViolationRate ?? "n/a"}% after clean periods (net ${afterLosses.netPnl ?? 0} across ${afterLosses.trades} such trades).`,
        metrics: {
          violationRateAfter3PlusLosses: afterLosses.ruleViolationRate,
          violationRateBaseline: baseline.ruleViolationRate,
          tradesAfter3PlusLosses: afterLosses.trades,
          netAfter3PlusLosses: afterLosses.netPnl,
        },
        sampleSize: afterLosses.trades + baseline.trades,
        period,
        evidence: level(afterLosses.trades, baseline.trades),
        suggestedAction:
          "Add a cooldown rule after 2 consecutive losses (rulebook); the risk engine cannot read emotions, but your journal can flag the pattern.",
        limitations: LIMITATIONS,
      });
    }
  }

  // 4) Premature exits of winners (mistake + plan data).
  const premature = closed.filter(
    (t) => t.mistakeTypes.includes("PREMATURE_EXIT") || t.mistakeTypes.includes("TARGET_IGNORED"),
  );
  if (premature.length >= MIN_SPLIT_SAMPLE) {
    const winnersPremature = premature.filter((t) => t.netPnl > 0).length;
    insights.push({
      id: "premature-exits",
      title: "You frequently close winning trades before the planned target",
      explanation: `${premature.length} closed trades exited before the planned target (${winnersPremature} of them still profitable) — potential unrealized R left on the table.`,
      metrics: {
        prematureExits: premature.length,
        stillProfitable: winnersPremature,
        totalTrades: closed.length,
      },
      sampleSize: premature.length,
      period,
      evidence: level(premature.length, premature.length),
      suggestedAction:
        "For trades where the thesis is intact, consider partial exits instead of full early closes; review the exit-mistake rows in your journal.",
      limitations: LIMITATIONS,
    });
  }

  // 5) Disproportionate drawdown contributor (instrument).
  const instrRows = breakdown(ctx.trades, "instrument").filter((r) => r.trades >= MIN_SPLIT_SAMPLE);
  if (instrRows.length >= 2) {
    const worst = instrRows.reduce((w, r) => (r.netPnl < w.netPnl ? r : w), instrRows[0]);
    const totalNet = summary.netPnl;
    if (worst.netPnl < 0 && totalNet > 0 && Math.abs(worst.netPnl) > totalNet * 0.5) {
      insights.push({
        id: "drawdown-concentrated",
        title: `One instrument contributes disproportionately to your losses: ${worst.key}`,
        explanation: `${worst.key} lost ${worst.netPnl} over ${worst.trades} trades while your overall net was +${totalNet}.`,
        metrics: {
          instrument: worst.key,
          netLoss: worst.netPnl,
          trades: worst.trades,
          overallNet: totalNet,
        },
        sampleSize: worst.trades,
        period,
        evidence: level(worst.trades, worst.trades),
        suggestedAction:
          "Either refine (or pause) this instrument in the planner until the setup statistics improve, or isolate it to its own research allocation.",
        limitations: LIMITATIONS,
      });
    }
  }

  // 6) Best strategy has insufficient sample (§13: insufficient sample size).
  const stratRows = breakdown(ctx.trades, "strategy").filter((r) => r.key !== "unassigned");
  const bestStrategy = stratRows.reduce<(typeof stratRows)[number] | null>(
    (b, r) => (b == null || r.netPnl > b.netPnl ? r : b),
    null,
  );
  if (
    bestStrategy &&
    bestStrategy.trades >= MIN_SAMPLE &&
    bestStrategy.trades < 30 &&
    bestStrategy.netPnl > 0
  ) {
    insights.push({
      id: "best-strategy-small-sample",
      title: "Your most profitable strategy has an insufficient sample size",
      explanation: `${bestStrategy.key} shows ${bestStrategy.netPnl} net over only ${bestStrategy.trades} trades (${bestStrategy.reliability}).`,
      metrics: {
        strategy: bestStrategy.key,
        net: bestStrategy.netPnl,
        trades: bestStrategy.trades,
      },
      sampleSize: bestStrategy.trades,
      period,
      evidence: "SUGGESTIVE",
      suggestedAction:
        "Keep risking normal size; do not scale up until the strategy accumulates ≥30 recorded trades.",
      limitations: LIMITATIONS,
    });
  }

  // 7) Plan-adherence trend improvement (§13: adherence improved over the month).
  const half = Math.floor(closed.length / 2);
  if (closed.length >= 20 && half >= MIN_SPLIT_SAMPLE) {
    const older = closed.slice(0, half);
    const recent = closed.slice(half);
    const adherent = (arr: AnalyticsTrade[]): number =>
      arr.filter((t) => t.planFollowed === true).length /
      Math.max(1, arr.filter((t) => t.planFollowed != null).length);
    const oldRate = adherent(older);
    const newRate = adherent(recent);
    if (newRate > oldRate + 0.1) {
      insights.push({
        id: "adherence-improving",
        title: "Your plan adherence is improving",
        explanation: `Plan adherence rose from ${Math.round(oldRate * 100)}% (older half of the window) to ${Math.round(newRate * 100)}% (recent half).`,
        metrics: {
          olderAdherence: Math.round(oldRate * 100),
          recentAdherence: Math.round(newRate * 100),
        },
        sampleSize: closed.length,
        period,
        evidence: level(recent.length, older.length),
        suggestedAction:
          "Keep the review cadence; the improvement is exactly what the daily-review workflow is designed to reinforce.",
        limitations: LIMITATIONS,
      });
    }
  }

  // 8) Mistake hotspots from §7 counts.
  const hotMistakes = Object.entries(ctx.mistakeCounts)
    .filter(([, c]) => c >= MIN_SPLIT_SAMPLE)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3);
  for (const [type, count] of hotMistakes) {
    insights.push({
      id: `mistake-hotspot-${type}`,
      title: `Recurring mistake: ${type.toLowerCase().replace(/_/g, " ")}`,
      explanation: `${count} recorded occurrence(s) in the window — the most frequent categories are visible in the mistake breakdown.`,
      metrics: { count, windowTrades: ctx.windowTrades },
      sampleSize: count,
      period,
      evidence: count >= 20 ? "STRONG" : "MODERATE",
      suggestedAction:
        "Turn this into a checklist item in the review workflow so every affected trade gets an explicit post-mortem.",
      limitations: LIMITATIONS,
    });
  }

  return {
    insights,
    summary,
    note:
      insights.length === 0
        ? `No pattern met the evidence thresholds in this window (${summary.closedTrades} closed trades). That is a valid result — not enough data yet. ${LIMITATIONS}`
        : `${insights.length} evidence-gated insight(s). ${LIMITATIONS}`,
  };
}

// ─── §14 AI integration ──────────────────────────────────────────────────────

export const AI_COACH_SYSTEM_PROMPT = `You are RiskGuard's trading-journal coach. You receive VERIFIED deterministic statistics from the user's own private journal (counts, R-multiples, adherence rates) plus pre-computed insights. Rules: NEVER invent trades, numbers or events; NEVER contradict the given statistics; describe patterns only from the data provided; distinguish facts (from the journal) from suggestions (yours); do not make trading or risk decisions and never override risk limits; do not present anything as a forecast of future profitability; keep a supportive, professional tone; be concise.`;

export function buildAiCoachPrompt(
  summary: PerfSummary,
  insights: CoachingInsight[],
  behavior: BehaviorAnalyticsResult | null,
  task: "SUMMARY" | "REVIEW" | "WEEKLY",
): string {
  const payload = {
    task,
    journalStats: {
      closedTrades: summary.closedTrades,
      winRatePercent: summary.winRatePercent,
      netPnl: summary.netPnl,
      profitFactor: summary.profitFactor,
      expectancy: summary.expectancy,
      averageR: summary.averageR,
      maxDrawdown: summary.maxDrawdown,
      planAdherenceRate: null,
    },
    deterministicInsights: insights.map((i) => ({
      title: i.title,
      explanation: i.explanation,
      evidence: i.evidence,
      sampleSize: i.sampleSize,
    })),
    behaviorHighlights: behavior
      ? {
          followedPlanRate: behavior.discipline.followedPlanRate,
          topEmotions: behavior.byEmotion.slice(0, 3).map((b: BehaviorGroupStat) => ({
            key: b.key,
            trades: b.trades,
            winRate: b.winRatePercent,
          })),
        }
      : null,
    instruction:
      task === "WEEKLY"
        ? "Write a plain-language weekly behavior summary (max 220 words). Facts section, then suggestions section, clearly separated."
        : task === "REVIEW"
          ? "Suggest 3 reflective questions the trader should answer in their next trade review, based ONLY on the given statistics."
          : "Explain the performance patterns above in plain language (max 200 words). Facts section, then suggestions section.",
  };
  return JSON.stringify(payload);
}

export interface AiCoachResult {
  aiUsed: boolean;
  narrative: string;
  provider: string | null;
  disclaimer: string;
}

const FALLBACK_DISCLAIMER =
  "Deterministic summary (AI provider unavailable) — generated from your verified journal statistics only.";

/** §14.7: deterministic fallback when the AI provider is unavailable. */
export function deterministicFallbackNarrative(
  summary: PerfSummary,
  insights: CoachingInsight[],
): AiCoachResult {
  const lines = [
    "FACTS (from your journal):",
    `- ${summary.closedTrades} closed trades · win rate ${summary.winRatePercent ?? "n/a"}% · net ${summary.netPnl} · PF ${summary.profitFactor ?? "n/a"} · avg R ${summary.averageR ?? "n/a"} · max DD ${summary.maxDrawdown ?? "n/a"}`,
    ...(insights.length > 0
      ? insights.map((i) => `- ${i.title} (${i.evidence}, n=${i.sampleSize})`)
      : ["- No evidence-gated patterns yet."]),
    "",
    "SUGGESTIONS (heuristic, not facts):",
    ...insights.slice(0, 3).map((i) => `- ${i.suggestedAction}`),
  ];
  return {
    aiUsed: false,
    narrative: lines.join("\n"),
    provider: null,
    disclaimer: FALLBACK_DISCLAIMER,
  };
}

/** Narrate via the configured AIProvider; fall back deterministically (§14). */
export async function narrateWithAi(
  getProvider: () => {
    complete(
      prompt: string,
      systemPrompt: string,
      options?: { maxTokens?: number },
    ): Promise<string>;
  } | null,
  summary: PerfSummary,
  insights: CoachingInsight[],
  behavior: BehaviorAnalyticsResult | null,
  task: "SUMMARY" | "REVIEW" | "WEEKLY",
): Promise<AiCoachResult> {
  const provider = getProvider();
  const disclaimer =
    "AI narrative is generated from the verified journal statistics above; suggestions are not facts and not forecasts.";
  if (!provider) return deterministicFallbackNarrative(summary, insights);
  try {
    const raw = await provider.complete(
      buildAiCoachPrompt(summary, insights, behavior, task),
      AI_COACH_SYSTEM_PROMPT,
      { maxTokens: 700 },
    );
    return { aiUsed: true, narrative: raw.slice(0, 4000), provider: "groq", disclaimer };
  } catch {
    return {
      ...deterministicFallbackNarrative(summary, insights),
      disclaimer: `${FALLBACK_DISCLAIMER} (AI call failed)`,
    };
  }
}

export const coachingWindowSchema = z.object({
  days: z.number().int().min(7).max(365).default(30),
});
