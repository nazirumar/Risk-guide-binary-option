/**
 * Phase 8 — News-risk rule for the Phase 4 forex risk engine (spec §8).
 *
 * The risk engine remains AUTHORITATIVE: the news result is folded in as one
 * more rule evaluation — it can never bypass or weaken other checks, and the
 * Binary Options path is untouched. Configurability (§7/§8):
 *   - NewsRiskSettings.riskEngineMode: OFF (rule not evaluated), WARN, BLOCK;
 *   - the forex profile's ruleOverrides.NEWS_BLACKOUT can harden (WARN→BLOCK)
 *     or disable the rule entirely (global risk profile wins).
 */
import type { ForexRiskProfileConfig } from "@/lib/forex-risk";
import type { NewsRiskDecision } from "@/lib/calendar";
import { evaluateNewsRiskForInstrument, getNewsRiskSettings } from "./service";

export interface NewsRuleEvaluation {
  evaluations: {
    code: "NEWS_BLACKOUT" | "NEWS_CALENDAR_UNAVAILABLE";
    fired: boolean;
    action: "WARN" | "BLOCK";
    message: string;
    details?: Record<string, string>;
  }[];
  assumptions: string[];
  decision: NewsRiskDecision | null;
}

/**
 * Evaluate the news rule for ONE proposal (evaluated "now" — the engine's
 * trade-time semantics). The planner separately snapshots news risk at the
 * PLANNED entry time (§9) — both are shown to the trader. Settings load ONCE.
 */
export async function evaluateNewsRuleForProposal(
  userId: string,
  symbol: string,
  profileConfig: ForexRiskProfileConfig,
  now: Date,
): Promise<NewsRuleEvaluation> {
  const settings = await getNewsRiskSettings(userId);

  // User mode OFF → the news rule is not part of the engine decision (§8).
  if (!settings.enabled || settings.riskEngineMode === "OFF") {
    return { evaluations: [], assumptions: [], decision: null };
  }
  // Global profile override can disable the rule entirely (profile wins).
  if (profileConfig.ruleOverrides.NEWS_BLACKOUT?.enabled === false) {
    return {
      evaluations: [],
      assumptions: ["News-risk rule disabled by the forex risk profile override."],
      decision: null,
    };
  }

  const context = await evaluateNewsRiskForInstrument(userId, symbol, now, undefined, settings);
  const decision = context.decision;
  const assumptions = [
    `News-risk evaluation (${decision.outcome}, severity ${decision.severity}) at ${decision.evaluatedAt} — decision-support only, never a market-direction prediction.`,
  ];
  const evaluations: NewsRuleEvaluation["evaluations"] = [];

  if (decision.outcome === "BLOCK") {
    // mode BLOCK → blocking rule (default), the profile may harden/keep.
    evaluations.push({
      code: "NEWS_BLACKOUT",
      fired: true,
      action: profileConfig.ruleOverrides.NEWS_BLACKOUT?.action ?? "BLOCK",
      message:
        decision.reasons.find((r) => r.code.startsWith("NEWS_BLACKOUT"))?.message ??
        "News blackout window active for a relevant economic event.",
      details: {
        blackoutStatus: decision.blackoutStatus,
        severity: decision.severity,
        relevantEvents: String(decision.relevantEvents.length),
      },
    });
  } else if (decision.outcome === "ALLOW_WITH_WARNING") {
    evaluations.push({
      code: "NEWS_BLACKOUT",
      fired: true,
      action: "WARN",
      message:
        decision.reasons.find(
          (r) => r.code === "NEWS_EVENT_APPROACHING" || r.code.startsWith("NEWS_BLACKOUT"),
        )?.message ?? "Relevant economic event approaching.",
      details: {
        blackoutStatus: decision.blackoutStatus,
        severity: decision.severity,
      },
    });
  } else if (decision.outcome === "INSUFFICIENT_DATA") {
    evaluations.push({
      code: "NEWS_CALENDAR_UNAVAILABLE",
      fired: true,
      action: "WARN",
      message:
        "Calendar data unavailable or stale and news validation is mandatory — relevance could not be established (deliberately NOT an allow).",
      details: { lastSuccessAt: decision.dataFreshness.lastSuccessAt ?? "never" },
    });
  }

  return { evaluations, assumptions, decision };
}
