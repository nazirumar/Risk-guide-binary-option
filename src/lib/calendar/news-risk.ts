/**
 * Phase 8 — News-risk evaluation engine (spec §7).
 *
 * Pure, deterministic, DB-free. Decision-support ONLY: it reports potential
 * relevance of scheduled economic events to a moment in time — it never
 * predicts market direction or magnitude.
 *
 * Outcomes (spec §7):
 *   ALLOW              — no relevant news risk applies
 *   ALLOW_WITH_WARNING — inside an approach/recent window (or blackout with WARN mode)
 *   BLOCK              — inside an active blackout window whose config mode is BLOCK
 *   INSUFFICIENT_DATA  — news validation is mandatory but the calendar is
 *                        unavailable or stale — NEVER a silent ALLOW (§7)
 *
 * Every reason carries the event, the timestamps and the arithmetic behind it.
 */
import { IMPACT_RANK, type NewsRiskConfig } from "./defaults";
import { filterEventsByCurrencies } from "./impact-mapping";
import { ECONOMIC_CATEGORIES, type EconomicCategory, type EconomicImpact } from "./types";

export const NEWS_RISK_OUTCOMES = [
  "ALLOW",
  "ALLOW_WITH_WARNING",
  "BLOCK",
  "INSUFFICIENT_DATA",
] as const;
export type NewsRiskOutcome = (typeof NEWS_RISK_OUTCOMES)[number];

export type NewsRiskReasonCode =
  | "NEWS_DISABLED"
  | "NEWS_NO_RELEVANT_EVENTS"
  | "NEWS_CALENDAR_UNAVAILABLE"
  | "NEWS_CALENDAR_STALE"
  | "NEWS_BLACKOUT_BEFORE"
  | "NEWS_BLACKOUT_AFTER"
  | "NEWS_EVENT_APPROACHING"
  | "NEWS_EVENT_RECENTLY_RELEASED";

export interface NewsRiskEventInput {
  id: string;
  eventName: string;
  currency: string;
  impact: EconomicImpact;
  status: string;
  category: string | null;
  /** ISO-8601 UTC instant of the scheduled release. */
  scheduledAt: string;
  /** Actual-release timestamp when the event was released (ISO), else null. */
  releasedAt?: string | null;
  previousValue?: string | null;
  forecastValue?: string | null;
  actualValue?: string | null;
  unit?: string | null;
}

export interface NewsRiskCalendarStatus {
  /** Whether ANY calendar data source has ever synced successfully. */
  available: boolean;
  /** Last successful synchronization (ISO) or null. */
  lastSuccessAt: string | null;
  provider: string | null;
}

export interface NewsRiskReason {
  code: NewsRiskReasonCode;
  severity: EconomicImpact | "NONE";
  message: string;
  eventId?: string;
  eventName?: string;
  currency?: string;
  impact?: EconomicImpact;
  /** ISO instant of the relevant event. */
  scheduledAt?: string;
  /** Signed minutes: negative = before release, positive = after. */
  minutesDelta?: number;
}

export interface NewsRiskDecision {
  outcome: NewsRiskOutcome;
  /** Worst applicable severity (HIGH when a high-impact blackout applies). */
  severity: EconomicImpact | "NONE";
  reasons: NewsRiskReason[];
  /** Events the decision actually considered (filtered + windowed). */
  relevantEvents: NewsRiskEventInput[];
  blackoutStatus: "ACTIVE" | "APPROACHING" | "NONE";
  recommendedAction: string;
  evaluatedAt: string;
  dataFreshness: {
    available: boolean;
    lastSuccessAt: string | null;
    ageHours: number | null;
    stale: boolean;
  };
  /** The configuration the evaluation ran under (disclosure). */
  configSnapshot: {
    enabled: boolean;
    blackoutModes: NewsRiskConfig["blackoutModes"];
    windows: NewsRiskConfig["windows"];
    watchCurrencies: string[];
    disabledCategories: string[];
    requireCalendarData: boolean;
  };
}

export interface NewsRiskEvaluationInput {
  /** ISO instant of evaluation (planned entry time, or now for open positions). */
  evaluatedAt: string;
  /** Currencies relevant for the instrument (from the impact mapping §6). */
  currencies: string[];
  /** Calendar events for those currencies (already loaded by the caller). */
  events: readonly NewsRiskEventInput[];
  config: NewsRiskConfig;
  calendarStatus: NewsRiskCalendarStatus;
}

const MS_PER_MIN = 60_000;

/**
 * Evaluate news risk for ONE instrument at ONE moment. The caller (server
 * layer) maps the instrument, loads the event window and the user's config;
 * this function owns every rule decision (spec §7).
 */
export function evaluateNewsRisk(input: NewsRiskEvaluationInput): NewsRiskDecision {
  const { config } = input;
  const nowMs = new Date(input.evaluatedAt).getTime();
  const evaluatedAt = new Date(nowMs).toISOString();
  const reasons: NewsRiskReason[] = [];
  const relevantEvents: NewsRiskEventInput[] = [];

  const fresh: NewsRiskDecision["dataFreshness"] = (() => {
    if (!input.calendarStatus.available || input.calendarStatus.lastSuccessAt == null) {
      return { available: false, lastSuccessAt: null, ageHours: null, stale: true };
    }
    const last = new Date(input.calendarStatus.lastSuccessAt).getTime();
    const ageHours = (nowMs - last) / 3_600_000;
    return {
      available: true,
      lastSuccessAt: input.calendarStatus.lastSuccessAt,
      ageHours,
      stale: ageHours > config.dataMaxAgeHours,
    };
  })();

  const configSnapshot = {
    enabled: config.enabled,
    blackoutModes: config.blackoutModes,
    windows: config.windows,
    watchCurrencies: config.watchCurrencies,
    disabledCategories: config.disabledCategories,
    requireCalendarData: config.requireCalendarData,
  };

  if (!config.enabled) {
    return {
      outcome: "ALLOW",
      severity: "NONE",
      reasons: [
        {
          code: "NEWS_DISABLED",
          severity: "NONE",
          message:
            "News-risk evaluation is disabled in the user's settings — calendar data is NOT part of this decision.",
        },
      ],
      relevantEvents: [],
      blackoutStatus: "NONE",
      recommendedAction:
        "Enable news-risk rules in settings if scheduled releases should gate trading.",
      evaluatedAt,
      dataFreshness: fresh,
      configSnapshot,
    };
  }

  // Mandatory validation: missing/stale calendar NEVER silently allows (§7).
  if (!fresh.available) {
    const reason: NewsRiskReason = {
      code: "NEWS_CALENDAR_UNAVAILABLE",
      severity: "NONE",
      message:
        "No calendar data has ever been synchronized — news validation is mandatory in your settings, so relevance cannot be established.",
    };
    reasons.push(reason);
    if (config.requireCalendarData) {
      return insufficientData(reasons, fresh, evaluatedAt, configSnapshot, relevantEvents, input);
    }
  } else if (fresh.stale) {
    const reason: NewsRiskReason = {
      code: "NEWS_CALENDAR_STALE",
      severity: "NONE",
      message: `Calendar data is stale — last successful synchronization ${Math.round(fresh.ageHours ?? 0)}h ago (limit ${config.dataMaxAgeHours}h).`,
    };
    reasons.push(reason);
    if (config.requireCalendarData) {
      return insufficientData(reasons, fresh, evaluatedAt, configSnapshot, relevantEvents, input);
    }
  }

  // Relevance: currency filter (§6) + disabled categories (§7).
  let candidates = filterEventsByCurrencies(input.events, input.currencies);
  const disabled = new Set(config.disabledCategories);
  candidates = candidates.filter(
    (e) => e.category == null || !disabled.has(e.category as EconomicCategory),
  );
  if (config.watchCurrencies.length > 0) {
    const watch = new Set(config.watchCurrencies.map((c) => c.toUpperCase()));
    candidates = candidates.filter((e) => watch.has(e.currency.toUpperCase()));
  }
  // Cancelled/unknown-status events carry no release risk.
  candidates = candidates.filter((e) => e.status !== "CANCELLED");

  if (candidates.length === 0) {
    return {
      outcome: "ALLOW",
      severity: "NONE",
      reasons: [
        ...reasons, // keep disclosed calendar-availability reasons (§7)
        {
          code: "NEWS_NO_RELEVANT_EVENTS",
          severity: "NONE",
          message:
            "No relevant calendar events in the evaluation window for the mapped currencies.",
        },
      ],
      relevantEvents: [],
      blackoutStatus: "NONE",
      recommendedAction: "No scheduled-release risk identified for this moment.",
      evaluatedAt,
      dataFreshness: fresh,
      configSnapshot,
    };
  }

  // Per-event evaluation: blackout windows (BLOCK/WARN per impact) + approach/recent warnings.
  let outcome: NewsRiskOutcome = "ALLOW";
  let severity: EconomicImpact | "NONE" = "NONE";
  let blackoutStatus: NewsRiskDecision["blackoutStatus"] = "NONE";
  let recommendedAction = "No scheduled-release risk identified for this moment.";

  const escalate = (next: NewsRiskOutcome, eventSeverity: EconomicImpact) => {
    if (next === "BLOCK") outcome = "BLOCK";
    else if (next === "ALLOW_WITH_WARNING" && outcome !== "BLOCK") outcome = "ALLOW_WITH_WARNING";
    const currentRank = severity === "NONE" ? -1 : IMPACT_RANK[severity];
    if (IMPACT_RANK[eventSeverity] > currentRank) severity = eventSeverity;
  };

  for (const event of candidates) {
    const eventMs = new Date(event.scheduledAt).getTime();
    if (Number.isNaN(eventMs)) continue; // malformed timestamps are filtered server-side
    const minutesDelta = (nowMs - eventMs) / MS_PER_MIN; // negative = before release
    const impact: EconomicImpact = event.impact;

    relevantEvents.push(event);
    const mode = config.blackoutModes[impact === "UNKNOWN" ? "LOW" : impact];
    const window = config.windows[impact === "UNKNOWN" ? "LOW" : impact];

    const beforeActive = minutesDelta < 0 && -minutesDelta <= window.beforeMin;
    const afterActive = minutesDelta >= 0 && minutesDelta <= window.afterMin;
    const approaching = minutesDelta < 0 && -minutesDelta > window.beforeMin && -minutesDelta <= 60; // 60-min awareness horizon
    const recentlyReleased = minutesDelta > window.afterMin && minutesDelta <= 120; // 2h informational horizon

    if ((beforeActive || afterActive) && mode !== "OFF") {
      const reason: NewsRiskReason = {
        code: beforeActive ? "NEWS_BLACKOUT_BEFORE" : "NEWS_BLACKOUT_AFTER",
        severity: impact,
        message: beforeActive
          ? `${impact} event "${event.eventName}" (${event.currency}) releases in ${Math.abs(Math.round(minutesDelta))} min — inside the ${window.beforeMin}-min pre-release blackout window.`
          : `${impact} event "${event.eventName}" (${event.currency}) released ${Math.round(minutesDelta)} min ago — inside the ${window.afterMin}-min post-release blackout window.`,
        eventId: event.id,
        eventName: event.eventName,
        currency: event.currency,
        impact,
        scheduledAt: event.scheduledAt,
        minutesDelta: Math.round(minutesDelta),
      };
      reasons.push(reason);
      blackoutStatus = "ACTIVE";
      if (mode === "BLOCK") {
        escalate("BLOCK", impact);
        recommendedAction = `Do not enter new positions until the blackout window around "${event.eventName}" ends.`;
      } else {
        escalate("ALLOW_WITH_WARNING", impact);
        recommendedAction =
          "Blackout window active (warning mode) — proceed only with heightened caution.";
      }
      continue;
    }

    if (approaching && mode !== "OFF") {
      reasons.push({
        code: "NEWS_EVENT_APPROACHING",
        severity: impact,
        message: `${impact} event "${event.eventName}" (${event.currency}) releases in ${Math.abs(Math.round(minutesDelta))} min.`,
        eventId: event.id,
        eventName: event.eventName,
        currency: event.currency,
        impact,
        scheduledAt: event.scheduledAt,
        minutesDelta: Math.round(minutesDelta),
      });
      blackoutStatus = blackoutStatus === "ACTIVE" ? "ACTIVE" : "APPROACHING";
      escalate("ALLOW_WITH_WARNING", impact);
      recommendedAction = "A relevant release is approaching — review the event before entering.";
      continue;
    }

    if (recentlyReleased && mode !== "OFF") {
      reasons.push({
        code: "NEWS_EVENT_RECENTLY_RELEASED",
        severity: impact,
        message: `${impact} event "${event.eventName}" (${event.currency}) released ${Math.round(minutesDelta)} min ago.`,
        eventId: event.id,
        eventName: event.eventName,
        currency: event.currency,
        impact,
        scheduledAt: event.scheduledAt,
        minutesDelta: Math.round(minutesDelta),
      });
      escalate("ALLOW_WITH_WARNING", impact);
      recommendedAction = "A relevant event recently released — markets may still be digesting it.";
    }
  }

  if (reasons.length === 0) {
    reasons.push({
      code: "NEWS_NO_RELEVANT_EVENTS",
      severity: "NONE",
      message:
        "Relevant events exist in range but none fall inside configured windows at this moment.",
    });
    recommendedAction = "No scheduled-release risk inside configured windows for this moment.";
  }

  return {
    outcome,
    severity,
    reasons,
    relevantEvents,
    blackoutStatus,
    recommendedAction,
    evaluatedAt,
    dataFreshness: fresh,
    configSnapshot,
  };
}

function insufficientData(
  reasons: NewsRiskReason[],
  fresh: NewsRiskDecision["dataFreshness"],
  evaluatedAt: string,
  configSnapshot: NewsRiskDecision["configSnapshot"],
  relevantEvents: NewsRiskEventInput[],
  input: NewsRiskEvaluationInput,
): NewsRiskDecision {
  return {
    outcome: "INSUFFICIENT_DATA",
    severity: "NONE",
    reasons,
    relevantEvents,
    blackoutStatus: "NONE",
    recommendedAction:
      "Synchronize the economic calendar or disable mandatory news validation — the decision is deliberately NOT an ALLOW.",
    evaluatedAt,
    dataFreshness: fresh,
    configSnapshot,
  };
}

/** Serializes the decision for a plan snapshot (§9 — timestamps preserved). */
export function buildNewsRiskSnapshot(
  decision: NewsRiskDecision,
  symbol: string,
  currencies: string[],
) {
  return JSON.parse(
    JSON.stringify({
      symbol,
      currencies,
      outcome: decision.outcome,
      severity: decision.severity,
      blackoutStatus: decision.blackoutStatus,
      reasons: decision.reasons,
      relevantEvents: decision.relevantEvents,
      recommendedAction: decision.recommendedAction,
      evaluatedAt: decision.evaluatedAt,
      dataFreshness: decision.dataFreshness,
      configSnapshot: decision.configSnapshot,
    }),
  );
}

/** Categories accepted by the CSV importer beyond the canonical set. */
export { ECONOMIC_CATEGORIES };
