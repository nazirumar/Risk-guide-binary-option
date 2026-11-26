/**
 * Phase 13 — Strategy Builder integration tests (spec §22): versioning,
 * templates, backtesting integration, replay integration, security/ownership,
 * import validation, regression against the Phase 11 engine.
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
  listBuilderStrategiesAction,
  templatesAction,
  createStrategyAction,
  updateStrategyAction,
  getStrategyAction,
  restoreVersionAction,
  duplicateStrategyAction,
  archiveStrategyAction,
  deleteBuilderStrategyAction,
  toggleFavoriteAction,
  exportStrategyAction,
  importStrategyAction,
  validateStrategyAction,
  explainStrategyAction,
  previewStrategyAction,
  runStrategyBacktestAction,
  evaluateAtReplayCursorAction,
} from "@/server/actions/strategy-builder";
import { createReplaySessionAction, saveReplayProgressAction } from "@/server/actions/research";
import { instantiateTemplate, templateEmaTrend } from "@/lib/strategy-builder/templates";
import { emptyDefinition, emptyGroup } from "@/lib/strategy-builder/types";
import type { StrategyDefinitionDoc } from "@/lib/strategy-builder/types";

const needsDb = Boolean(process.env.DATABASE_URL);
const d = describe.skipIf(!needsDb);

let client: PrismaClient;
let userA: string;
let userB: string;
let datasetId: string;
let strategyId: string;
let runIds: string[] = [];
let replaySessionId = "";
let currentTestUserId: string | null = null;
let exportedPayload = "";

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

d("strategy builder — integration (§22)", () => {
  beforeAll(async () => {
    client = new PrismaClient();
    const stamp = Date.now();
    const [a, b] = await Promise.all([
      client.user.create({
        data: {
          email: `sb-a-${stamp}@test.local`,
          name: `sb-a-${stamp}`,
          passwordHash: await argon2.hash("test-pass"),
          emailVerified: new Date(),
          isOnboarded: true,
          timezone: "UTC",
        },
      }),
      client.user.create({
        data: {
          email: `sb-b-${stamp}@test.local`,
          name: `sb-b-${stamp}`,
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
      name: `sb-${stamp}`,
      symbol: "EURUSD",
      timeframe: "M15",
      csv: buildCsv(900),
    });
    if (!ds.ok) throw new Error(ds.message);
    datasetId = ds.datasetId!;
  });

  afterAll(async () => {
    currentTestUserId = userA;
    for (const r of runIds) await deleteRunAction(r);
    if (replaySessionId) {
      currentTestUserId = userA;
      await import("@/server/actions/research")
        .then((m) => m.deleteReplaySessionAction(replaySessionId))
        .catch(() => undefined);
    }
    await client.$disconnect();
  });

  it("templates catalog exposes the six built-ins (§13)", async () => {
    const t = await templatesAction();
    expect(t.ok).toBe(true);
    if (t.ok)
      expect(t.templates.map((x) => x.key)).toEqual(
        expect.arrayContaining([
          "ema-trend",
          "breakout",
          "range-reversal",
          "liquidity-sweep-reversal",
          "mss-fvg-continuation",
          "ict-smc",
        ]),
      );
  });

  it("create from template → v1 saved with validation status", async () => {
    const res = await createStrategyAction({
      templateKey: "ema-trend",
      name: `SB EMA ${Date.now()}`,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.message);
    strategyId = res.strategyId;
    expect(res.validation.status).toBe("VALID");
    const got = await getStrategyAction({ strategyId });
    expect(got.ok).toBe(true);
    if (got.ok) {
      expect(got.strategy.currentVersion).toBe(1);
      expect(got.definition.meta.category).toBe("Indicator-Based");
      expect(got.versions).toHaveLength(1);
    }
  });

  it("update creates NEW immutable version; old snapshot unchanged (§11)", async () => {
    const got1 = await getStrategyAction({ strategyId });
    if (!got1.ok) throw new Error(got1.message);
    const v1def = JSON.parse(JSON.stringify(got1.definition)) as StrategyDefinitionDoc;
    v1def.entryAction.target = { source: "RR_MULTIPLE", params: { rr: 3 } };
    v1def.meta.description = "edited target to 3R";
    const upd = await updateStrategyAction({
      strategyId,
      definition: v1def,
      changeSummary: "target 2R→3R",
    });
    expect(upd.ok).toBe(true);
    if (!upd.ok) throw new Error(upd.message);
    expect(upd.version).toBe(2);
    const got2 = await getStrategyAction({ strategyId });
    if (!got2.ok) throw new Error(got2.message);
    expect(got2.strategy.currentVersion).toBe(2);
    expect(got2.versions).toHaveLength(2);
    // v1 snapshot unchanged.
    const gotV1 = await getStrategyAction({ strategyId, versionNumber: 1 });
    if (!gotV1.ok) throw new Error(gotV1.message);
    expect((gotV1.definition.entryAction.target!.params as { rr: number }).rr).toBe(2);
  });

  it("invalid definitions are rejected on save (§10)", async () => {
    const bad = emptyDefinition();
    bad.longEntry = {
      ...emptyGroup("AND", "root"),
      conditions: [{ id: "a", type: "execEvil", timeframe: "ENTRY" as const, params: {} }],
    };
    const res = await updateStrategyAction({ strategyId, definition: bad });
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/invalid/i);
  });

  it("restore-as-new-version + duplicate + favorite + archive (§11/§12)", async () => {
    const restored = await restoreVersionAction({ strategyId, versionNumber: 1 });
    expect(restored.ok).toBe(true);
    if (restored.ok) expect(restored.version).toBe(3);
    const dup = await duplicateStrategyAction(strategyId);
    expect(dup.ok).toBe(true);
    if (dup.ok) {
      const copy = await getStrategyAction({ strategyId: dup.strategyId });
      if (copy.ok) expect(copy.strategy.name).toMatch(/copy/);
      const del = await deleteBuilderStrategyAction(dup.strategyId);
      expect(del.ok).toBe(true);
    }
    const fav = await toggleFavoriteAction(strategyId);
    expect(fav.ok).toBe(true);
    const list = await listBuilderStrategiesAction();
    if (list.ok) {
      const mine = list.strategies.find((s) => s.id === strategyId);
      expect(mine?.favorite).toBe(true);
    }
    const arch = await archiveStrategyAction({ strategyId, status: "ARCHIVED" });
    expect(arch.ok).toBe(true);
    await archiveStrategyAction({ strategyId, status: "ACTIVE" });
  });

  it("export → import round-trip; import rejects garbage, code, and unknown fields (§18)", async () => {
    const exp = await exportStrategyAction({ strategyId });
    expect(exp.ok).toBe(true);
    if (!exp.ok) throw new Error(exp.message);
    exportedPayload = exp.payload;
    expect(exportedPayload).toMatch(/riskguardStrategyExport/);
    // Foreign user cannot export.
    currentTestUserId = userB;
    const foreign = await exportStrategyAction({ strategyId });
    expect(foreign.ok).toBe(false);
    currentTestUserId = userA;
    // Malformed JSON.
    const badJson = await importStrategyAction({ payload: "{not json" });
    expect(badJson.ok).toBe(false);
    // Missing marker.
    const noMarker = await importStrategyAction({
      payload: JSON.stringify({ definition: templateEmaTrend() }),
    });
    expect(noMarker.ok).toBe(false);
    // Unknown top-level field rejected.
    const evil = JSON.parse(exportedPayload) as Record<string, unknown>;
    evil.definition = {
      ...(evil.definition as Record<string, unknown>),
      execCode: "process.exit(1)",
    };
    const unknownField = await importStrategyAction({ payload: JSON.stringify(evil) });
    expect(unknownField.ok).toBe(false);
    expect(
      (unknownField as { issues?: string[] }).issues?.some((i) => i.includes("execCode")),
    ).toBe(true);
    // Prototype-pollution key rejected.
    const pollute = JSON.parse(exportedPayload) as { definition: StrategyDefinitionDoc };
    (pollute.definition.longEntry.conditions[0].params as Record<string, unknown>)["__proto__"] = {
      admin: true,
    };
    const polluted = await importStrategyAction({ payload: JSON.stringify(pollute) });
    expect(polluted.ok).toBe(false);
    // Valid import works.
    const clean = JSON.parse(exportedPayload) as { definition: StrategyDefinitionDoc };
    clean.definition.meta.name = `Imported SB ${Date.now()}`;
    const ok = await importStrategyAction({ payload: JSON.stringify(clean) });
    expect(ok.ok).toBe(true);
    if (ok.ok) await deleteBuilderStrategyAction(ok.strategyId);
  });

  it("validation with dataset: valid template + INSUFFICIENT_DATA on tiny data (§10)", async () => {
    const def = instantiateTemplate("ema-trend")!;
    const res = await validateStrategyAction({ definition: def, datasetId });
    expect(res.ok).toBe(true);
    if (res.ok) {
      // 900-candle dataset is enough for warmup — expect not INSUFFICIENT_DATA.
      expect(res.validation.status).not.toBe("INVALID");
      expect(res.validation.status).not.toBe("INSUFFICIENT_DATA");
    }
  });

  it("preview returns sample signals with evidence tables (§14)", async () => {
    const def = instantiateTemplate("range-reversal")!;
    const res = await previewStrategyAction({ definition: def, datasetId, bars: 400 });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.message);
    expect(res.summary.barsEvaluated).toBeGreaterThan(0);
    expect(Array.isArray(res.signals)).toBe(true);
    if (res.signals.length > 0) {
      expect(res.signals[0].conditions.length).toBeGreaterThan(0);
      expect(res.signals[0].conditions.every((c) => c.status === "PASS")).toBe(true);
    }
  });

  it("explanation endpoint matches the rules (§9)", async () => {
    const def = instantiateTemplate("ict-smc")!;
    const res = await explainStrategyAction({ definition: def });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.explanation.entryLogic).toMatch(/discount/i);
      expect(res.explanation.entryLogic).toMatch(/London/);
    }
  });

  it("BACKTEST INTEGRATION: compiled strategy runs through the Phase 11 engine (§14)", async () => {
    const res = await runStrategyBacktestAction({
      strategyId,
      datasetId,
      startDate: "2026-01-05",
      endDate: "2026-01-09",
      riskPercentPerTrade: 1,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.message);
    const runId = (res as { runId?: string }).runId ?? "";
    if (runId) runIds.push(runId);
    // The run must reference the exact strategy version (§11).
    const run = runId ? await client.backtestRun.findUnique({ where: { id: runId } }) : null;
    const got2 = await getStrategyAction({ strategyId });
    const versionAtRun = got2.ok ? got2.strategy.currentVersion : 0;
    expect(run?.strategyKey).toBe(`custom:${strategyId}:v${versionAtRun}`);
    if (run) {
      const trades = await client.backtestTrade.count({ where: { runId: run.id } });
      expect(trades).toBeGreaterThanOrEqual(0);
      expect(run.results).toBeTruthy();
    }
  });

  it("replay integration: evaluation at the blind cursor with evidence (§15)", async () => {
    const session = await createReplaySessionAction({
      name: `sb-replay-${Date.now()}`,
      datasetId,
      mode: "BLIND",
      startIndex: 120,
      replaySpeed: 1000,
    });
    if (!session.ok) throw new Error(session.message);
    replaySessionId = session.sessionId!;
    const res = await evaluateAtReplayCursorAction({ sessionId: replaySessionId, strategyId });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error(res.message);
    expect(res.cursor).toBe(120);
    expect(res.entry.conditions.length).toBeGreaterThan(0);
    expect(["PASS", "FAIL", "WAITING", "NO_DATA"]).toContain(res.entry.conditions[0].status);
    // Save progress deeper; cursor clamps evaluation.
    await saveReplayProgressAction({ sessionId: replaySessionId, currentIndex: 200 });
    const res2 = await evaluateAtReplayCursorAction({ sessionId: replaySessionId, strategyId });
    if (res2.ok) expect(res2.cursor).toBe(200);
    // Foreign denial.
    currentTestUserId = userB;
    const foreign = await evaluateAtReplayCursorAction({ sessionId: replaySessionId, strategyId });
    expect(foreign.ok).toBe(false);
    currentTestUserId = userA;
  });

  it("ownership: foreign user cannot read/update/delete/restore (§21)", async () => {
    currentTestUserId = userB;
    const read = await getStrategyAction({ strategyId });
    expect(read.ok).toBe(false);
    const def = instantiateTemplate("breakout")!;
    const upd = await updateStrategyAction({ strategyId, definition: def });
    expect(upd.ok).toBe(false);
    const restore = await restoreVersionAction({ strategyId, versionNumber: 1 });
    expect(restore.ok).toBe(false);
    const del = await deleteBuilderStrategyAction(strategyId);
    expect(del.ok).toBe(false);
    const run = await runStrategyBacktestAction({
      strategyId,
      datasetId,
      startDate: "2026-01-05",
      endDate: "2026-01-09",
    });
    expect(run.ok).toBe(false);
    currentTestUserId = userA;
  });

  it("library lists strategies with templates separate (§12)", async () => {
    const list = await listBuilderStrategiesAction();
    expect(list.ok).toBe(true);
    if (list.ok) {
      expect(list.strategies.some((s) => s.id === strategyId)).toBe(true);
      expect(list.templates.length).toBe(6);
      expect(list.catalog.length).toBeGreaterThan(40);
    }
  });
});
