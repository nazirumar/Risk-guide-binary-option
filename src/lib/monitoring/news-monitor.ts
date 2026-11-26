/**
 * Phase 10 — News-risk monitor (spec §4D).
 *
 * Reuses Phase 8 calendar rows and the Phase 9 symbol→currency relevance
 * mapping. It NEVER claims an event will move a market in a direction —
 * only that exposure exists within the configured window.
 */
import type { CalendarEventInput, Detection, MonitoredPosition } from "./types";
import type { MonitoringRuleThresholds } from "./rules";

/**
 * Symbol → the currencies a position is exposed to. Deterministic string
 * arithmetic on the symbol (EURUSD → EUR + USD), matching the Phase 8 mapper's
 * vocabulary. 6-letter majors + suffix handling (EURUSD.m, EURUSD.pro etc.).
 */
export function exposedCurrencies(symbol: string): string[] {
  const clean = symbol.replace(/[^A-Z]/gi, "").toUpperCase();
  if (clean.length < 6) return [];
  const base = clean.slice(0, 3);
  const quote = clean.slice(3, 6);
  return [...new Set([base, quote])];
}

export interface NewsMonitorResult {
  detections: Detection[];
  /** Position tickets exposed per event (for the dashboard/detail views). */
  exposures: {
    eventId: string;
    eventName: string;
    currency: string;
    scheduledAt: string;
    tickets: string[];
  }[];
  /** Events that completed within the lookback — informational events only. */
  completions: { eventId: string; eventName: string; currency: string; scheduledAt: string }[];
}

export function monitorNewsExposure(args: {
  positions: MonitoredPosition[];
  events: CalendarEventInput[];
  accountId: string;
  thresholds: MonitoringRuleThresholds;
  now: Date;
}): NewsMonitorResult {
  const { positions, events, accountId, thresholds: t, now } = args;
  const windowMs = t.NEWS_EXPOSURE.windowMinutes * 60_000;
  const nowMs = now.getTime();
  const exposures: NewsMonitorResult["exposures"] = [];
  const completions: NewsMonitorResult["completions"] = [];
  const detections: Detection[] = [];

  // Currency set per ticket.
  const ticketCurrencies = positions.map((p) => ({
    ticket: p.ticket,
    currencies: exposedCurrencies(p.symbol),
  }));

  for (const event of events) {
    const scheduledMs = new Date(event.scheduledAt).getTime();
    if (Number.isNaN(scheduledMs)) continue;
    const delta = scheduledMs - nowMs;

    // Completed recently (≤15 min ago) — informational only, no alert (§4D).
    if (delta < 0 && delta >= -15 * 60_000) {
      completions.push({
        eventId: event.providerEventId,
        eventName: event.eventName,
        currency: event.currency,
        scheduledAt: event.scheduledAt,
      });
      continue;
    }

    // Approaching within the configured window.
    if (delta >= 0 && delta <= windowMs && (event.impact === "HIGH" || event.impact === "MEDIUM")) {
      const affected = ticketCurrencies
        .filter((tc) => tc.currencies.includes(event.currency))
        .map((tc) => tc.ticket);
      if (affected.length > 0) {
        exposures.push({
          eventId: event.providerEventId,
          eventName: event.eventName,
          currency: event.currency,
          scheduledAt: event.scheduledAt,
          tickets: affected,
        });
        detections.push({
          ruleKey: "NEWS_EXPOSURE",
          severity: "MEDIUM",
          category: "NEWS_RISK",
          title: `${event.impact} impact: ${event.eventName} (${event.currency}) in ${Math.round(delta / 60_000)} min`,
          description: `Open position(s) ${affected.join(", ")} are exposed to ${event.currency} via ${event.eventName}, scheduled ${event.scheduledAt.slice(0, 16).replace("T", " ")}Z. This is an exposure notice only — it does NOT imply the market will move in any direction.`,
          accountId,
          dataSource: "CALENDAR",
          observedValue: { value: `${Math.round(delta / 60_000)} min`, label: "time to release" },
          thresholdValue: {
            value: `${t.NEWS_EXPOSURE.windowMinutes} min`,
            label: "configured window",
          },
          eventAt: event.scheduledAt,
          dedupeKey: `NEWS_EXPOSURE:${accountId}:${event.providerEventId}`,
        });
      }
    }
  }

  return { detections, exposures, completions };
}
