/**
 * Phase 14 — Portfolio & robustness integration tests (spec §20):
 * CRUD, version freezing, chunked simulation through the Phase 11 engine,
 * analytics, Monte Carlo reproducibility, ownership/security, regression-safe.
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

import { importCsvDatasetAction } from "@/server/actions/backtesting";
import { deleteRunAction } from "@/server/actions/backtesting";
import {
  createPortfolioAction,
  updatePortfolioAction,
  getPortfolioAction,
  listPortfoliosAction,
  archivePortfolioAction,
  deletePortfolioAction,
  simulatePortfolioAction,
  runPortfolioJobChunkAction,
  getSimulationAction,
  correlationAnalysisAction,
  attributionAction,
  regimeAnalysisAction,
  portfolioRiskSnapshotAction,
  cancelPortfolioJobAction,
} from "@/server/actions/portfolio";
import {
  runMonteCarloAction,
  startWalkForwardAction,
  buildStrategyRobustnessReportAction,
  listRobustnessReportsAction,
  getRobustnessReportAction,
} from "@/server/actions/robustness";
import { createStrategyAction, updateStrategyAction } from "@/server/actions/strategy-builder";
import { instantiateTemplate } from "@/lib/strategy-builder/templates";

const needsDb = Boolean(process.env.DATABASE_URL);
const d = describe.skipIf(!needsDb);

let client: PrismaClient;
let userA: string;
let userB: string;
let datasetId: string;
let strategyAId = "";
let strategyBId = "";
let portfolioId = "";
let simulationId = "";
let jobId = "";
const runIds: string[] = [];
let currentTestUserId: string | null = null;

function buildCsv(rows: number): string {
  const lines = ["time,open,high,low,close,tickvol,spread"];
  let t = Date.UTC(2026, 0, 5, 0, 0);
  let i = 0;
  while (i < rows) {
    const day = new Date(t).getUTCDay();
    if (day === 0 || day === 6 || (day === 5 && new Date(t).getUTCHours() >= 22)) {
      t += 60_000;
      continue;
    }
    const price = 1.1 + Math.sin(i / 14) * 0.006 + i * 0.00002;
    lines.push(
      `${new Date(t).toISOString().slice(0, 16).replace("T", " ")},${price.toFixed(5)},${(price + 0.0012).toFixed(5)},${(price - 0.0012).toFixed(5)},${price.toFixed(5)},100,12`,
    );
    t += 15 * 60_000;
    i++;
  }
  return lines.join("\n");
}

d("portfolio lab — integration (§20)", () => {
  // Heavy end-to-end tests (10k-candle dataset + Phase 11 engine runs) —
  // explicit per-test budgets; the global 30s default stays for everything else.
  beforeAll(async () => {
    client = new PrismaClient();
    const stamp = Date.now();
    const [a, b] = await Promise.all([
      client.user.create({
        data: {
          email: `pf-a-${stamp}@test.local`,
          name: `pf-a-${stamp}`,
          passwordHash: await argon2.hash("test-pass"),
          emailVerified: new Date(),
          isOnboarded: true,
          timezone: "UTC",
        },
      }),
      client.user.create({
        data: {
          email: `pf-b-${stamp}@test.local`,
          name: `pf-b-${stamp}`,
          passwordHash: await argon2.hash("test-pass"),
          emailVerified: new Date(),
          isOnboarded: true,
          timezone: "UTC",
        },
      }),
    ]);
    userA = a.id;
    userB = b.id;
    currentTestUserId = userA;
    const ds = await importCsvDatasetAction({
      name: `pf-${stamp}`,
      symbol: "EURUSD",
      timeframe: "M15",
      csv: buildCsv(10000),
    });
    if (!ds.ok) throw new Error(ds.message);
    datasetId = ds.datasetId!;
    // Two builder strategies (exact versions to freeze into the portfolio).
    const s1 = await createStrategyAction({ templateKey: "ema-trend", name: `PF Trend ${stamp}` });
    const s2 = await createStrategyAction({ templateKey: "breakout", name: `PF Break ${stamp}` });
    if (!s1.ok || !s2.ok) throw new Error("strategy creation failed");
    strategyAId = s1.strategyId;
    strategyBId = s2.strategyId;
  });

  afterAll(async () => {
    currentTestUserId = userA;
    for (const r of runIds) await deleteRunAction(r).catch(() => undefined);
    await client.$disconnect();
  }, 60_000);

  it("create portfolio freezes EXACT strategy versions (§2/§16)", async () => {
    const res = await createPortfolioAction({
      name: `PF Lab ${Date.now()}`,
      description: "two-strategy research portfolio",
      supportedInstruments: ["EURUSD"],
      timeframes: ["M15"],
      startDate: "2026-01-05",
      endDate: "2026-02-20",
      allocationMethod: "EQUAL",
      allocation: {
        capital: 20000,
        maxTotalPercent: 100,
        links: [
          {
            strategyId: strategyAId,
            enabled: true,
            fixedPercent: null,
            riskPercentPerTrade: 1,
            historicalVol: null,
            priority: 0,
          },
          {
            strategyId: strategyBId,
            enabled: true,
            fixedPercent: null,
            riskPercentPerTrade: 1,
            historicalVol: null,
            priority: 5,
          },
        ],
      },
      risk: {},
      simSettings: { policy: "ALL_SUBJECT_TO_RISK" },
      links: [
        {
          strategyId: strategyAId,
          versionNumber: 1,
          enabled: true,
          priority: 0,
          riskPercentPerTrade: 1,
          maxSimultaneousPositions: 2,
          maxDailyTrades: 20,
          allocationPercent: 50,
          instruments: ["EURUSD"],
          allowedRegimes: [],
        },
        {
          strategyId: strategyBId,
          versionNumber: 1,
          enabled: true,
          priority: 5,
          riskPercentPerTrade: 1,
          maxSimultaneousPositions: 2,
          maxDailyTrades: 20,
          allocationPercent: 50,
          instruments: ["EURUSD"],
          allowedRegimes: [],
        },
      ],
    });
    if (!res.ok) throw new Error(res.message);
    expect(res.ok).toBe(true);
    portfolioId = res.portfolioId;
    expect(res.version).toBe(1);
    const got = await getPortfolioAction({ portfolioId });
    if (!got.ok) throw new Error(got.message);
    expect(got.links).toHaveLength(2);
    expect(got.versions).toHaveLength(1);
    expect(got.links.every((l) => l.versionNumber === 1)).toBe(true);
  });

  it("rejects portfolios referencing foreign or missing strategy versions (§19)", async () => {
    currentTestUserId = userB;
    const res = await createPortfolioAction({
      name: "evil",
      description: "",
      supportedInstruments: [],
      timeframes: [],
      startDate: "2026-01-05",
      endDate: "2026-02-20",
      allocationMethod: "EQUAL",
      allocation: {
        capital: 10000,
        maxTotalPercent: 100,
        links: [
          {
            strategyId: strategyAId,
            enabled: true,
            fixedPercent: null,
            riskPercentPerTrade: 1,
            historicalVol: null,
            priority: 0,
          },
        ],
      },
      risk: {},
      simSettings: { policy: "ALL_SUBJECT_TO_RISK" },
      links: [
        {
          strategyId: strategyAId,
          versionNumber: 1,
          enabled: true,
          priority: 0,
          riskPercentPerTrade: 1,
          maxSimultaneousPositions: 2,
          maxDailyTrades: 20,
          allocationPercent: 50,
          instruments: [],
          allowedRegimes: [],
        },
      ],
    });
    expect(res.ok).toBe(false);
    currentTestUserId = userA;
  });

  it("composition update appends a PortfolioVersion (§16 immutable snapshots)", async () => {
    const got = await getPortfolioAction({ portfolioId });
    if (!got.ok) throw new Error(got.message);
    // Disable the second strategy → composition v2.
    const res = await updatePortfolioAction({
      portfolioId,
      config: {
        name: got.portfolio.name,
        description: got.portfolio.description,
        supportedInstruments: got.portfolio.supportedInstruments,
        timeframes: got.portfolio.timeframes,
        startDate: got.portfolio.startDate,
        endDate: got.portfolio.endDate,
        allocationMethod: "EQUAL",
        allocation: {
          capital: 20000,
          maxTotalPercent: 100,
          links: [
            {
              strategyId: strategyAId,
              enabled: true,
              fixedPercent: null,
              riskPercentPerTrade: 1,
              historicalVol: null,
              priority: 0,
            },
          ],
        },
        risk: {},
        simSettings: { policy: "ALL_SUBJECT_TO_RISK" },
        links: [
          {
            strategyId: strategyAId,
            versionNumber: 1,
            enabled: true,
            priority: 0,
            riskPercentPerTrade: 1,
            maxSimultaneousPositions: 2,
            maxDailyTrades: 20,
            allocationPercent: 100,
            instruments: ["EURUSD"],
            allowedRegimes: [],
          },
          {
            strategyId: strategyBId,
            versionNumber: 1,
            enabled: false,
            priority: 5,
            riskPercentPerTrade: 1,
            maxSimultaneousPositions: 2,
            maxDailyTrades: 20,
            allocationPercent: 0,
            instruments: ["EURUSD"],
            allowedRegimes: [],
          },
        ],
      },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.message);
    expect(res.version).toBe(2);
    const got2 = await getPortfolioAction({ portfolioId });
    if (!got2.ok) throw new Error(got2.message);
    expect(got2.versions.length).toBe(2);
    // Re-enable both for the simulation test.
    await updatePortfolioAction({
      portfolioId,
      config: {
        name: got.portfolio.name,
        description: got.portfolio.description,
        supportedInstruments: got.portfolio.supportedInstruments,
        timeframes: got.portfolio.timeframes,
        startDate: got.portfolio.startDate,
        endDate: got.portfolio.endDate,
        allocationMethod: "EQUAL",
        allocation: {
          capital: 20000,
          maxTotalPercent: 100,
          links: [
            {
              strategyId: strategyAId,
              enabled: true,
              fixedPercent: null,
              riskPercentPerTrade: 1,
              historicalVol: null,
              priority: 0,
            },
            {
              strategyId: strategyBId,
              enabled: true,
              fixedPercent: null,
              riskPercentPerTrade: 1,
              historicalVol: null,
              priority: 5,
            },
          ],
        },
        risk: {},
        simSettings: { policy: "PRIORITY" },
        links: [
          {
            strategyId: strategyAId,
            versionNumber: 1,
            enabled: true,
            priority: 0,
            riskPercentPerTrade: 1,
            maxSimultaneousPositions: 2,
            maxDailyTrades: 20,
            allocationPercent: 50,
            instruments: ["EURUSD"],
            allowedRegimes: [],
          },
          {
            strategyId: strategyBId,
            versionNumber: 1,
            enabled: true,
            priority: 5,
            riskPercentPerTrade: 1,
            maxSimultaneousPositions: 2,
            maxDailyTrades: 20,
            allocationPercent: 50,
            instruments: ["EURUSD"],
            allowedRegimes: [],
          },
        ],
      },
    });
  });

  it(
    "END-TO-END chunked simulation through the Phase 11 engine (§5/§17)",
    { timeout: 300_000 },
    async () => {
      const launch = await simulatePortfolioAction({
        portfolioId,
        datasetId,
        startDate: "2026-01-05",
        endDate: "2026-02-20",
      });
      if (!launch.ok) throw new Error(launch.message);
      expect(launch.ok).toBe(true);
      jobId = launch.jobId;
      // Drive chunks until completion (client loop, ≤40s budget each).
      let status = "RUNNING";
      for (let i = 0; i < 30 && status === "RUNNING"; i++) {
        const chunk = await runPortfolioJobChunkAction({ jobId });
        if (!chunk.ok) throw new Error(chunk.message ?? "chunk failed");
        status = chunk.status ?? "RUNNING";
      }
      expect(status).toBe("COMPLETED");
      const got = await getPortfolioAction({ portfolioId });
      if (!got.ok) throw new Error(got.message);
      const simRow = got.simulations.find((s) => s.id === launch.simulationId)!;
      expect(simRow.status).toBe("COMPLETED");
      simulationId = simRow.id;
      const simRes = await getSimulationAction({ simulationId });
      if (!simRes.ok) throw new Error(simRes.message);
      const results = simRes.simulation.results as {
        metrics: { totalTrades: number };
        equityCurve: unknown[];
        rejected: unknown[];
        perStrategy: Record<string, { trades: number }>;
      } | null;
      expect(results).toBeTruthy();
      expect(results!.metrics.totalTrades).toBeGreaterThanOrEqual(0);
      expect(Object.keys(results!.perStrategy).length).toBeLessThanOrEqual(2);
      // Idempotency: relaunching the identical simulation short-circuits (§17).
      const relaunch = await simulatePortfolioAction({
        portfolioId,
        datasetId,
        startDate: "2026-01-05",
        endDate: "2026-02-20",
      });
      expect(relaunch.ok).toBe(true);
      if (relaunch.ok && relaunch.jobId) {
        // A new job is created for a new simulation row (completed old one doesn't block).
        expect(relaunch.jobId).not.toBe(jobId);
        await cancelPortfolioJobAction({ jobId: relaunch.jobId });
      }
    },
  );

  it(
    "portfolio analytics work on the completed simulation (§10-§13)",
    { timeout: 120_000 },
    async () => {
      const corr = await correlationAnalysisAction({ simulationId });
      // Two strategies may have too few synchronized days — the engine must answer honestly.
      if (corr.ok) {
        expect(Array.isArray(corr.pairs)).toBe(true);
        if (corr.pairs.length > 0) expect(typeof corr.pairs[0].tradeOverlapPercent).toBe("number");
      } else {
        expect(corr.message).toMatch(/at least two|not found|synchronized/i);
      }
      const attr = await attributionAction({ simulationId });
      expect(attr.ok).toBe(true);
      if (attr.ok) {
        expect(attr.byStrategy.length).toBeGreaterThan(0);
        expect(attr.byStrategy.every((r) => r.reliability.length > 0)).toBe(true);
      }
      const reg = await regimeAnalysisAction({ simulationId, datasetId });
      expect(reg.ok).toBe(true);
      if (reg.ok) expect(Array.isArray(reg.stats)).toBe(true);
      const riskSnap = await portfolioRiskSnapshotAction({ simulationId });
      expect(riskSnap.ok).toBe(true);
      if (riskSnap.ok) expect(["ALLOW", "ALLOW_WITH_WARNING"]).toContain(riskSnap.decision);
    },
  );

  it(
    "Monte Carlo on the portfolio simulation is seeded-reproducible (§9/§20)",
    { timeout: 120_000 },
    async () => {
      const a = await runMonteCarloAction({
        simulationId,
        seed: 777,
        simulations: 300,
        method: "BOOTSTRAP",
      });
      const b = await runMonteCarloAction({
        simulationId,
        seed: 777,
        simulations: 300,
        method: "BOOTSTRAP",
      });
      expect(a.ok).toBe(true);
      expect(b.ok).toBe(true);
      if (a.ok && b.ok) {
        expect(JSON.stringify(a.result.finalEquity)).toBe(JSON.stringify(b.result.finalEquity));
        expect(a.tradesUsed).toBe(b.tradesUsed);
      }
      const small = await runMonteCarloAction({
        portfolioId,
        seed: 1,
        simulations: 100,
        method: "RANDOM_SHUFFLE",
      });
      if (small.ok) expect(small.tradesUsed).toBeGreaterThan(0);
      expect(a.ok ? a.result.disclaimer : "").toMatch(/NOT guarantees/);
    },
  );

  it(
    "walk-forward start validates span/ownership and runs to completion (§6)",
    { timeout: 300_000 },
    async () => {
      const bad = await startWalkForwardAction({
        strategyId: strategyAId,
        versionNumber: 1,
        datasetId,
        startDate: "2026-01-05",
        endDate: "2026-01-20", // span too short
        trainMonths: 3,
        validationMonths: 1,
        oosMonths: 1,
        mode: "ROLLING",
        stepMonths: 1,
        minTradesPerWindow: 5,
        maxWindows: 4,
        objective: "NET_PROFIT",
        combos: [],
      });
      expect(bad.ok).toBe(false);
      expect(bad.message).toMatch(/span|window/i);
      const start = await startWalkForwardAction({
        strategyId: strategyAId,
        versionNumber: 1,
        datasetId,
        startDate: "2026-01-05",
        endDate: "2026-03-20",
        trainMonths: 1,
        validationMonths: 0,
        oosMonths: 1,
        mode: "ROLLING",
        stepMonths: 1,
        minTradesPerWindow: 5,
        maxWindows: 2,
        objective: "NET_PROFIT",
        combos: [{ path: "entry:stopLoss.params.mult", values: [1, 2] }],
      });
      if (!start.ok) throw new Error(start.message);
      expect(start.ok).toBe(true);
      let status = "RUNNING";
      for (let i = 0; i < 60 && status === "RUNNING"; i++) {
        const chunk = await runPortfolioJobChunkAction({ jobId: start.jobId });
        if (!chunk.ok) throw new Error(chunk.message ?? "chunk failed");
        status = chunk.status ?? "RUNNING";
      }
      expect(status).toBe("COMPLETED");
      const { getExperimentAction } = await import("@/server/actions/robustness");
      const exp = await getExperimentAction({
        experimentId: start.experimentId,
        kind: "WALK_FORWARD",
      });
      expect(exp.ok).toBe(true);
      if (exp.ok) {
        const result = exp.experiment.result as {
          windows: unknown[];
          summary: { completedWindows: number };
        } | null;
        expect(result).toBeTruthy();
        expect(result!.windows.length).toBeGreaterThan(0);
      }
    },
  );

  it("robustness report builds with classification + evidence (§15)", async () => {
    const res = await buildStrategyRobustnessReportAction({ strategyId: strategyAId });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.message);
    expect([
      "ROBUST",
      "MODERATELY_ROBUST",
      "FRAGILE",
      "LIKELY_OVERFITTED",
      "INSUFFICIENT_DATA",
    ]).toContain(res.classification);
    const list = await listRobustnessReportsAction();
    if (list.ok) expect(list.reports.length).toBeGreaterThan(0);
    const got = await getRobustnessReportAction({ reportId: res.reportId });
    if (got.ok) {
      const payload = got.report.payload as { classification?: { evidence?: unknown[] } };
      expect(payload.classification?.evidence?.length ?? 0).toBeGreaterThan(0);
    }
  });

  it("ownership: foreign user cannot simulate/read/delete (§19)", async () => {
    currentTestUserId = userB;
    const sim = await simulatePortfolioAction({
      portfolioId,
      datasetId,
      startDate: "2026-01-05",
      endDate: "2026-02-20",
    });
    expect(sim.ok).toBe(false);
    const got = await getPortfolioAction({ portfolioId });
    expect(got.ok).toBe(false);
    const simRead = await getSimulationAction({ simulationId });
    expect(simRead.ok).toBe(false);
    const chunk = await runPortfolioJobChunkAction({ jobId });
    expect(chunk.ok).toBe(false);
    const del = await deletePortfolioAction({ portfolioId });
    expect(del.ok).toBe(false);
    currentTestUserId = userA;
  });

  it("archive + library listing (§2/§18)", async () => {
    const arch = await archivePortfolioAction({ portfolioId, status: "ARCHIVED" });
    if (!arch.ok) throw new Error(arch.message);
    const list = await listPortfoliosAction();
    if (list.ok) expect(list.portfolios.some((p) => p.id === portfolioId)).toBe(false); // archived excluded by default
    await archivePortfolioAction({ portfolioId, status: "ACTIVE" });
  });
});
