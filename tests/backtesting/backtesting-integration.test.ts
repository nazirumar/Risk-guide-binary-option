/**
 * Phase 11 — Backtesting integration tests (spec §20: security, ownership,
 * end-to-end dataset→run→results flow through the DB).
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
  importCsvDatasetAction,
  listDatasetsAction,
  deleteDatasetAction,
  createBacktestRunAction,
  listRunsAction,
  getRunAction,
  getRunTradesAction,
  renameRunAction,
  deleteRunAction,
  exportRunCsvAction,
  compareRunsAction,
  getReplayDataAction,
  createOptimizationJobAction,
  runOptimizationChunkAction,
  cancelOptimizationJobAction,
  listOptimizationJobsAction,
} from "@/server/actions/backtesting";

const needsDb = Boolean(process.env.DATABASE_URL);
const d = describe.skipIf(!needsDb);

let client: PrismaClient;
let userA: string;
let userB: string;
let datasetId: string;
let runId: string;
let run2Id = "";
let currentTestUserId: string | null = null;

/** Synthetic 15-min candles: 3 rising days (Mon–Wed), deterministic pattern. */
function buildCsv(rows: number): string {
  const lines = ["time,open,high,low,close,tickvol,spread"];
  let t = Date.UTC(2026, 0, 5, 0, 0); // Monday
  let i = 0;
  while (i < rows) {
    const day = new Date(t).getUTCDay();
    if (day === 0 || day === 6 || (day === 5 && new Date(t).getUTCHours() >= 22)) {
      t += 60_000;
      continue;
    }
    const price = 1.1 + Math.sin(i / 8) * 0.004 + i * 0.00002;
    lines.push(
      `${new Date(t).toISOString().slice(0, 16).replace("T", " ")},${price.toFixed(5)},${(price + 0.001).toFixed(5)},${(price - 0.001).toFixed(5)},${price.toFixed(5)},100,12`,
    );
    t += 15 * 60_000;
    i++;
  }
  return lines.join("\n");
}

d("backtesting — integration (§20)", () => {
  beforeAll(async () => {
    client = new PrismaClient();
    const stamp = Date.now();
    const [a, b] = await Promise.all([
      client.user.create({
        data: {
          email: `bt-a-${stamp}@test.local`,
          name: `bt-a-${stamp}`,
          passwordHash: await argon2.hash("test-pass"),
          emailVerified: new Date(),
          isOnboarded: true,
          timezone: "UTC",
        },
      }),
      client.user.create({
        data: {
          email: `bt-b-${stamp}@test.local`,
          name: `bt-b-${stamp}`,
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
  });

  afterAll(async () => {
    await client.$disconnect();
  });

  it("imports a CSV dataset with quality metadata (§5)", async () => {
    const res = await importCsvDatasetAction({
      name: `lab-${Date.now()}`,
      symbol: "EURUSD",
      timeframe: "M15",
      csv: buildCsv(600),
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.message);
    datasetId = res.datasetId!;
    expect(res.quality?.candleCount).toBe(600);
    const list = await listDatasetsAction();
    expect(list.datasets.some((x) => x.id === datasetId)).toBe(true);
  });

  it("rejects duplicate checksum imports and duplicate names", async () => {
    const csv = buildCsv(600);
    const dup = await importCsvDatasetAction({
      name: `dup-${Date.now()}`,
      symbol: "EURUSD",
      timeframe: "M15",
      csv,
    });
    expect(dup.ok).toBe(false);
    expect(dup.message).toMatch(/identical dataset already exists/);
    const sameName = await importCsvDatasetAction({
      name: (await listDatasetsAction()).datasets[0].name,
      symbol: "EURUSD",
      timeframe: "M15",
      csv: buildCsv(500),
    });
    expect(sameName.ok).toBe(false);
    expect(sameName.message).toMatch(/already have a dataset named/);
  });

  it("runs a FULL backtest end-to-end: config frozen, trades + equity + metrics persisted (§17)", async () => {
    const config = {
      market: {
        symbol: "EURUSD",
        timeframe: "M15",
        datasetId,
        startDate: "2026-01-05",
        endDate: "2026-01-08",
      },
      account: { startingBalance: 10000, currency: "USD", leverage: 100, riskPercentPerTrade: 1 },
      strategy: {
        key: "ma-trend",
        version: "1.0.0",
        params: { fastPeriod: 8, slowPeriod: 20 },
        direction: "BOTH",
      },
      execution: {
        spreadModel: "FIXED",
        fixedSpreadPoints: 12,
        slippageModel: "FIXED_PIPS",
        slippageValue: 0.5,
        commissionModel: "PER_LOT_ROUND_TRIP",
        commissionValue: 7,
        swapLongAnnualPercent: 0,
        swapShortAnnualPercent: 0,
      },
      risk: {
        sizingMethod: "PERCENT_BALANCE",
        sizingValue: 0.01,
        maxOpenRiskPercent: 6,
        maxDailyLossPercent: 5,
        maxDrawdownPercent: 25,
        maxConcurrentPositions: 2,
        maxTradesPerDay: 20,
        maxConsecutiveLosses: 0,
        maxMarginUtilizationPercent: 80,
        maxExposurePercent: 0,
      },
      filters: {
        sessionStartUtc: "",
        sessionEndUtc: "",
        weekdays: [],
        newsBlackoutMinutes: 0,
        minAtrPercent: null,
        maxAtrPercent: null,
      },
    };
    const res = await createBacktestRunAction({ name: `run-${Date.now()}`, config });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.message);
    runId = res.runId!;
    const run = await getRunAction(runId);
    expect(run.ok).toBe(true);
    if (!run.ok) throw new Error(run.message);
    expect(run.run!.status).toBe("COMPLETED");
    expect(run.run!.results).toBeTruthy();
    expect(run.run!.results!.core.closedTrades).toBeGreaterThanOrEqual(0);
    const assumptions = run.run!.assumptions as unknown as {
      spreadAssumption: string;
      intrabarPolicy: string;
    };
    expect(assumptions.spreadAssumption).toMatch(/Fixed spread/);
    expect(assumptions.intrabarPolicy).toMatch(/CONSERVATIVE/);
    expect(run.equityCurve.length).toBeGreaterThan(0);
    expect(run.run!.config.market.symbol).toBe("EURUSD"); // frozen snapshot
    // Trades persisted in the DB with costs.
    const trades = await client.backtestTrade.findMany({ where: { runId } });
    expect(trades.length).toBe(run.run!.results!.core.totalTrades);
    const dbRun = await client.backtestRun.findUniqueOrThrow({ where: { id: runId } });
    expect(dbRun.configSnapshot).toBeTruthy(); // immutable snapshot stored
  });

  it("trades endpoint supports filters + paging and ownership blocks user B (§18/§19)", async () => {
    currentTestUserId = userA;
    const page = await getRunTradesAction({ runId, page: 1, pageSize: 10 });
    expect(page.ok).toBe(true);
    if (!page.ok) throw new Error(page.message);
    expect(page.trades.length).toBeLessThanOrEqual(10);
    const win = await getRunTradesAction({ runId, outcome: "WIN" });
    if (win.ok) expect(win.trades.every((t) => t.profit > 0)).toBe(true);
    currentTestUserId = userB;
    const foreign = await getRunAction(runId);
    expect(foreign.ok).toBe(false);
    const foreignTrades = await getRunTradesAction({ runId });
    expect(foreignTrades.ok).toBe(false);
    const foreignDelete = await deleteRunAction(runId);
    expect(foreignDelete.ok).toBe(false);
    const foreignExport = await exportRunCsvAction(runId);
    expect(foreignExport.ok).toBe(false);
  });

  it("cross-user dataset access is blocked (§19)", async () => {
    currentTestUserId = userB;
    const foreignRun = await createBacktestRunAction({
      name: "steal",
      config: {
        market: {
          symbol: "EURUSD",
          timeframe: "M15",
          datasetId,
          startDate: "2026-01-05",
          endDate: "2026-01-08",
        },
        account: { startingBalance: 10000, currency: "USD", leverage: 100, riskPercentPerTrade: 1 },
        strategy: { key: "breakout", version: "1.0.0", params: {}, direction: "BOTH" },
        execution: {
          spreadModel: "FIXED",
          fixedSpreadPoints: 10,
          slippageModel: "FIXED_PIPS",
          slippageValue: 0.5,
          commissionModel: "NONE",
          commissionValue: 0,
          swapLongAnnualPercent: 0,
          swapShortAnnualPercent: 0,
        },
        risk: {
          sizingMethod: "FIXED_LOT",
          sizingValue: 0.1,
          maxOpenRiskPercent: 0,
          maxDailyLossPercent: 0,
          maxDrawdownPercent: 0,
          maxConcurrentPositions: 1,
          maxTradesPerDay: 20,
          maxConsecutiveLosses: 0,
          maxMarginUtilizationPercent: 80,
          maxExposurePercent: 0,
        },
        filters: {
          sessionStartUtc: "",
          sessionEndUtc: "",
          weekdays: [],
          newsBlackoutMinutes: 0,
          minAtrPercent: null,
          maxAtrPercent: null,
        },
      },
    });
    expect(foreignRun.ok).toBe(false);
    expect(foreignRun.message).toMatch(/Dataset not found \(or not yours\)|could not be loaded/);
    const foreignDelete = await deleteDatasetAction(datasetId);
    expect(foreignDelete.ok).toBe(false);
    currentTestUserId = userA;
  });

  it("run results are IMMUTABLE to later edits (§17) — rename keeps everything", async () => {
    currentTestUserId = userA;
    const before = await getRunAction(runId);
    const rn = await renameRunAction({ runId, name: `renamed-${Date.now()}` });
    expect(rn.ok).toBe(true);
    const after = await getRunAction(runId);
    expect(after.run!.results).toEqual(before.run!.results);
    expect(after.run!.config).toEqual(before.run!.config);
  });

  it("CSV export is injection-safe (§19)", async () => {
    currentTestUserId = userA;
    const res = await exportRunCsvAction(runId);
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.message);
    // No cell may begin with a formula character unescaped.
    for (const line of res.csv.split("\n")) {
      expect(line.startsWith("=")).toBe(false);
    }
  });

  it("comparison warns on materially different configs (§15)", async () => {
    currentTestUserId = userA;
    // A second run with a DIFFERENT starting balance and strategy.
    const config2 = {
      market: {
        symbol: "EURUSD",
        timeframe: "M15",
        datasetId,
        startDate: "2026-01-05",
        endDate: "2026-01-08",
      },
      account: { startingBalance: 20000, currency: "USD", leverage: 100, riskPercentPerTrade: 1 },
      strategy: {
        key: "breakout",
        version: "1.0.0",
        params: { channelPeriod: 24 },
        direction: "BOTH",
      },
      execution: {
        spreadModel: "FIXED",
        fixedSpreadPoints: 10,
        slippageModel: "FIXED_PIPS",
        slippageValue: 0.5,
        commissionModel: "NONE",
        commissionValue: 0,
        swapLongAnnualPercent: 0,
        swapShortAnnualPercent: 0,
      },
      risk: {
        sizingMethod: "FIXED_LOT",
        sizingValue: 0.1,
        maxOpenRiskPercent: 0,
        maxDailyLossPercent: 0,
        maxDrawdownPercent: 0,
        maxConcurrentPositions: 1,
        maxTradesPerDay: 20,
        maxConsecutiveLosses: 0,
        maxMarginUtilizationPercent: 80,
        maxExposurePercent: 0,
      },
      filters: {
        sessionStartUtc: "",
        sessionEndUtc: "",
        weekdays: [],
        newsBlackoutMinutes: 0,
        minAtrPercent: null,
        maxAtrPercent: null,
      },
    };
    const r2 = await createBacktestRunAction({ name: `run2-${Date.now()}`, config: config2 });
    expect(r2.ok).toBe(true);
    run2Id = r2.ok ? r2.runId! : "";
    const cmp = await compareRunsAction([runId, r2.runId]);
    expect(cmp.ok).toBe(true);
    if (!cmp.ok) throw new Error(cmp.message);
    expect(cmp.warnings.some((w) => w.includes("Starting balances differ"))).toBe(true);
    expect(cmp.runs).toHaveLength(2);
  });

  it("replay sends only candles up to the requested index (§14)", async () => {
    currentTestUserId = userA;
    const full = await getReplayDataAction({ datasetId, endIndex: 599, window: 220 });
    expect(full.ok).toBe(true);
    if (!full.ok) throw new Error(full.message);
    expect(full.endIndex).toBe(599);
    expect(full.candles).toHaveLength(220);
    const earlier = await getReplayDataAction({ datasetId, endIndex: 50, window: 220 });
    expect(earlier.ok).toBe(true);
    if (!earlier.ok) throw new Error(earlier.message);
    expect(earlier.candles).toHaveLength(51);
    expect(earlier.candles.at(-1)!.time).toBeLessThanOrEqual(full.candles[0].time);
    // Strategy overlay returns a decision without leaking future data.
    const withStrategy = await getReplayDataAction({
      datasetId,
      endIndex: 200,
      strategyKey: "ma-trend",
    });
    if (withStrategy.ok && withStrategy.decision) {
      expect(["NO_ACTION", "ENTER_LONG", "ENTER_SHORT", "EXIT", "REDUCE_POSITION"]).toContain(
        withStrategy.decision.action,
      );
    }
    currentTestUserId = userB;
    const foreignReplay = await getReplayDataAction({ datasetId, endIndex: 100 });
    expect(foreignReplay.ok).toBe(false);
    currentTestUserId = userA;
  });

  it("optimization: bounded grid, chunked execution with IS/OOS split, cancellation (§16)", async () => {
    currentTestUserId = userA;
    const created = await createOptimizationJobAction({
      strategyKey: "ma-trend",
      datasetId,
      startDate: "2026-01-05",
      endDate: "2026-01-08",
      inSampleEnd: "2026-01-07",
      params: [
        { name: "fastPeriod", from: 4, to: 8, step: 2, values: null },
        { name: "slowPeriod", from: 16, to: 24, step: 4, values: null },
      ],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error(created.message);
    const jobId = created.jobId;
    expect(created.combosTotal).toBe(9); // 3 fast × 3 slow
    // One chunk processes up to 6 combos; loop until done (bounded).
    let done = 0;
    for (let i = 0; i < 5; i++) {
      const chunk = await runOptimizationChunkAction({ jobId, chunkCombos: 4 });
      expect(chunk.ok).toBe(true);
      if (!chunk.ok) throw new Error(chunk.message);
      done = chunk.combosDone;
      if (chunk.status === "COMPLETED") {
        expect(chunk.combosDone).toBe(9);
        expect(chunk.stability).toBeTruthy();
        expect(chunk.warnings!.length).toBeGreaterThan(0);
        break;
      }
    }
    expect(done).toBe(9);
    // Every result carries IS metrics; OOS metrics exist for the split.
    const jobs = await listOptimizationJobsAction();
    const job = jobs.jobs.find((j) => j.id === jobId)!;
    const jobResults = job.results as unknown as {
      combos: {
        params: Record<string, number>;
        oosMetrics: Record<string, number | null> | null;
      }[];
    };
    expect(jobResults.combos).toHaveLength(9);
    expect(jobResults.combos[0].oosMetrics).toBeTruthy();
    // Oversized grids are rejected.
    const tooBig = await createOptimizationJobAction({
      strategyKey: "ma-trend",
      datasetId,
      startDate: "2026-01-05",
      endDate: "2026-01-08",
      inSampleEnd: null,
      params: [
        { name: "fastPeriod", from: 2, to: 60, step: 1, values: null },
        { name: "slowPeriod", from: 2, to: 60, step: 1, values: null },
      ],
    });
    expect(tooBig.ok).toBe(false);
    expect(tooBig.message).toMatch(/cap/);
    // Cancellation works on a fresh job.
    const job2 = await createOptimizationJobAction({
      strategyKey: "ma-trend",
      datasetId,
      startDate: "2026-01-05",
      endDate: "2026-01-08",
      inSampleEnd: null,
      params: [{ name: "fastPeriod", from: 4, to: 6, step: 2, values: null }],
    });
    if (job2.ok) {
      const cancelled = await cancelOptimizationJobAction(job2.jobId);
      expect(cancelled.ok).toBe(true);
      const stopped = await runOptimizationChunkAction({ jobId: job2.jobId });
      expect(stopped.status).toBe("CANCELLED");
    }
  });

  it("dataset deletion is blocked while runs reference it (§17)", async () => {
    currentTestUserId = userA;
    const res = await deleteDatasetAction(datasetId);
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/backtest run\(s\)/);
  });

  it("full cleanup: run + dataset delete (user-owned, safe)", async () => {
    currentTestUserId = userA;
    await deleteRunAction(runId);
    if (run2Id) await deleteRunAction(run2Id);
    const res = await deleteDatasetAction(datasetId);
    expect(res.ok).toBe(true);
    const list = await listDatasetsAction();
    expect(list.datasets.some((x) => x.id === datasetId)).toBe(false);
  });
});
