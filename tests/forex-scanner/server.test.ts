import { beforeEach, describe, expect, it, vi } from "vitest";

const dbMock = {
  scannerConfiguration: {
    findUnique: vi.fn(),
    create: vi.fn(),
    upsert: vi.fn(),
  },
  scannerWatchlist: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    count: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
  scannerWatchlistInstrument: {
    create: vi.fn(),
    findFirst: vi.fn(),
    update: vi.fn(),
    deleteMany: vi.fn(),
  },
  scannerCandidate: {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    findMany: vi.fn(),
    upsert: vi.fn(),
    update: vi.fn(),
  },
  scannerCandidateEvidence: {
    deleteMany: vi.fn(),
    createMany: vi.fn(),
  },
  scannerCandidateLifecycleEvent: {
    create: vi.fn(),
  },
  scannerEvaluation: {
    findFirst: vi.fn(),
    create: vi.fn(),
  },
  scannerAlert: {
    findFirst: vi.fn(),
    update: vi.fn(),
    count: vi.fn(),
    findMany: vi.fn(),
  },
  scannerJob: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  tradingAccount: {
    findFirst: vi.fn(),
  },
};

vi.mock("@/lib/db", () => ({ db: dbMock }));

vi.mock("@/server/lib/require-user", () => ({
  requireUser: vi.fn(async () => ({ userId: "user-1" })),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: vi.fn(async () => ({ success: true, remaining: 10, reset: Date.now() + 60_000 })),
}));

vi.mock("@/server/actions/notifications", () => ({
  createNotificationIfAllowed: vi.fn(async () => undefined),
}));

vi.mock("@/server/lib/calendar/service", () => ({
  evaluateNewsRiskForInstrument: vi.fn(async () => ({
    decision: {
      outcome: "INSUFFICIENT_DATA",
      blackoutStatus: "UNAVAILABLE",
      reasons: [{ code: "NO_DATA", message: "No calendar data" }],
      relevantEvents: [],
      dataFreshness: { available: false, stale: false },
    },
  })),
}));

vi.mock("@/server/lib/risk/forex-engine", () => ({
  evaluateForexTradeRisk: vi.fn(async () => ({
    ok: true,
    decision: {
      outcome: "BLOCK",
      reasonCodes: ["DAILY_LOSS_LIMIT"],
      warnings: [],
      violatedRules: [{ code: "DAILY_LOSS_LIMIT", message: "Limit exceeded", action: "BLOCK" }],
    },
  })),
}));

vi.mock("@/lib/market-data/service", () => {
  class MockMarketDataService {
    async getCandles() {
      const now = Date.UTC(2026, 10, 29, 12, 0, 0);
      const candles = Array.from({ length: 80 }, (_, i) => ({
        time: new Date(now - (80 - i) * 15 * 60_000),
        open: 1.1 + i * 0.0001,
        high: 1.1005 + i * 0.0001,
        low: 1.0995 + i * 0.0001,
        close: 1.1002 + i * 0.0001,
        volume: 100,
      }));
      return {
        data: candles,
        provider: "UNIFIED_STORE",
        meta: { freshness: "LIVE", completeCandle: true, stalenessWarning: null },
      };
    }
  }
  return {
    MarketDataService: MockMarketDataService,
    loadServiceOptions: vi.fn(async () => ({})),
  };
});

vi.mock("@/lib/strategy-builder", () => ({
  buildAnalysisBundle: vi.fn(() => ({ atr: [0.0012] })),
  catalogList: vi.fn(() => []),
  compileStrategy: vi.fn(),
  evaluateGroup: vi.fn(() => ({ satisfied: true, conditions: [] })),
  generateExplanation: vi.fn(() => "explanation"),
}));

vi.mock("@/lib/strategy-builder/templates", () => ({
  builtinTemplates: vi.fn(() => [
    {
      id: "ict-smc-core",
      profile: "ICT",
      instantiate: () => ({
        meta: { profile: "ICT" },
        entryAction: { direction: "LONG" },
        longEntry: { op: "AND", conditions: [{ id: "STRUCTURE", required: true }] },
        shortEntry: { op: "AND", conditions: [] },
      }),
    },
  ]),
}));

function resetDb() {
  for (const group of Object.values(dbMock)) {
    for (const fn of Object.values(group as Record<string, any>)) {
      if (fn && typeof fn.mockReset === "function") fn.mockReset();
    }
  }
}

beforeEach(() => {
  resetDb();
  dbMock.scannerConfiguration.findUnique.mockResolvedValue(null);
  dbMock.scannerConfiguration.create.mockImplementation(async ({ data }: any) => ({
    id: "cfg-1",
    ...data,
  }));
  dbMock.scannerConfiguration.upsert.mockImplementation(async ({ where, create, update }: any) => ({
    id: "cfg-1",
    userId: where.userId,
    ...create,
    ...update,
  }));
  dbMock.scannerWatchlist.findFirst.mockResolvedValue(null);
  dbMock.scannerCandidate.findFirst.mockResolvedValue(null);
  dbMock.scannerCandidate.findUnique.mockResolvedValue(null);
  dbMock.scannerCandidate.upsert.mockImplementation(async ({ create, update }: any) => ({
    id: "cand-1",
    ...create,
    ...update,
  }));
  dbMock.scannerEvaluation.findFirst.mockResolvedValue(null);
  dbMock.scannerEvaluation.create.mockResolvedValue({ id: "eval-1" });
  dbMock.scannerCandidateEvidence.deleteMany.mockResolvedValue({ count: 0 });
  dbMock.scannerCandidateEvidence.createMany.mockResolvedValue({ count: 0 });
  dbMock.scannerCandidateLifecycleEvent.create.mockResolvedValue({ id: "life-1" });
  dbMock.scannerJob.findUnique.mockResolvedValue(null);
  dbMock.scannerJob.create.mockImplementation(async ({ data }: any) => ({
    id: "job-1",
    attempts: 0,
    ...data,
  }));
  dbMock.scannerJob.update.mockImplementation(async ({ where, data }: any) => ({
    id: where.id,
    attempts: 0,
    ...data,
  }));
  dbMock.scannerJob.updateMany.mockResolvedValue({ count: 0 });
  dbMock.scannerJob.findMany.mockResolvedValue([]);
});

describe("forex scanner server", () => {
  it("validates scanner config input and rejects invalid interval", async () => {
    const { validateConfigInput } = await import("@/server/lib/scanner/guards");
    expect(() => validateConfigInput({ scanIntervalMinutes: 1 })).toThrow();
    const ok = validateConfigInput({ scanIntervalMinutes: 15, timeframes: ["h1", "m15"] });
    expect(ok.scanIntervalMinutes).toBe(15);
    expect(ok.timeframes).toEqual(["M15", "H1"]);
  });

  it("rejects ownership when updating a candidate not owned by user", async () => {
    const { updateScannerCandidateAction } = await import("@/server/actions/forex-scanner");
    dbMock.scannerCandidate.findFirst.mockResolvedValueOnce(null);
    const res = await updateScannerCandidateAction("cand-x", { pinned: true });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.message).toMatch(/not found/i);
  });

  it("does not promote BLOCKED/risk-blocked candidates to READY", async () => {
    const { updateScannerCandidateAction } = await import("@/server/actions/forex-scanner");
    dbMock.scannerCandidate.findFirst.mockResolvedValueOnce({
      id: "cand-1",
      status: "BLOCKED",
      pinned: false,
      dismissed: false,
      symbol: "EURUSD",
    });
    const res = await updateScannerCandidateAction("cand-1", { status: "READY" });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.message).toMatch(/cannot be promoted/i);
    expect(dbMock.scannerCandidate.update).not.toHaveBeenCalled();
  });

  it("treats missing/unavailable news as insufficient data, never ALLOW", async () => {
    const { evaluateScannerInstrument } = await import("@/server/lib/scanner/evaluate");
    dbMock.tradingAccount.findFirst.mockResolvedValue({
      id: "acct-1",
      name: "Demo",
      currency: "USD",
    });

    const res = await evaluateScannerInstrument({
      userId: "user-1",
      symbol: "EURUSD",
      profile: "ICT",
      now: new Date("2026-11-29T12:00:00Z"),
    });

    expect(res.ok).toBe(true);
    const evalCreate = dbMock.scannerEvaluation.create.mock.calls[0]?.[0];
    expect(evalCreate).toBeTruthy();
    expect(evalCreate.data.newsResult.outcome).toBe("INSUFFICIENT_DATA");
    expect(evalCreate.data.newsResult.outcome).not.toBe("ALLOW");
    expect(evalCreate.data.decision).not.toBe("ALLOW");
  });

  it("generates stable dedupe keys for equivalent scan job requests", async () => {
    const { scanJobDedupeKey } = await import("@/server/lib/scanner/queue");
    const a = scanJobDedupeKey({
      userId: "u1",
      watchlistId: "w1",
      symbol: "eurusd",
      profile: "ict",
      kind: "MANUAL",
    });
    const b = scanJobDedupeKey({
      userId: "u1",
      watchlistId: "w1",
      symbol: "EURUSD",
      profile: "ICT",
      kind: "MANUAL",
    });
    const c = scanJobDedupeKey({
      userId: "u1",
      watchlistId: "w2",
      symbol: "EURUSD",
      profile: "ICT",
      kind: "MANUAL",
    });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it("serializes candidate DTOs without Date or Decimal leakage", async () => {
    const { serializeCandidate, serializeCandidateDetail } =
      await import("@/server/lib/scanner/serialize");
    const decimalLike = { toString: () => "1.2345" };
    const row = {
      id: "cand-1",
      symbol: "EURUSD",
      direction: "LONG",
      strategyId: "s1",
      strategyVersion: "v1",
      timeframe: "M15",
      status: "READY",
      score: 82,
      quality: "STRONG",
      decision: "ALLOW_WITH_WARNING",
      summary: "summary",
      riskStatus: "ALLOW",
      newsRisk: "ALLOW_WITH_WARNING",
      session: "LONDON",
      dataStatus: [],
      entryZone: { low: 1.1, high: 1.2 },
      stopLoss: decimalLike,
      takeProfit: [decimalLike, 1.3],
      rr: decimalLike,
      pinned: false,
      dismissed: false,
      reviewedAt: new Date("2026-11-29T12:00:00Z"),
      lastEvaluatedAt: new Date("2026-11-29T12:05:00Z"),
      expiresAt: new Date("2026-11-29T12:20:00Z"),
      concentrationGroup: "EUR",
      evidence: [
        {
          category: "RISK",
          code: "RISK_ALLOW",
          label: "Risk ok",
          status: "PASS",
          source: "forex-risk-engine",
          observedAt: new Date("2026-11-29T12:05:00Z"),
          weight: decimalLike,
          level: decimalLike,
          timestampMs: 123456789n as any,
          required: true,
        },
      ],
      lifecycleEvents: [
        {
          fromStatus: "DETECTED",
          toStatus: "READY",
          reason: "ok",
          createdAt: new Date("2026-11-29T12:05:00Z"),
        },
      ],
      evaluations: [
        {
          id: "ev-1",
          evaluatedAt: new Date("2026-11-29T12:05:00Z"),
          score: 82,
          quality: "STRONG",
          decision: "ALLOW_WITH_WARNING",
          strategyResult: { plan: { rr: decimalLike } },
          newsResult: {},
          riskResult: {},
        },
      ],
      outcome: { kind: "MANUAL", result: "WIN", pnl: decimalLike, note: "ok" },
    };

    const dto = serializeCandidate(row);
    const detail = serializeCandidateDetail(row);
    const json = JSON.stringify({ dto, detail });

    expect(json).not.toContain("[object Object]");
    expect(json).not.toMatch(/"stopLoss"\s*:\s*\{/);
    expect(json).not.toMatch(/"rr"\s*:\s*\{/);
    expect(dto.lastEvaluatedAt).toBe("2026-11-29T12:05:00.000Z");
    expect(dto.reviewedAt).toBe("2026-11-29T12:00:00.000Z");
    expect(dto.stopLoss).toBe("1.2345");
    expect(dto.takeProfits).toEqual(["1.2345", "1.3"]);
    expect(detail.evidence[0].observedAt).toBe("2026-11-29T12:05:00.000Z");
    expect(detail.outcome?.pnl).toBe("1.2345");
  });
});
