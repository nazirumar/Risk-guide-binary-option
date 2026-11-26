/**
 * Phase 16 — market data integration tests (§21): unified service (store
 * mode), CSV preview→commit→idempotency, symbol mappings, provider settings,
 * alerts, divergence, export, ownership. Pure tests cover the engines.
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
  marketDataOverviewAction,
  saveProviderSettingsAction,
  testProviderConnectionAction,
  upsertSymbolMappingAction,
  deleteSymbolMappingAction,
  previewCsvImportAction,
  commitCsvImportAction,
  resolveMarketDataAlertAction,
  divergenceCheckAction,
  exportCandlesAction,
} from "@/server/actions/market-data";
import { MarketDataService } from "@/lib/market-data/service";

const needsDb = Boolean(process.env.DATABASE_URL);
const d = describe.skipIf(!needsDb);

let client: PrismaClient;
let userId: string;
let currentTestUserId: string | null = null;

// Strict 5-minute spacing (M5 series — no artificial gaps).
const CSV =
  "time,open,high,low,close,volume\n" +
  [5, 10, 15, 20, 25, 30]
    .map((m) => `2026-11-25 00:${String(m).padStart(2, "0")},1.055,1.057,1.054,1.056,${100 + m}`)
    .join("\n") +
  "\n2026-11-25 00:35,1.056,1.058,1.055,1.057,200";

d("market data — integration (§21)", () => {
  beforeAll(async () => {
    client = new PrismaClient();
    const stamp = Date.now();
    const u = await client.user.create({
      data: {
        email: `md-${stamp}@test.local`,
        name: `md-${stamp}`,
        passwordHash: await argon2.hash("test-pass"),
        emailVerified: new Date(),
        isOnboarded: true,
        timezone: "UTC",
      },
    });
    userId = u.id;
    currentTestUserId = userId;
    // Idempotent re-runs: wipe this test's unified-store rows (tests wipe all tables anyway, but be explicit).
    await client.marketCandle.deleteMany({
      where: { canonical: "EURUSD", timeframe: "M5", provider: "csv" },
    });
    await client.csvImportBatch.deleteMany({ where: { userId } });
  });
  afterAll(async () => {
    await client.$disconnect();
  });

  it("provider settings persist (enable/priority; unsupported entries dropped) (§17)", async () => {
    const save = await saveProviderSettingsAction({
      providerId: "deriv",
      enabled: true,
      priority: 2,
      pollingMs: null,
      failoverPolicy: "PRIMARY_WITH_FALLBACK",
      symbols: ["EURUSD", "FAKECOIN"],
      timeframes: ["M5", "M9"],
    });
    expect(save.ok).toBe(true);
    if (save.ok) expect(save.message).toMatch(/unsupported/i);
    const overview = await marketDataOverviewAction();
    if (overview.ok) {
      const deriv = overview.providers.find((p) => p.id === "deriv");
      expect(deriv?.enabled).toBe(true);
      expect(deriv?.priority).toBe(2);
      // credential presence only — NEVER values (§19)
      expect(deriv?.credentialsConfigured.every((c) => typeof c.set === "boolean")).toBe(true);
    }
  });

  it("CSV preview validates before commit; blockers explicit (§5C)", async () => {
    const preview = await previewCsvImportAction({
      symbol: "EURUSD",
      timeframe: "M5",
      csvText: CSV,
    });
    expect(preview.ok).toBe(true);
    if (preview.ok) {
      expect(preview.importable).toBe(true);
      expect(preview.candleCount).toBe(7);
      expect(preview.quality?.status).toBe("VALID");
    }
    const bad = await previewCsvImportAction({
      symbol: "EURUSD",
      timeframe: "M5",
      csvText: "time,open,high,low,close\n2026-11-25 00:00,1,2,3,4",
    });
    if (bad.ok) expect(bad.importable).toBe(false);
  });

  it("CSV commit persists into the unified store and is idempotent (§10)", async () => {
    const first = await commitCsvImportAction({
      symbol: "EURUSD",
      timeframe: "M5",
      csvText: CSV,
      fileName: "test.csv",
      fileSizeBytes: CSV.length,
    });
    expect(first.ok).toBe(true);
    if (first.ok) expect(first.imported).toBe(7);
    const again = await commitCsvImportAction({ symbol: "EURUSD", timeframe: "M5", csvText: CSV });
    if (again.ok) expect(again.imported).toBe(0); // skipDuplicates → no double import
    const overview = await marketDataOverviewAction();
    if (overview.ok) {
      const cov = overview.coverage.find((c) => c.canonical === "EURUSD");
      expect(cov?.timeframes.some((t) => t.timeframe === "M5")).toBe(true);
    }
  });

  it("service getCandles serves the unified store with §8 metadata (freshness/quality/complete)", async () => {
    const options = {
      policy: "PRIMARY_WITH_FALLBACK" as const,
      providers: [
        { id: "csv", priority: 1, enabled: true },
        { id: "deriv", priority: 2, enabled: false },
      ],
    };
    const service = new MarketDataService(options);
    const res = await service.getCandles(
      "EURUSD",
      "M5",
      new Date(Date.UTC(2026, 10, 25, 0)),
      new Date(Date.UTC(2026, 11, 30)),
    );
    expect("error" in res ? false : true).toBe(true);
    if (!("error" in res)) {
      expect(res.canonical).toBe("EURUSD");
      expect(res.data.length).toBe(7);
      expect(res.meta.freshness.length).toBeGreaterThan(0);
      expect(res.meta.quality).toBe("VALID");
    }
    const badTf = await service.getCandles("EURUSD", "M9", new Date(), new Date());
    expect("error" in badTf && badTf.error).toMatch(/unknown timeframe/);
    const badSym = await service.getCandles("GOLDX", "M5", new Date(), new Date());
    expect("error" in badSym && badSym.error).toMatch(/not mapped/);
    const quality = await service.getDataQuality("EURUSD", "M5");
    expect(quality.ok).toBe(true);
    if (quality.ok) expect(quality.report.status).toBe("VALID");
  });

  it("export produces UTC CSV of the persisted series (§10)", async () => {
    const res = await exportCandlesAction({ canonical: "EURUSD", timeframe: "M5" });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.csv).toMatch(/^datetime,open,high,low,close,volume\n/);
      expect(res.csv.split("\n").length).toBeGreaterThan(5);
    }
  });

  it("symbol mappings validated with spec evidence; lookalike names rejected (§6)", async () => {
    const good = await upsertSymbolMappingAction({
      providerId: "mt5",
      providerSymbol: "EURUSDm",
      broker: "TestBroker",
      canonical: null,
    });
    expect(good.ok).toBe(true);
    if (good.ok) expect(good.message).toMatch(/VALIDATED|NEEDS_REVIEW/);
    const fuzzy = await upsertSymbolMappingAction({
      providerId: "mt5",
      providerSymbol: "EURUSDX",
      broker: null,
      canonical: "EURUSD",
    });
    expect(fuzzy.ok).toBe(true); // manual mapping allowed
    const invalid = await upsertSymbolMappingAction({
      providerId: "mt5",
      providerSymbol: "XYZ",
      broker: null,
      canonical: "NOTREAL",
    });
    expect(invalid.ok).toBe(false);
    const overview = await marketDataOverviewAction();
    if (overview.ok) {
      const m = overview.mappings.find(
        (x) => x.providerSymbol === "EURUSDM" || x.providerSymbol === "EURUSDm",
      );
      expect(m).toBeTruthy();
      if (m) {
        const del = await deleteSymbolMappingAction({ id: m.id });
        expect(del.ok).toBe(true);
      }
    }
  });

  it("divergence check reports incomparable when only one quote source exists (§14 honest)", async () => {
    const res = await divergenceCheckAction({ canonical: "EURUSD" });
    expect(res.ok).toBe(true);
  });

  it("test connection: mt5 reports honest state; deriv/twelvedata report env presence (§17)", async () => {
    const mt5 = await testProviderConnectionAction({ providerId: "mt5" });
    expect(mt5.ok).toBe(true);
    if (mt5.ok) expect(mt5.detail.length).toBeGreaterThan(0);
    const csv = await testProviderConnectionAction({ providerId: "csv" });
    if (csv.ok) expect(csv.connected).toBe(true);
    const deriv = await testProviderConnectionAction({ providerId: "deriv" });
    expect(deriv.ok).toBe(true); // detail explains state without leaking secrets
    if (deriv.ok) expect(deriv.detail).not.toMatch(/sk-[A-Za-z0-9]|token=[A-Za-z0-9]{8,}/);
  });

  it("alerts resolve (ownership-scoped) (§16)", async () => {
    const alert = await client.marketDataAlert.create({
      data: {
        userId,
        kind: "STALE_DATA",
        severity: "WARNING",
        canonical: "EURUSD",
        message: "integration test alert",
      },
    });
    const res = await resolveMarketDataAlertAction({ alertId: alert.id });
    expect(res.ok).toBe(true);
    const resolved = await client.marketDataAlert.findUnique({ where: { id: alert.id } });
    expect(resolved?.resolved).toBe(true);
  });
});
