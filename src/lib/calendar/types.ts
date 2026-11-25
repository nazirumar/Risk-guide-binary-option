/**
 * Phase 8 — Economic calendar types + provider abstraction (spec §3/§4).
 *
 * The application NEVER depends on one calendar provider: providers implement
 * the CalendarProvider interface and return NORMALIZED rows. No HTTP provider
 * ships enabled in this phase — the sandbox has no verified provider access
 * (research: Finnhub's calendar is a paid add-on; Trading Economics'
 * guest:guest sample account was discontinued). The seam for a real provider
 * is `resolveCalendarProvider()` — see docs/intelligence/ECONOMIC_CALENDAR_PROVIDER_SETUP.md.
 *
 * No invented endpoints or capabilities: every field below is normalized by
 * the importing code path (CSV import, manual entry, mock fixtures), never
 * by guessing a remote API's shape.
 */

export const ECONOMIC_IMPACTS = ["LOW", "MEDIUM", "HIGH", "UNKNOWN"] as const;
export type EconomicImpact = (typeof ECONOMIC_IMPACTS)[number];

export const ECONOMIC_EVENT_STATUSES = [
  "SCHEDULED",
  "UPCOMING",
  "RELEASED",
  "DELAYED",
  "CANCELLED",
  "REVISED",
  "UNKNOWN",
] as const;
export type EconomicEventStatus = (typeof ECONOMIC_EVENT_STATUSES)[number];

export const ECONOMIC_CATEGORIES = [
  "INTEREST_RATE",
  "CPI",
  "EMPLOYMENT",
  "GDP",
  "PMI",
  "RETAIL_SALES",
  "CLAIMS",
  "CENTRAL_BANK_SPEECH",
  "MONETARY_POLICY",
  "OTHER",
] as const;
export type EconomicCategory = (typeof ECONOMIC_CATEGORIES)[number];

export const ECONOMIC_CATEGORY_LABELS: Record<EconomicCategory, string> = {
  INTEREST_RATE: "Interest rate decision",
  CPI: "CPI / inflation",
  EMPLOYMENT: "Employment report",
  GDP: "GDP release",
  PMI: "PMI survey",
  RETAIL_SALES: "Retail sales",
  CLAIMS: "Unemployment claims",
  CENTRAL_BANK_SPEECH: "Central bank speech",
  MONETARY_POLICY: "Monetary policy announcement",
  OTHER: "Other indicator",
};

/** A normalized event row ANY provider must produce (or the importer builds). */
export interface CalendarProviderEvent {
  /** Provider's own id, or a deterministic key for CSV/manual rows. */
  providerEventId: string;
  eventName: string;
  country: string;
  /** ISO currency code (USD, EUR, …). */
  currency: string;
  /** ISO-8601 UTC instant (explicit offset or Z). */
  scheduledAt: string;
  impact: EconomicImpact;
  /** Decimal strings WITHOUT interpretation — units vary per indicator. */
  previousValue: string | null;
  forecastValue: string | null;
  actualValue: string | null;
  unit: string | null;
  status: EconomicEventStatus;
  category: EconomicCategory | null;
  affectedInstruments: string[];
  description: string | null;
  /** Provider's own last-update stamp when supplied (ISO), else null. */
  sourceUpdatedAt: string | null;
}

export type CalendarErrorCode =
  | "PROVIDER_UNAVAILABLE"
  | "PROVIDER_TIMEOUT"
  | "PROVIDER_RATE_LIMITED"
  | "MALFORMED_RESPONSE"
  | "INVALID_TIMESTAMP"
  | "MISSING_FIELDS";

export interface CalendarProviderError {
  code: CalendarErrorCode;
  message: string;
  /** True when a retry might help (timeout, 429, 5xx). */
  retryable: boolean;
}

export interface CalendarFetchSuccess {
  ok: true;
  events: CalendarProviderEvent[];
  /** Provider's data-cut timestamp when supplied. */
  fetchedAt: string;
}

export type CalendarFetchResult =
  CalendarFetchSuccess | { ok: false; error: CalendarProviderError };

export interface CalendarEventRange {
  /** ISO-8601 UTC instants bounding the requested window. */
  from: string;
  to: string;
}

/**
 * The provider seam (spec §3). Implementations must be deterministic about
 * failures: a timeout/rate-limit/malformed payload is an ERROR RESULT, never
 * an empty success — empty means "no events in range", not "we don't know".
 */
export interface CalendarProvider {
  /** Stable provider id persisted on events + sync state. */
  readonly name: string;
  fetchEvents(range: CalendarEventRange): Promise<CalendarFetchResult>;
}
