/**
 * Phase 8 — Calendar service layer (ownership-scoped where personal).
 *
 * SHARED data: EconomicEvent rows + CalendarSyncState (provider-licensed
 * calendar data is not per-user, §13). PERSONAL data: NewsRiskSettings.
 * The news evaluation wrapper (§7/§9) maps the instrument, loads the user's
 * config and the relevant event window, then delegates to the PURE engine —
 * it never fabricates events and never silently allows (§7).
 */
import { db } from "@/lib/db";
import {
  DEFAULT_NEWS_RISK_CONFIG,
  parseNewsRiskConfig,
  relevanceForInstrument,
  evaluateNewsRisk,
  buildNewsRiskSnapshot,
  IMPACT_RANK,
  type NewsRiskConfig,
  type NewsRiskDecision,
  type NewsRiskEventInput,
} from "@/lib/calendar";
import type { EconomicCategory, EconomicImpact, EconomicEventStatus } from "@/lib/calendar";

// ─── Event queries (§5/§14) ───────────────────────────────────────────────────

export interface CalendarEventFilters {
  from: Date;
  to: Date;
  currency?: string | null;
  impact?: EconomicImpact | null;
  status?: EconomicEventStatus | null;
  category?: string | null;
  page?: number;
  pageSize?: number;
}

const MAX_RANGE_DAYS = 60;
const MAX_PAGE_SIZE = 200;

function bounded(filters: CalendarEventFilters) {
  const spanMs = filters.to.getTime() - filters.from.getTime();
  if (spanMs <= 0) throw new Error("Calendar range: 'to' must be after 'from'.");
  if (spanMs > MAX_RANGE_DAYS * 86_400_000) {
    throw new Error(`Calendar range is limited to ${MAX_RANGE_DAYS} days.`);
  }
  return {
    page: Math.max(1, filters.page ?? 1),
    pageSize: Math.min(MAX_PAGE_SIZE, Math.max(1, filters.pageSize ?? 100)),
  };
}

export async function listCalendarEvents(filters: CalendarEventFilters) {
  const { page, pageSize } = bounded(filters);
  const where = {
    scheduledAt: { gte: filters.from, lte: filters.to },
    ...(filters.currency ? { currency: filters.currency.toUpperCase() } : {}),
    ...(filters.impact ? { impact: filters.impact } : {}),
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.category ? { category: filters.category } : {}),
  };
  const [rows, total] = await Promise.all([
    db.economicEvent.findMany({
      where,
      orderBy: { scheduledAt: "asc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    db.economicEvent.count({ where }),
  ]);
  return { rows, total, page, pageSize };
}

export async function getCalendarEventDetail(id: string) {
  return db.economicEvent.findUnique({
    where: { id },
    include: { revisions: { orderBy: { createdAt: "desc" }, take: 50 } },
  });
}

export async function getCalendarSyncStatus() {
  const rows = await db.calendarSyncState.findMany({ orderBy: { provider: "asc" } });
  const total = await db.economicEvent.count();
  const byProvider = rows.map((r) => ({
    provider: r.provider,
    lastSuccessAt: r.lastSuccessAt?.toISOString() ?? null,
    lastAttemptAt: r.lastAttemptAt?.toISOString() ?? null,
    lastErrorAt: r.lastErrorAt?.toISOString() ?? null,
    lastError: r.lastError,
    eventsImported: r.eventsImported,
    requestsToday: r.requestsToday,
    health:
      r.lastErrorAt && (!r.lastSuccessAt || r.lastErrorAt > r.lastSuccessAt)
        ? "ERROR"
        : r.lastSuccessAt
          ? "OK"
          : "NEVER_SYNCED",
  }));
  return { totalEvents: total, providers: byProvider };
}

// ─── News-risk settings (§7/§13 personal) ─────────────────────────────────────

export async function getNewsRiskSettings(userId: string): Promise<NewsRiskConfig> {
  const row = await db.newsRiskSettings.findUnique({ where: { userId } });
  return row ? parseNewsRiskConfig(row.config) : DEFAULT_NEWS_RISK_CONFIG;
}

export async function saveNewsRiskSettings(
  userId: string,
  rawConfig: unknown,
): Promise<NewsRiskConfig> {
  const config = parseNewsRiskConfig(rawConfig);
  // Round-trip through the schema so unknown keys are stripped (§13 validation).
  await db.newsRiskSettings.upsert({
    where: { userId },
    create: { userId, config: JSON.parse(JSON.stringify(config)) },
    update: { config: JSON.parse(JSON.stringify(config)) },
  });
  await db.auditLog.create({
    data: {
      userId,
      action: "NEWS_RISK_SETTINGS_SAVED",
      entity: "NewsRiskSettings",
      entityId: userId,
      meta: JSON.parse(
        JSON.stringify({ enabled: config.enabled, riskEngineMode: config.riskEngineMode }),
      ),
    },
  });
  return config;
}

// ─── News evaluation for an instrument (§7/§9) ───────────────────────────────

export interface NewsEvaluationContext {
  decision: NewsRiskDecision;
  currencies: string[];
  known: boolean;
  relevanceRationale: string;
}

/**
 * Evaluate news risk for a symbol at a moment (planned entry time or now).
 * Window: 24h before → 2h after the evaluated instant (blackout windows are
 * minutes-scale; the wider window feeds the "approaching/recent" context and
 * the planner's event list).
 */
export async function evaluateNewsRiskForInstrument(
  userId: string,
  symbol: string,
  evaluatedAt: Date = new Date(),
  overrides?: Record<string, string[]>,
  configOverride?: NewsRiskConfig,
): Promise<NewsEvaluationContext> {
  const [config, relevance] = await Promise.all([
    configOverride ? Promise.resolve(configOverride) : getNewsRiskSettings(userId),
    Promise.resolve(relevanceForInstrument(symbol, overrides)),
  ]);
  const from = new Date(evaluatedAt.getTime() - 24 * 3_600_000);
  const to = new Date(evaluatedAt.getTime() + 2 * 3_600_000);

  const events = relevance.known
    ? await loadEventsForCurrencies(relevance.currencies, from, to)
    : [];
  const calendarStatus = await getGlobalCalendarStatus();

  const decision = evaluateNewsRisk({
    evaluatedAt: evaluatedAt.toISOString(),
    currencies: relevance.currencies,
    events: events.map(toNewsRiskEventInput),
    config,
    calendarStatus,
  });
  return {
    decision,
    currencies: relevance.currencies,
    known: relevance.known,
    relevanceRationale: relevance.rationale,
  };
}

/** §9 — persist the evaluation snapshot on a plan (revisions never rewrite it). */
export function newsSnapshotForPlan(symbol: string, context: NewsEvaluationContext) {
  return buildNewsRiskSnapshot(context.decision, symbol, context.currencies);
}

// ─── internals ───────────────────────────────────────────────────────────────

function toNewsRiskEventInput(e: {
  id: string;
  eventName: string;
  currency: string;
  impact: EconomicImpact;
  status: EconomicEventStatus;
  category: string | null;
  scheduledAt: Date;
  actualValue: unknown;
  forecastValue: unknown;
  previousValue: unknown;
  unit: string | null;
}): NewsRiskEventInput {
  return {
    id: e.id,
    eventName: e.eventName,
    currency: e.currency,
    impact: e.impact,
    status: e.status,
    category: e.category,
    scheduledAt: e.scheduledAt.toISOString(),
    // Released semantics: RELEASED/REVISED rows expose their actual timestamp
    // as the scheduled time (the source's release slot).
    releasedAt:
      e.status === "RELEASED" || e.status === "REVISED" ? e.scheduledAt.toISOString() : null,
    previousValue: e.previousValue?.toString() ?? null,
    forecastValue: e.forecastValue?.toString() ?? null,
    actualValue: e.actualValue?.toString() ?? null,
    unit: e.unit,
  };
}

export async function loadEventsForCurrencies(currencies: string[], from: Date, to: Date) {
  if (currencies.length === 0) return [];
  return db.economicEvent.findMany({
    where: {
      currency: { in: currencies.map((c) => c.toUpperCase()) },
      scheduledAt: { gte: from, lte: to },
    },
    orderBy: { scheduledAt: "asc" },
    take: 200,
  });
}

/** Global (shared) calendar freshness — max lastSuccessAt across providers. */
export async function getGlobalCalendarStatus() {
  const rows = await db.calendarSyncState.findMany({
    where: { lastSuccessAt: { not: null } },
    orderBy: { lastSuccessAt: "desc" },
    take: 1,
  });
  const last = rows[0]?.lastSuccessAt ?? null;
  const hasEvents = (await db.economicEvent.count()) > 0;
  return {
    available: hasEvents && last != null,
    lastSuccessAt: last ? last.toISOString() : null,
    provider: rows[0]?.provider ?? null,
  };
}

/**
 * Next relevant events for the planner panel (§9): upcoming + recently
 * released for the instrument's currencies, closest first.
 */
export async function getRelevantEventsForInstrument(symbol: string, now: Date = new Date()) {
  const relevance = relevanceForInstrument(symbol);
  if (!relevance.known) return { relevance, events: [] };
  const from = new Date(now.getTime() - 6 * 3_600_000);
  const to = new Date(now.getTime() + 72 * 3_600_000);
  const rows = await loadEventsForCurrencies(relevance.currencies, from, to);
  const events = rows
    .filter((e) => e.status !== "CANCELLED")
    .sort((a, b) => {
      const da = Math.abs(a.scheduledAt.getTime() - now.getTime());
      const db_ = Math.abs(b.scheduledAt.getTime() - now.getTime());
      if (da !== db_) return da - db_;
      return IMPACT_RANK[b.impact] - IMPACT_RANK[a.impact];
    })
    .slice(0, 10);
  return { relevance, events };
}

/** Approaching-event notification sweep targets (§11). */
export async function listUsersForApproachingNotifications(now: Date) {
  const settings = await db.newsRiskSettings.findMany({
    where: { config: { not: { equals: undefined } } },
  });
  const targets: { userId: string; eventIds: string[]; minutesBefore: number }[] = [];
  for (const s of settings) {
    const config = parseNewsRiskConfig(s.config);
    if (!config.enabled || !config.notifications.enabled) continue;
    const from = now;
    const to = new Date(now.getTime() + config.notifications.minutesBefore * 60_000);
    const currencies =
      config.notifications.currencies.length > 0 ? config.notifications.currencies : null;
    const events = await db.economicEvent.findMany({
      where: {
        scheduledAt: { gte: from, lte: to },
        status: { in: ["SCHEDULED", "UPCOMING"] },
        ...(currencies ? { currency: { in: currencies.map((c) => c.toUpperCase()) } } : {}),
      },
      select: { id: true, impact: true, currency: true },
      take: 50,
    });
    const relevant = events.filter(
      (e) => IMPACT_RANK[e.impact] >= IMPACT_RANK[config.notifications.minImpact],
    );
    if (relevant.length > 0) {
      targets.push({
        userId: s.userId,
        eventIds: relevant.map((e) => e.id),
        minutesBefore: config.notifications.minutesBefore,
      });
    }
  }
  return targets;
}

/** Category filter values for the UI (canonical + free-text fallbacks). */
export function categoryFilterValues(categories: (string | null)[]): string[] {
  const set = new Set<EconomicCategory | string>();
  for (const c of categories) if (c) set.add(c);
  return [...set].sort();
}
