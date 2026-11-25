/**
 * Phase 8 — Calendar integration tests (spec §15: import, revisions,
 * cancellation, dedupe, provider reliability, news settings ownership,
 * risk-engine integration, planner snapshots).
 *
 * Server actions run with the shared requireUser mock (same pattern as the
 * Phase 7 planner integration tests).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import argon2 from "argon2";
import { PrismaClient } from "@prisma/client";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

vi.mock("@/server/lib/require-user", () => ({
  requireUser: async () => {
    if (!currentTestUserId) throw new Error("test userId not set");
    return { userId: currentTestUserId };
  },
}));

import {
  importEconomicEventsCsvAction,
  createManualCalendarEventAction,
  refreshCalendarAction,
  saveNewsRiskSettingsAction,
  getNewsRiskSettingsAction,
  getCalendarCsvTemplateAction,
} from "@/server/actions/forex-calendar";
import { createTradePlanAction, getPlanDetailAction } from "@/server/actions/forex-planner";
import { upsertEvent, synchronizeCalendar } from "@/server/lib/calendar/sync";
import {
  listCalendarEvents,
  getCalendarEventDetail,
  getCalendarSyncStatus,
  getNewsRiskSettings,
  saveNewsRiskSettings,
  getGlobalCalendarStatus,
  evaluateNewsRiskForInstrument,
  listUsersForApproachingNotifications,
} from "@/server/lib/calendar/service";
import { evaluateForexTradeRisk, saveForexRiskProfile } from "@/server/lib/risk/forex-engine";
import { createMockCalendarProvider } from "@/lib/calendar/mock";
import { newsRiskConfigSchema } from "@/lib/calendar/defaults";
import { DEFAULT_NEWS_RISK_CONFIG } from "@/lib/calendar/defaults";

function expectOkCal<T extends { ok: boolean }>(
  res: T,
): asserts res is T & {
  ok: true;
  stats?: { imported: number; updated: number; revisions: number; cancelled: number };
  errors?: { line: number; message: string }[];
} {
  expect(res.ok).toBe(true);
}

const needsDb = Boolean(process.env.DATABASE_URL);
const d = describe.skipIf(!needsDb);

let client: PrismaClient;
let userA: string;
let userB: string;
let accountA: string;
let currentTestUserId: string | null = null;

const NOW = new Date();

async function makeUser(email: string) {
  return client.user.create({
    data: {
      email,
      name: email,
      passwordHash: await argon2.hash("test-pass"),
      emailVerified: new Date(),
      isOnboarded: true,
      timezone: "UTC",
    },
  });
}

const CSV_HEADER =
  "name,country,currency,scheduledAt,impact,previous,forecast,actual,unit,status,category,description";
const csvEvent = (over: {
  name: string;
  at: string;
  impact?: string;
  currency?: string;
  forecast?: string;
  actual?: string;
  status?: string;
}) =>
  [
    over.name,
    over.currency === "GBP" ? "United Kingdom" : "United States",
    over.currency ?? "USD",
    over.at,
    over.impact ?? "HIGH",
    "1.0",
    over.forecast ?? "",
    over.actual ?? "",
    "%",
    over.status ?? "SCHEDULED",
    "INTEREST_RATE",
    "",
  ].join(",");

d("economic calendar — integration", () => {
  beforeAll(async () => {
    client = new PrismaClient();
    const stamp = Date.now();
    const [a, b] = await Promise.all([
      makeUser(`cal-a-${stamp}@test.local`),
      makeUser(`cal-b-${stamp}@test.local`),
    ]);
    userA = a.id;
    userB = b.id;
    const acc = await client.tradingAccount.create({
      data: {
        userId: userA,
        name: "Cal FX",
        broker: "Test",
        currency: "USD",
        currentBalance: "10000",
        market: "FOREX",
        leverage: 100,
      },
    });
    accountA = acc.id;
  });

  afterAll(async () => {
    await client.$disconnect();
  });

  // ── CSV import + dedupe (§10/§15) ─────────────────────────────────────────

  it("imports valid CSV into the SHARED calendar with provenance + sync state", async () => {
    currentTestUserId = userA;
    const stamp = Date.now();
    const csv = [
      CSV_HEADER,
      csvEvent({
        name: `Fed Rate Decision Dec ${stamp}`,
        at: "2026-12-09T19:00:00Z",
        forecast: "4.25",
      }),
      csvEvent({
        name: `US CPI Dec ${stamp}`,
        at: "2026-12-10T13:30:00Z",
        forecast: "2.7",
        actual: "2.6",
        status: "RELEASED",
      }),
    ].join("\n");
    const res = await importEconomicEventsCsvAction({ csv });
    expectOkCal(res);
    expect(res.stats?.imported).toBe(2);
    const fed = await client.economicEvent.findFirst({
      where: { eventName: `Fed Rate Decision Dec ${stamp}` },
    });
    expect(fed?.provider).toBe("CSV");
    expect(fed?.scheduledAt.toISOString()).toBe("2026-12-09T19:00:00.000Z");
    const syncState = await client.calendarSyncState.findUnique({ where: { provider: "CSV" } });
    expect(syncState?.lastSuccessAt).toBeTruthy();
    const audit = await client.auditLog.findFirst({
      where: { userId: userA, action: "CALENDAR_CSV_IMPORTED" },
    });
    expect(audit).toBeTruthy();
  });

  it("re-import is idempotent — dedupe key prevents duplicate events", async () => {
    currentTestUserId = userA;
    const name = `Idempotent Event ${Date.now()}`;
    const csv = [CSV_HEADER, csvEvent({ name, at: "2026-12-09T19:00:00Z", forecast: "4.25" })].join(
      "\n",
    );
    await importEconomicEventsCsvAction({ csv });
    const before = await client.economicEvent.count({ where: { eventName: name } });
    const res = await importEconomicEventsCsvAction({ csv });
    expectOkCal(res);
    expect(res.stats?.imported).toBe(0); // unchanged upsert
    const after = await client.economicEvent.count({ where: { eventName: name } });
    expect(after).toBe(before);
  });

  it("rejects the WHOLE import when any row is invalid (all-or-nothing)", async () => {
    currentTestUserId = userA;
    const csv = [
      CSV_HEADER,
      csvEvent({ name: "Valid Event", at: "2026-12-14T10:00:00Z" }),
      "BadEvent,United States,USD,2026-12-14T10:00:00,EXTREME,,,,,SCHEDULED,OTHER,",
    ].join("\n");
    const res = await importEconomicEventsCsvAction({ csv });
    expect(res.ok).toBe(false);
    expect(
      res.ok === false && (res.errors ?? []).some((e) => e.message.includes("explicit UTC offset")),
    ).toBe(true);
    expect(await client.economicEvent.count({ where: { eventName: "Valid Event" } })).toBe(0);
  });

  it("CSV template download works for the UI", async () => {
    currentTestUserId = userA;
    const tpl = await getCalendarCsvTemplateAction();
    expect(tpl.ok).toBe(true);
    expect(tpl.csv).toContain("scheduledAt");
  });

  // ── Revisions + cancellation (§12/§15) ────────────────────────────────────

  it("records a REVISION row when a value changes and never silently overwrites", async () => {
    currentTestUserId = userA;
    const name = `GBP Rate Decision ${Date.now()}`;
    const csv = [
      CSV_HEADER,
      csvEvent({ name, at: "2026-12-16T12:00:00Z", currency: "GBP", forecast: "4.0" }),
    ].join("\n");
    await importEconomicEventsCsvAction({ csv });
    const original = await client.economicEvent.findFirstOrThrow({ where: { eventName: name } });

    const outcome = await upsertEvent(
      "CSV",
      {
        providerEventId: original.providerEventId,
        eventName: "GBP Rate Decision",
        country: "United Kingdom",
        currency: "GBP",
        scheduledAt: original.scheduledAt.toISOString(),
        impact: "HIGH",
        previousValue: "1.0",
        forecastValue: "4.25", // changed
        actualValue: "4.5", // added
        unit: "%",
        status: "RELEASED", // changed
        category: "INTEREST_RATE",
        affectedInstruments: [],
        description: null,
        sourceUpdatedAt: new Date().toISOString(),
      } as Parameters<typeof upsertEvent>[1],
      "csv-import:test",
    );
    expect(outcome.result).toBe("updated");
    expect(outcome.changes).toBeGreaterThanOrEqual(2);

    const revisions = await client.economicEventRevision.findMany({
      where: { eventId: original.id },
      orderBy: { createdAt: "asc" },
    });
    const forecastRev = revisions.find((r) => r.field === "forecastValue");
    // DB Decimal normalizes "4.0" → "4" — same numeric value, so the recorded
    // old value uses the column's canonical string (formatting is not data).
    expect(forecastRev?.oldValue).toBe("4");
    expect(forecastRev?.newValue).toBe("4.25");
    const actualRev = revisions.find((r) => r.field === "actualValue");
    expect(actualRev?.newValue).toBe("4.5");
    const statusRev = revisions.find((r) => r.field === "status");
    expect(statusRev?.newValue).toBe("RELEASED");
  });

  it("unchanged upsert records NO revision; cancelled status is recorded", async () => {
    currentTestUserId = userA;
    const event = await client.economicEvent.findFirstOrThrow({
      where: { eventName: "GBP Rate Decision", status: { not: "CANCELLED" } },
      orderBy: { createdAt: "desc" },
    });
    const same = await upsertEvent("CSV", {
      providerEventId: event.providerEventId,
      eventName: event.eventName,
      country: event.country,
      currency: event.currency,
      scheduledAt: event.scheduledAt.toISOString(),
      impact: event.impact,
      previousValue: event.previousValue?.toString() ?? null,
      forecastValue: event.forecastValue?.toString() ?? null,
      actualValue: event.actualValue?.toString() ?? null,
      unit: event.unit,
      status: event.status,
      category: event.category,
      affectedInstruments: [],
      description: event.description,
      sourceUpdatedAt: null,
    } as Parameters<typeof upsertEvent>[1]);
    expect(same.result).toBe("unchanged");
    expect(same.changes).toBe(0);

    const cancelled = await upsertEvent("CSV", {
      ...sameReimport(event),
      status: "CANCELLED",
    });
    expect(cancelled.result).toBe("cancelled");
    const statusRev = await client.economicEventRevision.findFirst({
      where: { eventId: event.id, field: "status", newValue: "CANCELLED" },
    });
    expect(statusRev).toBeTruthy();
  });

  // ── Manual events + provider seam (§3/§10) ────────────────────────────────

  it("creates a MANUAL event (labeled) and upserts on identical re-entry", async () => {
    currentTestUserId = userA;
    const res = await createManualCalendarEventAction({
      eventName: "Manual CPI Check",
      country: "United States",
      currency: "USD",
      scheduledAt: "2026-12-20T14:00:00Z",
      impact: "MEDIUM",
      status: "SCHEDULED",
      previousValue: "2.9",
      category: "CPI",
    });
    expectOkCal(res);
    const manual = await client.economicEvent.findFirstOrThrow({
      where: { eventName: "Manual CPI Check" },
    });
    expect(manual.provider).toBe("MANUAL");
    expect(await client.economicEvent.count({ where: { eventName: "Manual CPI Check" } })).toBe(1);
  });

  it("manual event validation rejects naive timestamps and bad currencies", async () => {
    currentTestUserId = userA;
    const naive = await createManualCalendarEventAction({
      eventName: "Bad Time",
      country: "US",
      currency: "USD",
      scheduledAt: "2026-12-20T14:00:00",
      impact: "LOW",
    });
    expect(naive.ok).toBe(false);
    const badCcy = await createManualCalendarEventAction({
      eventName: "Bad Ccy",
      country: "US",
      currency: "USDD",
      scheduledAt: "2026-12-20T14:00:00Z",
      impact: "LOW",
    });
    expect(badCcy.ok).toBe(false);
  });

  it("manual refresh is HONEST without a configured provider (never a fake success)", async () => {
    currentTestUserId = userA;
    const saved = process.env.CALENDAR_PROVIDER;
    delete process.env.CALENDAR_PROVIDER;
    const res = await refreshCalendarAction();
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/No calendar provider is configured/);
    if (saved !== undefined) process.env.CALENDAR_PROVIDER = saved;
  });

  it("provider reliability: timeout retries then records the failure on sync state", async () => {
    await client.calendarSyncState.deleteMany({ where: { provider: "MOCK" } }); // fresh state per run
    const provider = createMockCalendarProvider(NOW, { failure: "PROVIDER_TIMEOUT" });
    const outcome = await synchronizeCalendar(provider, {
      from: new Date(NOW.getTime() - 86_400_000),
      to: NOW,
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.attempts).toBe(3); // 1 + 2 retries (retryable)
    const state = await client.calendarSyncState.findUnique({ where: { provider: "MOCK" } });
    expect(state?.lastError).toContain("PROVIDER_TIMEOUT");
    expect(state?.lastSuccessAt ?? null).toBeNull();
  });

  it("provider reliability: malformed responses fail FAST (no retry)", async () => {
    const provider = createMockCalendarProvider(NOW, { failure: "MALFORMED_RESPONSE" });
    const outcome = await synchronizeCalendar(provider, { from: NOW, to: NOW });
    expect(outcome.ok).toBe(false);
    expect(outcome.attempts).toBe(1); // not retryable
  });

  it("provider sync success upserts fixture events with revision provenance", async () => {
    await client.economicEvent.deleteMany({ where: { provider: "MOCK" } }); // fresh import per run
    const provider = createMockCalendarProvider(NOW);
    const outcome = await synchronizeCalendar(provider, {
      from: new Date(NOW.getTime() - 86_400_000),
      to: new Date(NOW.getTime() + 7 * 86_400_000),
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.fetched).toBeGreaterThanOrEqual(5);
    expect(outcome.imported).toBeGreaterThanOrEqual(5);
    const mock = await client.economicEvent.findFirstOrThrow({
      where: { provider: "MOCK", providerEventId: "mock-fed-1" },
    });
    expect(mock.impact).toBe("HIGH");
    const created = await client.economicEventRevision.findFirstOrThrow({
      where: { eventId: mock.id, field: "CREATED" },
    });
    expect(created.source).toBe("sync:MOCK");
    // Re-sync → everything unchanged, no new revisions.
    const again = await synchronizeCalendar(provider, {
      from: new Date(NOW.getTime() - 86_400_000),
      to: new Date(NOW.getTime() + 7 * 86_400_000),
    });
    expect(again.imported).toBe(0);
    expect(again.updated).toBe(0);
  });

  // ── Listing + range caps (§14) ────────────────────────────────────────────

  it("listing applies filters + pagination and enforces the 60-day range cap", async () => {
    currentTestUserId = userA;
    const stamp = Date.now();
    await importEconomicEventsCsvAction({
      csv: [
        CSV_HEADER,
        csvEvent({ name: `List USD Event ${stamp}`, at: "2026-12-03T13:30:00Z" }),
        csvEvent({
          name: `List GBP Event ${stamp}`,
          at: "2026-12-04T09:30:00Z",
          currency: "GBP",
          impact: "MEDIUM",
        }),
      ].join("\n"),
    });
    const base = new Date("2026-12-01T00:00:00.000Z");
    const all = await listCalendarEvents({
      from: base,
      to: new Date(base.getTime() + 7 * 86_400_000),
    });
    expect(all.total).toBeGreaterThanOrEqual(2);
    const usd = await listCalendarEvents({
      from: base,
      to: new Date(base.getTime() + 7 * 86_400_000),
      currency: "usd",
    });
    expect(usd.rows.every((r) => r.currency === "USD")).toBe(true);
    const paged = await listCalendarEvents({
      from: base,
      to: new Date(base.getTime() + 7 * 86_400_000),
      page: 1,
      pageSize: 1,
    });
    expect(paged.rows).toHaveLength(1);
    await expect(
      listCalendarEvents({ from: base, to: new Date(base.getTime() + 90 * 86_400_000) }),
    ).rejects.toThrow(/limited to 60 days/);
  });

  it("event detail includes the revision history (§12)", async () => {
    const event = await client.economicEvent.findFirstOrThrow({
      where: { eventName: "GBP Rate Decision" },
    });
    const detail = await getCalendarEventDetail(event.id);
    expect(detail?.revisions.length).toBeGreaterThanOrEqual(2);
  });

  it("global calendar status reflects a real lastSuccessAt (§10)", async () => {
    const status = await getGlobalCalendarStatus();
    expect(status.available).toBe(true);
    expect(status.lastSuccessAt).toBeTruthy();
  });

  // ── News settings ownership (§13) ─────────────────────────────────────────

  it("settings are per-user: defaults are independent, saves never leak across users", async () => {
    currentTestUserId = userA;
    await saveNewsRiskSettingsAction(
      newsRiskConfigSchema.parse({
        riskEngineMode: "BLOCK",
        blackoutModes: { HIGH: "BLOCK", MEDIUM: "OFF", LOW: "OFF" },
      }),
    );
    const a = await getNewsRiskSettings(userA);
    expect(a.riskEngineMode).toBe("BLOCK");
    currentTestUserId = userB;
    const b = await getNewsRiskSettings(userB);
    expect(b.riskEngineMode).toBe(DEFAULT_NEWS_RISK_CONFIG.riskEngineMode); // untouched default
    expect(b.riskEngineMode).not.toBe("BLOCK");
  });

  it("invalid config round-trips to defaults instead of corrupting the row", async () => {
    currentTestUserId = userB;
    const saved = await saveNewsRiskSettings(userB, { windows: "garbage" });
    expect(saved).toEqual(DEFAULT_NEWS_RISK_CONFIG);
  });

  // ── News evaluation + risk engine integration (§7/§8/§15) ─────────────────

  it("evaluateNewsRiskForInstrument maps EURUSD and surfaces the approaching event", async () => {
    currentTestUserId = userA;
    await saveNewsRiskSettings(userA, newsRiskConfigSchema.parse({})); // reset to defaults (HIGH = WARN)
    // Event 10 min ahead of the evaluation moment (default HIGH window 15 min).
    const at = new Date(Date.now() + 10 * 60_000);
    await upsertEvent(
      "CSV",
      {
        providerEventId: `ev-approach-${at.getTime()}`,
        eventName: "USD News Shock",
        country: "United States",
        currency: "USD",
        scheduledAt: at.toISOString(),
        impact: "HIGH",
        previousValue: null,
        forecastValue: null,
        actualValue: null,
        unit: null,
        status: "SCHEDULED",
        category: "OTHER",
        affectedInstruments: [],
        description: null,
        sourceUpdatedAt: null,
      },
      "csv-import:test",
    );
    const ctx = await evaluateNewsRiskForInstrument(userA, "EURUSD");
    expect(ctx.known).toBe(true);
    expect(ctx.currencies).toEqual(["EUR", "USD"]);
    expect(ctx.decision.outcome).toBe("ALLOW_WITH_WARNING"); // default HIGH mode = WARN
    expect(ctx.decision.relevantEvents.some((e) => e.eventName === "USD News Shock")).toBe(true);
  });

  it("risk engine: news BLOCK mode turns an in-window event into a blocking rule (§8)", async () => {
    currentTestUserId = userA;
    await saveNewsRiskSettings(
      userA,
      newsRiskConfigSchema.parse({
        riskEngineMode: "BLOCK",
        blackoutModes: { HIGH: "BLOCK", MEDIUM: "OFF", LOW: "OFF" },
      }),
    );
    const at = new Date(Date.now() + 5 * 60_000);
    await upsertEvent(
      "CSV",
      {
        providerEventId: `ev-block-${at.getTime()}`,
        eventName: "USD Block Shock",
        country: "United States",
        currency: "USD",
        scheduledAt: at.toISOString(),
        impact: "HIGH",
        previousValue: null,
        forecastValue: null,
        actualValue: null,
        unit: null,
        status: "SCHEDULED",
        category: "OTHER",
        affectedInstruments: [],
        description: null,
        sourceUpdatedAt: null,
      },
      "csv-import:test",
    );

    const result = await evaluateForexTradeRisk(
      userA,
      accountA,
      {
        symbol: "EURUSD",
        direction: "LONG",
        entryPrice: "1.08500",
        stopLossPrice: "1.08200",
        volumeLots: "0.35",
        estimatedCostsPerLot: null,
      },
      { now: new Date() },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const newsRule = result.decision.violatedRules.find((r) => r.code === "NEWS_BLACKOUT");
    expect(newsRule).toBeTruthy();
    expect(newsRule?.action).toBe("BLOCK");
    expect(result.decision.allowed).toBe(false);
    expect(result.decision.reasonCodes).toContain("NEWS_BLACKOUT");
    // The engine still ran ALL other rules (news never bypasses them).
    expect(result.decision.remainingRiskBudget).toBeTruthy();
  });

  it("risk engine: news WARN mode produces a warning, never a block (§8)", async () => {
    currentTestUserId = userA;
    await saveNewsRiskSettings(
      userA,
      newsRiskConfigSchema.parse({
        riskEngineMode: "WARN",
        blackoutModes: { HIGH: "WARN", MEDIUM: "OFF", LOW: "OFF" },
      }),
    );
    const result = await evaluateForexTradeRisk(
      userA,
      accountA,
      {
        symbol: "EURUSD",
        direction: "LONG",
        entryPrice: "1.08500",
        stopLossPrice: "1.08200",
        volumeLots: "0.35",
        estimatedCostsPerLot: null,
      },
      { now: new Date() },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const newsRule = result.decision.violatedRules.find((r) => r.code === "NEWS_BLACKOUT");
    expect(newsRule?.action).toBe("WARN");
  });

  it("risk engine: news mode OFF removes the news rule entirely (user choice)", async () => {
    currentTestUserId = userA;
    await saveNewsRiskSettings(userA, newsRiskConfigSchema.parse({ riskEngineMode: "OFF" }));
    const result = await evaluateForexTradeRisk(
      userA,
      accountA,
      {
        symbol: "EURUSD",
        direction: "LONG",
        entryPrice: "1.08500",
        stopLossPrice: "1.08200",
        volumeLots: "0.35",
        estimatedCostsPerLot: null,
      },
      { now: new Date() },
    );
    if (!result.ok) return;
    expect(result.decision.violatedRules.some((r) => r.code === "NEWS_BLACKOUT")).toBe(false);
    // Restore a warning-mode profile for later fixtures.
    await saveForexRiskProfile(userA, accountA, {});
  });

  // ── Planner snapshot preservation (§9/§15) ────────────────────────────────

  it("plan snapshots news risk AT the planned entry time; later revisions never rewrite it", async () => {
    currentTestUserId = userA;
    // Event 90 min AFTER the planned entry — outside the 30-min blackout,
    // inside the 2h recent horizon → snapshot must capture it as APPROACHING context.
    const plannedEntry = new Date(Date.now() + 60 * 60_000);
    const eventAt = new Date(plannedEntry.getTime() + 90 * 60_000);
    await upsertEvent(
      "CSV",
      {
        providerEventId: `ev-plan-${eventAt.getTime()}`,
        eventName: `Planned Entry Event ${eventAt.getTime()}`,
        country: "United States",
        currency: "USD",
        scheduledAt: eventAt.toISOString(),
        impact: "HIGH",
        previousValue: null,
        forecastValue: "3.0",
        actualValue: null,
        unit: "%",
        status: "SCHEDULED",
        category: "OTHER",
        affectedInstruments: [],
        description: null,
        sourceUpdatedAt: null,
      },
      "csv-import:test",
    );

    const created = await createTradePlanAction({
      tradingAccountId: accountA,
      symbol: "EURUSD",
      direction: "BUY",
      plannedEntry: "1.08500",
      stopLoss: "1.08200",
      riskBasis: "EQUITY",
      riskPercentage: 1,
      plannedEntryTime: plannedEntry,
    });
    expect(created.ok).toBe(true);
    const planId = created.ok ? created.id! : "";
    const plan = await client.tradePlan.findUniqueOrThrow({ where: { id: planId } });
    const snapshot = plan.newsRiskSnapshot as {
      outcome: string;
      relevantEvents: { eventName: string; forecastValue?: string | null }[];
      evaluatedAt: string;
    };
    expect(snapshot.outcome).toBeTruthy();
    expect(snapshot.evaluatedAt.startsWith(plannedEntry.toISOString().slice(0, 13))).toBe(true);
    expect(snapshot.relevantEvents.some((e) => e.eventName.startsWith("Planned Entry Event"))).toBe(
      true,
    );

    // Event is revised AFTER planning → revision recorded, snapshot untouched.
    await upsertEvent(
      "CSV",
      {
        providerEventId: `ev-plan-${eventAt.getTime()}`,
        eventName: `Planned Entry Event ${eventAt.getTime()}`,
        country: "United States",
        currency: "USD",
        scheduledAt: eventAt.toISOString(),
        impact: "HIGH",
        previousValue: null,
        forecastValue: "9.9",
        actualValue: null,
        unit: "%",
        status: "SCHEDULED",
        category: "OTHER",
        affectedInstruments: [],
        description: null,
        sourceUpdatedAt: new Date().toISOString(),
      },
      "csv-import:test",
    );
    const revision = await client.economicEventRevision.findFirst({
      where: {
        event: { providerEventId: `ev-plan-${eventAt.getTime()}` },
        field: "forecastValue",
        newValue: "9.9",
      },
    });
    expect(revision).toBeTruthy();
    const detail = await getPlanDetailAction(planId);
    if (!detail.ok || !detail.plan) throw new Error("detail missing");
    const stillSnapshot = detail.plan.newsRiskSnapshot as {
      relevantEvents: { eventName: string; scheduledAt: string; forecastValue?: string | null }[];
    };
    const plannedEvent = stillSnapshot.relevantEvents.find(
      (e) =>
        e.scheduledAt === eventAt.toISOString() && e.eventName.startsWith("Planned Entry Event"),
    );
    // DB Decimal canonicalizes "3.0" → "3" — the ORIGINAL numeric value is preserved.
    expect(["3", "3.0"]).toContain(plannedEvent?.forecastValue);
    const detailEvent = await client.economicEvent.findFirstOrThrow({
      where: { providerEventId: `ev-plan-${eventAt.getTime()}` },
    });
    expect(detailEvent.forecastValue?.toString()).toBe("9.9"); // live row carries the new value
  });

  it("detail exposes the news snapshot fields to the UI (§9)", async () => {
    currentTestUserId = userA;
    const plan = await client.tradePlan.findFirstOrThrow({
      where: { userId: userA, newsRiskSnapshot: { not: undefined } },
      orderBy: { createdAt: "desc" },
    });
    const detail = await getPlanDetailAction(plan.id);
    if (!detail.ok || !detail.plan) throw new Error("detail missing");
    expect(detail.plan.newsRiskSnapshot).toBeTruthy();
    expect(detail.plan.newsEvaluatedAt).toBeTruthy();
  });

  // ── Notification sweep targets (§11/§15) ──────────────────────────────────

  it("approaching-notification sweep honors impact thresholds + currency filters", async () => {
    currentTestUserId = userA;
    await saveNewsRiskSettings(
      userA,
      newsRiskConfigSchema.parse({
        notifications: {
          enabled: true,
          minImpact: "HIGH",
          minutesBefore: 60,
          currencies: ["USD"],
          quietHours: null,
        },
      }),
    );
    await saveNewsRiskSettings(
      userB,
      newsRiskConfigSchema.parse({ notifications: { enabled: false } }),
    );
    const now = new Date();
    await upsertEvent(
      "CSV",
      {
        providerEventId: `ev-notify-${now.getTime()}`,
        eventName: "Notify High USD",
        country: "United States",
        currency: "USD",
        scheduledAt: new Date(now.getTime() + 30 * 60_000).toISOString(),
        impact: "HIGH",
        previousValue: null,
        forecastValue: null,
        actualValue: null,
        unit: null,
        status: "SCHEDULED",
        category: "OTHER",
        affectedInstruments: [],
        description: null,
        sourceUpdatedAt: null,
      },
      "csv-import:test",
    );
    await upsertEvent(
      "CSV",
      {
        providerEventId: `ev-notify-med-${now.getTime()}`,
        eventName: "Notify Medium USD",
        country: "United States",
        currency: "USD",
        scheduledAt: new Date(now.getTime() + 30 * 60_000).toISOString(),
        impact: "MEDIUM",
        previousValue: null,
        forecastValue: null,
        actualValue: null,
        unit: null,
        status: "SCHEDULED",
        category: "OTHER",
        affectedInstruments: [],
        description: null,
        sourceUpdatedAt: null,
      },
      "csv-import:test",
    );
    const targets = await listUsersForApproachingNotifications(now);
    const targetA = targets.find((t) => t.userId === userA);
    expect(targetA).toBeTruthy();
    const eventsA = await client.economicEvent.findMany({
      where: { id: { in: targetA!.eventIds } },
      select: { impact: true },
    });
    expect(eventsA.every((e) => e.impact === "HIGH")).toBe(true); // MEDIUM filtered by minImpact
    expect(targets.find((t) => t.userId === userB)).toBeUndefined(); // notifications disabled
  });
});

/** Same-row fixture helper for cancellation/unchanged upserts. */
function sameReimport(event: {
  providerEventId: string;
  eventName: string;
  country: string;
  currency: string;
  scheduledAt: Date;
  impact: string;
  previousValue: unknown;
  forecastValue: unknown;
  actualValue: unknown;
  unit: string | null;
  status: string;
  category: string | null;
  description: string | null;
}): Parameters<typeof upsertEvent>[1] {
  return {
    providerEventId: event.providerEventId,
    eventName: event.eventName,
    country: event.country,
    currency: event.currency,
    scheduledAt: event.scheduledAt.toISOString(),
    impact: event.impact,
    previousValue: event.previousValue?.toString() ?? null,
    forecastValue: event.forecastValue?.toString() ?? null,
    actualValue: event.actualValue?.toString() ?? null,
    unit: event.unit,
    status: event.status,
    category: event.category,
    affectedInstruments: [],
    description: event.description,
    sourceUpdatedAt: null,
  } as Parameters<typeof upsertEvent>[1];
}
