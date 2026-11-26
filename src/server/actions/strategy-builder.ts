"use server";

/**
 * Phase 13 — Strategy Builder server actions (spec §19).
 * Authentication + ownership on EVERY action; definitions are validated
 * (definition-level + dataset-level) before save/backtest; import is a strict
 * allow-listed deep validation that rejects unknown fields, prototype
 * pollution and over-complex trees (§18/§21). Backtests reuse the Phase 11
 * engine via the compiled-strategy registry (no competing engine, §14).
 * No live execution anywhere (§21).
 */
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUser } from "@/server/lib/require-user";
import { rateLimit } from "@/lib/rate-limit";
import { revalidatePath } from "next/cache";
import {
  STRATEGY_CATEGORIES,
  validateDefinition,
  generateExplanation,
  compileStrategy,
  registerCompiledStrategy,
  unregisterCompiledStrategy,
  evaluateGroup,
  builtinTemplates,
  instantiateTemplate,
  catalogList,
} from "@/lib/strategy-builder";
import type { StrategyDefinitionDoc, RuleGroup, RuleCondition } from "@/lib/strategy-builder/types";
import { MAX_GROUP_DEPTH, MAX_TOTAL_CONDITIONS } from "@/lib/strategy-builder/types";
import { aggregateCandles, type Timeframe } from "@/lib/research";
import { loadDatasetCandles } from "@/server/lib/research/replay";
import { executeBacktest } from "@/server/lib/backtesting/runner";
import type { Candle } from "@/lib/backtesting/types";
import type { BuilderStrategy, BuilderStrategyVersion } from "@prisma/client";

// ─── Definition integrity: deep allow-listed walk (§18) ──────────────────────

const ALLOWED_NODE_KEYS = new Set(["id", "op", "conditions", "groups"]);
const ALLOWED_COND_KEYS = new Set(["id", "type", "timeframe", "params"]);

function checkNodeKeys(
  node: Record<string, unknown>,
  path: string,
  issues: string[],
  depth: number,
): void {
  if (depth > MAX_GROUP_DEPTH + 1) {
    issues.push(`${path}: nesting exceeds the depth limit (${MAX_GROUP_DEPTH}).`);
    return;
  }
  for (const k of Object.keys(node)) {
    if (!ALLOWED_NODE_KEYS.has(k)) issues.push(`${path}: unknown field "${k}" is not allowed.`);
  }
  if (node.op !== "AND" && node.op !== "OR") issues.push(`${path}: op must be AND or OR.`);
  const conditions = node.conditions;
  if (!Array.isArray(conditions)) issues.push(`${path}: conditions must be an array.`);
  else if (conditions.length > 15) issues.push(`${path}: more than 15 conditions in one group.`);
  else {
    for (const [i, raw] of (conditions as Record<string, unknown>[]).entries()) {
      if (typeof raw !== "object" || raw == null) {
        issues.push(`${path}.conditions[${i}]: not an object.`);
        continue;
      }
      for (const k of Object.keys(raw)) {
        if (!ALLOWED_COND_KEYS.has(k))
          issues.push(`${path}.conditions[${i}]: unknown field "${k}".`);
      }
      const params = raw.params;
      if (params != null && typeof params === "object") {
        for (const k of Object.keys(params as Record<string, unknown>)) {
          // Prototype-pollution / executable-looking keys are rejected outright.
          if (["__proto__", "constructor", "prototype", "function", "eval"].includes(k)) {
            issues.push(`${path}.conditions[${i}].params: forbidden key "${k}".`);
          }
        }
      }
    }
  }
  const groups = node.groups;
  if (!Array.isArray(groups)) issues.push(`${path}: groups must be an array.`);
  else if (groups.length > 5) issues.push(`${path}: more than 5 nested groups.`);
  else
    for (const [i, g] of (groups as Record<string, unknown>[]).entries()) {
      if (typeof g === "object" && g != null)
        checkNodeKeys(g as Record<string, unknown>, `${path}.groups[${i}]`, issues, depth + 1);
    }
}

function deepIntegrityCheck(def: unknown): string[] {
  const issues: string[] = [];
  if (typeof def !== "object" || def == null) return ["Definition must be an object."];
  const d = def as Record<string, unknown>;
  const allowedTop = new Set([
    "schemaVersion",
    "meta",
    "longEntry",
    "shortEntry",
    "entryAction",
    "exit",
    "filters",
    "risk",
  ]);
  for (const k of Object.keys(d)) {
    if (!allowedTop.has(k)) issues.push(`Unknown top-level field "${k}" is not allowed.`);
  }
  if (d.schemaVersion !== 1) issues.push("schemaVersion must be 1.");
  for (const root of ["longEntry", "shortEntry"]) {
    const node = d[root];
    if (typeof node === "object" && node != null)
      checkNodeKeys(node as Record<string, unknown>, root, issues, 1);
  }
  // Reject any string that looks like embedded code (defense in depth — JSON
  // cannot carry functions, but we also refuse suspicious payloads).
  const scanStrings = (v: unknown, path: string): void => {
    if (typeof v === "string") {
      if (v.length > 5000) issues.push(`${path}: string too long.`);
      if (
        /(function|=>|require\(|import\(|process\.|eval\()/i.test(v) &&
        path.endsWith(".text") === false &&
        !path.includes("description") &&
        !path.includes("name")
      ) {
        issues.push(`${path}: executable-looking content rejected.`);
      }
    } else if (Array.isArray(v)) v.forEach((x, i) => scanStrings(x, `${path}[${i}]`));
    else if (typeof v === "object" && v != null)
      for (const [k2, v2] of Object.entries(v)) scanStrings(v2, `${path}.${k2}`);
  };
  scanStrings(def, "(root)");
  return issues;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

async function ownedStrategy(userId: string, strategyId: string): Promise<BuilderStrategy | null> {
  return db.builderStrategy.findFirst({ where: { id: strategyId, userId } });
}

async function versionDef(
  strategyId: string,
  versionNumber: number,
): Promise<StrategyDefinitionDoc | null> {
  const v = await db.builderStrategyVersion.findUnique({
    where: { strategyId_versionNumber: { strategyId, versionNumber } },
  });
  return v ? (v.definition as unknown as StrategyDefinitionDoc) : null;
}

function metaFromDef(def: StrategyDefinitionDoc): {
  name: string;
  description: string;
  category: string;
  marketType: string;
  supportedInstruments: string[];
  entryTimeframe: string;
  htfTimeframe: string | null;
} {
  return {
    name: def.meta.name,
    description: def.meta.description,
    category: def.meta.category,
    marketType: def.meta.marketType,
    supportedInstruments: def.meta.supportedInstruments,
    entryTimeframe: def.meta.entryTimeframe,
    htfTimeframe: def.meta.htfTimeframe,
  };
}

async function newsInfoFor(
  symbol: string,
  fromMs: number,
  toMs: number,
): Promise<{
  available: boolean;
  events: { time: number; impact: string; currencies: string[] }[];
}> {
  const anyEvents = await db.economicEvent.count({ take: 1 });
  if (anyEvents === 0) return { available: false, events: [] };
  const rows = await db.economicEvent.findMany({
    where: {
      scheduledAt: { gte: new Date(fromMs - 24 * 3_600_000), lte: new Date(toMs + 24 * 3_600_000) },
      impact: { in: ["HIGH", "MEDIUM"] },
    },
    orderBy: { scheduledAt: "asc" },
    take: 500,
  });
  void symbol;
  return {
    available: true,
    events: rows.map((e) => ({
      time: e.scheduledAt.getTime(),
      impact: e.impact === "HIGH" ? "high" : "medium",
      currencies: [e.currency],
    })),
  };
}

// ─── Library (§12) ───────────────────────────────────────────────────────────

export async function listBuilderStrategiesAction() {
  const { userId } = await requireUser();
  const strategies = await db.builderStrategy.findMany({
    where: { userId },
    orderBy: [{ favorite: "desc" }, { updatedAt: "desc" }],
    take: 200,
    include: {
      versions: {
        orderBy: { versionNumber: "desc" },
        take: 1,
        select: { versionNumber: true, validationStatus: true, createdAt: true, definition: true },
      },
    },
  });
  // Last backtest per strategy (runs reference `custom:<id>:v<n>`).
  const ids = strategies.map((s) => s.id);
  const runs =
    ids.length > 0
      ? await db.backtestRun
          .findMany({
            where: {
              userId,
              strategyKey: { in: ids.map((id) => `custom:${id}:`), startsWith: undefined as never },
              archived: false,
            },
            orderBy: { createdAt: "desc" },
            take: 300,
            select: { strategyKey: true, createdAt: true },
          })
          .catch(() => [])
      : [];
  const lastRun = new Map<string, Date>();
  for (const r of runs as { strategyKey: string; createdAt: Date }[]) {
    const m = /^custom:([a-z0-9]+):/.exec(r.strategyKey);
    if (m && !lastRun.has(m[1])) lastRun.set(m[1], r.createdAt);
  }
  const templates = builtinTemplates().map((t) => {
    const def = t.build();
    return {
      key: t.key,
      title: t.title,
      category: def.meta.category,
      description: def.meta.description,
      entryTimeframe: def.meta.entryTimeframe,
      htfTimeframe: def.meta.htfTimeframe,
      conditionCount: countConds(def.longEntry) + countConds(def.shortEntry),
    };
  });
  return {
    ok: true as const,
    categories: STRATEGY_CATEGORIES,
    catalog: catalogList(),
    strategies: strategies.map((s) => {
      const v = s.versions[0];
      const def = v?.definition as unknown as StrategyDefinitionDoc | undefined;
      return {
        id: s.id,
        name: s.name,
        description: s.description,
        category: s.category,
        marketType: s.marketType,
        supportedInstruments: s.supportedInstruments,
        entryTimeframe: s.entryTimeframe,
        htfTimeframe: s.htfTimeframe,
        currentVersion: s.currentVersion,
        status: s.status,
        favorite: s.favorite,
        source: s.source,
        validationStatus: v?.validationStatus ?? null,
        conditionCount: def ? countConds(def.longEntry) + countConds(def.shortEntry) : 0,
        lastBacktestAt: lastRun.get(s.id)?.toISOString() ?? null,
        updatedAt: s.updatedAt.toISOString(),
      };
    }),
    templates,
  };
}

function countConds(g: RuleGroup): number {
  return g.conditions.length + g.groups.reduce((s2, sub) => s2 + countConds(sub), 0);
}

export async function templatesAction() {
  await requireUser();
  return {
    ok: true as const,
    templates: builtinTemplates().map((t) => ({
      key: t.key,
      title: t.title,
      definition: t.build(),
    })),
  };
}

// ─── CRUD + versioning (§11) ─────────────────────────────────────────────────

export async function createStrategyAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      templateKey: z.string().max(40).optional(),
      name: z.string().max(80).optional(),
      definition: z.unknown().optional(),
      changeSummary: z.string().max(500).optional(),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const limit = await rateLimit(`sb-create:${userId}`, 30, 600);
  if (!limit.success) return { ok: false as const, message: "Creation rate limit reached." };
  let def: StrategyDefinitionDoc;
  let source = "MANUAL";
  if (parsed.data.templateKey) {
    const t = instantiateTemplate(parsed.data.templateKey, parsed.data.name);
    if (!t) return { ok: false as const, message: "Unknown template." };
    def = t;
    source = `TEMPLATE:${parsed.data.templateKey}`;
  } else if (parsed.data.definition != null) {
    const integrity = deepIntegrityCheck(parsed.data.definition);
    if (integrity.length > 0)
      return {
        ok: false as const,
        message: `Definition rejected: ${integrity[0]}`,
        issues: integrity,
      };
    def = parsed.data.definition as StrategyDefinitionDoc;
  } else {
    return { ok: false as const, message: "Provide a templateKey or a definition." };
  }
  if (parsed.data.name) def.meta.name = parsed.data.name;
  const validation = validateDefinition(def);
  if (validation.status === "INVALID") {
    return {
      ok: false as const,
      message: "Definition is invalid — fix the errors first.",
      validation,
    };
  }
  const created = await db.builderStrategy.create({
    data: {
      userId,
      ...metaFromDef(def),
      currentVersion: 1,
      source,
      versions: {
        create: {
          versionNumber: 1,
          definition: JSON.parse(JSON.stringify(def)) as never,
          validationStatus: validation.status,
          changeSummary:
            parsed.data.changeSummary ??
            (source.startsWith("TEMPLATE") ? `Created from ${source.slice(9)}` : "Initial version"),
        },
      },
    },
    include: { versions: { orderBy: { versionNumber: "desc" }, take: 1 } },
  });
  revalidatePath("/app/forex-strategies");
  return {
    ok: true as const,
    message: "Strategy created (v1).",
    strategyId: created.id,
    validation,
  };
}

/** Save = NEW immutable version (§11). The previous snapshot is never mutated. */
export async function updateStrategyAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      strategyId: z.string().cuid(),
      definition: z.unknown(),
      changeSummary: z.string().max(500).optional(),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const strategy = await ownedStrategy(userId, parsed.data.strategyId);
  if (!strategy) return { ok: false as const, message: "Strategy not found (or not yours)." };
  const integrity = deepIntegrityCheck(parsed.data.definition);
  if (integrity.length > 0)
    return {
      ok: false as const,
      message: `Definition rejected: ${integrity[0]}`,
      issues: integrity,
    };
  const def = parsed.data.definition as StrategyDefinitionDoc;
  const validation = validateDefinition(def);
  if (validation.status === "INVALID") {
    return {
      ok: false as const,
      message: "Definition is invalid — fix the errors first.",
      validation,
    };
  }
  const nextVersion = strategy.currentVersion + 1;
  await db.$transaction([
    db.builderStrategyVersion.create({
      data: {
        strategyId: strategy.id,
        versionNumber: nextVersion,
        definition: JSON.parse(JSON.stringify(def)) as never,
        validationStatus: validation.status,
        changeSummary:
          parsed.data.changeSummary ?? `Edited (v${strategy.currentVersion} → v${nextVersion})`,
      },
    }),
    db.builderStrategy.update({
      where: { id: strategy.id },
      data: { ...metaFromDef(def), currentVersion: nextVersion },
    }),
  ]);
  revalidatePath("/app/forex-strategies");
  return {
    ok: true as const,
    message: `Saved as version ${nextVersion} (v${strategy.currentVersion} preserved).`,
    version: nextVersion,
    validation,
  };
}

export async function getStrategyAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      strategyId: z.string().cuid(),
      versionNumber: z.number().int().min(1).max(10_000).optional(),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const strategy = await ownedStrategy(userId, parsed.data.strategyId);
  if (!strategy) return { ok: false as const, message: "Strategy not found (or not yours)." };
  const vn = parsed.data.versionNumber ?? strategy.currentVersion;
  const definition = await versionDef(strategy.id, vn);
  if (!definition) return { ok: false as const, message: `Version ${vn} not found.` };
  const versions = await db.builderStrategyVersion.findMany({
    where: { strategyId: strategy.id },
    orderBy: { versionNumber: "desc" },
    select: { versionNumber: true, validationStatus: true, changeSummary: true, createdAt: true },
  });
  return {
    ok: true as const,
    strategy: {
      ...strategy,
      updatedAt: strategy.updatedAt.toISOString(),
      createdAt: strategy.createdAt.toISOString(),
    },
    versionNumber: vn,
    definition,
    versions: versions.map((v) => ({ ...v, createdAt: v.createdAt.toISOString() })),
  };
}

export async function restoreVersionAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({ strategyId: z.string().cuid(), versionNumber: z.number().int().min(1) })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const strategy = await ownedStrategy(userId, parsed.data.strategyId);
  if (!strategy) return { ok: false as const, message: "Strategy not found (or not yours)." };
  const def = await versionDef(strategy.id, parsed.data.versionNumber);
  if (!def)
    return { ok: false as const, message: `Version ${parsed.data.versionNumber} not found.` };
  const validation = validateDefinition(def);
  const nextVersion = strategy.currentVersion + 1;
  await db.$transaction([
    db.builderStrategyVersion.create({
      data: {
        strategyId: strategy.id,
        versionNumber: nextVersion,
        definition: JSON.parse(JSON.stringify(def)) as never,
        validationStatus: validation.status,
        changeSummary: `Restored from v${parsed.data.versionNumber}`,
      },
    }),
    db.builderStrategy.update({
      where: { id: strategy.id },
      data: { ...metaFromDef(def), currentVersion: nextVersion },
    }),
  ]);
  revalidatePath("/app/forex-strategies");
  return {
    ok: true as const,
    message: `v${parsed.data.versionNumber} restored as new version ${nextVersion}.`,
    version: nextVersion,
  };
}

export async function duplicateStrategyAction(strategyId: unknown) {
  const { userId } = await requireUser();
  const id = z.string().cuid().safeParse(strategyId);
  if (!id.success) return { ok: false as const, message: "Invalid id." };
  const strategy = await ownedStrategy(userId, id.data);
  if (!strategy) return { ok: false as const, message: "Strategy not found (or not yours)." };
  const def = await versionDef(strategy.id, strategy.currentVersion);
  if (!def) return { ok: false as const, message: "Current version missing." };
  const copy = await db.builderStrategy.create({
    data: {
      userId,
      ...metaFromDef({ ...def, meta: { ...def.meta, name: `${def.meta.name} (copy)` } }),
      currentVersion: 1,
      status: "ACTIVE",
      favorite: false,
      source: strategy.source.startsWith("TEMPLATE") ? strategy.source : "MANUAL",
      versions: {
        create: {
          versionNumber: 1,
          definition: JSON.parse(
            JSON.stringify({ ...def, meta: { ...def.meta, name: `${def.meta.name} (copy)` } }),
          ) as never,
          validationStatus: "VALID",
          changeSummary: `Duplicated from ${strategy.name} v${strategy.currentVersion}`,
        },
      },
    },
  });
  revalidatePath("/app/forex-strategies");
  return { ok: true as const, message: "Strategy duplicated.", strategyId: copy.id };
}

export async function archiveStrategyAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({ strategyId: z.string().cuid(), status: z.enum(["ACTIVE", "ARCHIVED"]) })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const strategy = await ownedStrategy(userId, parsed.data.strategyId);
  if (!strategy) return { ok: false as const, message: "Strategy not found (or not yours)." };
  await db.builderStrategy.update({
    where: { id: strategy.id },
    data: { status: parsed.data.status },
  });
  revalidatePath("/app/forex-strategies");
  return {
    ok: true as const,
    message: `Strategy ${parsed.data.status === "ARCHIVED" ? "archived" : "unarchived"}.`,
  };
}

export async function deleteBuilderStrategyAction(strategyId: unknown) {
  const { userId } = await requireUser();
  const id = z.string().cuid().safeParse(strategyId);
  if (!id.success) return { ok: false as const, message: "Invalid id." };
  const strategy = await ownedStrategy(userId, id.data);
  if (!strategy) return { ok: false as const, message: "Strategy not found (or not yours)." };
  await db.builderStrategyVersion.deleteMany({ where: { strategyId: strategy.id } });
  await db.builderStrategy.delete({ where: { id: strategy.id } });
  revalidatePath("/app/forex-strategies");
  return { ok: true as const, message: "Strategy and all versions deleted." };
}

export async function toggleFavoriteAction(strategyId: unknown) {
  const { userId } = await requireUser();
  const id = z.string().cuid().safeParse(strategyId);
  if (!id.success) return { ok: false as const, message: "Invalid id." };
  const strategy = await ownedStrategy(userId, id.data);
  if (!strategy) return { ok: false as const, message: "Strategy not found (or not yours)." };
  await db.builderStrategy.update({
    where: { id: strategy.id },
    data: { favorite: !strategy.favorite },
  });
  revalidatePath("/app/forex-strategies");
  return {
    ok: true as const,
    message: strategy.favorite ? "Removed from favorites." : "Added to favorites.",
  };
}

// ─── Export / import (§18) ───────────────────────────────────────────────────

export async function exportStrategyAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({ strategyId: z.string().cuid(), versionNumber: z.number().int().optional() })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const strategy = await ownedStrategy(userId, parsed.data.strategyId);
  if (!strategy) return { ok: false as const, message: "Strategy not found (or not yours)." };
  const vn = parsed.data.versionNumber ?? strategy.currentVersion;
  const definition = await versionDef(strategy.id, vn);
  if (!definition) return { ok: false as const, message: `Version ${vn} not found.` };
  return {
    ok: true as const,
    payload: JSON.stringify(
      {
        riskguardStrategyExport: true,
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        source: { name: strategy.name, category: strategy.category, version: vn },
        definition,
      },
      null,
      2,
    ),
  };
}

export async function importStrategyAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      payload: z.string().min(10).max(1_000_000),
      confirmName: z.string().max(80).optional(),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const limit = await rateLimit(`sb-import:${userId}`, 10, 600);
  if (!limit.success) return { ok: false as const, message: "Import rate limit reached." };
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(parsed.data.payload) as Record<string, unknown>;
  } catch {
    return { ok: false as const, message: "Payload is not valid JSON." };
  }
  if (payload.riskguardStrategyExport !== true)
    return { ok: false as const, message: "Not a RiskGuard strategy export (missing marker)." };
  if (payload.schemaVersion !== 1)
    return {
      ok: false as const,
      message: `Unsupported schemaVersion ${String(payload.schemaVersion)} — export from a compatible version.`,
    };
  const def = payload.definition;
  const integrity = deepIntegrityCheck(def);
  if (integrity.length > 0)
    return { ok: false as const, message: `Import rejected: ${integrity[0]}`, issues: integrity };
  const doc = def as StrategyDefinitionDoc;
  const validation = validateDefinition(doc);
  if (validation.status === "INVALID")
    return { ok: false as const, message: "Imported definition is invalid.", validation };
  // Never silently overwrite (§18): a name clash creates a distinct copy.
  const clash = await db.builderStrategy.findFirst({
    where: { userId, name: doc.meta.name, status: "ACTIVE" },
  });
  if (clash && !parsed.data.confirmName) {
    return {
      ok: false as const,
      message: `A strategy named "${doc.meta.name}" already exists — confirm to import under a new name.`,
      nameConflict: true,
    };
  }
  const finalName = clash
    ? `${doc.meta.name} (imported ${new Date().toISOString().slice(0, 10)})`
    : doc.meta.name;
  const created = await db.builderStrategy.create({
    data: {
      userId,
      ...metaFromDef({ ...doc, meta: { ...doc.meta, name: finalName } }),
      currentVersion: 1,
      source: "IMPORTED",
      versions: {
        create: {
          versionNumber: 1,
          definition: JSON.parse(
            JSON.stringify({ ...doc, meta: { ...doc.meta, name: finalName } }),
          ) as never,
          validationStatus: validation.status,
          changeSummary: "Imported from JSON export",
        },
      },
    },
  });
  revalidatePath("/app/forex-strategies");
  return {
    ok: true as const,
    message: `Imported as "${finalName}".`,
    strategyId: created.id,
    validation,
  };
}

// ─── Validation / explanation / preview (§10/§9/§14) ─────────────────────────

export async function validateStrategyAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({ definition: z.unknown(), datasetId: z.string().cuid().optional() })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const integrity = deepIntegrityCheck(parsed.data.definition);
  if (integrity.length > 0) {
    return {
      ok: true as const,
      validation: {
        status: "INVALID" as const,
        issues: integrity.map((m) => ({
          code: "INTEGRITY",
          severity: "ERROR" as const,
          rulePath: "(root)",
          message: m,
          suggestion: undefined as string | undefined,
        })),
        stats: {
          conditionCount: 0,
          maxDepth: 0,
          longConditions: 0,
          shortConditions: 0,
          indicatorWarmupBars: 0,
        },
      },
    };
  }
  const def = parsed.data.definition as StrategyDefinitionDoc;
  const validation = validateDefinition(def);
  // Dataset-level checks (§10 INSUFFICIENT_DATA).
  if (parsed.data.datasetId && validation.status !== "INVALID") {
    const loaded = await loadDatasetCandles(userId, parsed.data.datasetId, 60_000);
    if (!loaded.ok) {
      validation.issues.push({
        code: "DATASET_UNAVAILABLE",
        severity: "ERROR",
        rulePath: "(dataset)",
        message: loaded.message ?? "Dataset unavailable.",
        suggestion: "Pick another dataset.",
      });
      validation.status = "INVALID";
    } else {
      const warmup = Math.max(validation.stats.indicatorWarmupBars, 60);
      if (loaded.candles.length < warmup + 20) {
        validation.issues.push({
          code: "INSUFFICIENT_WARMUP",
          severity: "ERROR",
          rulePath: "(dataset)",
          message: `Dataset has ${loaded.candles.length} candles; indicators need ~${warmup} warm-up bars plus evaluation room.`,
          suggestion: "Use a longer dataset or drop indicator conditions.",
        });
        validation.status = "INSUFFICIENT_DATA";
      }
      if (def.meta.htfTimeframe) {
        const source = loaded.timeframe as Timeframe;
        const agg = (() => {
          try {
            return aggregateCandles(loaded.candles, source, def.meta.htfTimeframe as Timeframe);
          } catch {
            return null;
          }
        })();
        if (!agg || agg.candles.length < 60) {
          validation.issues.push({
            code: "MISSING_HTF_DATA",
            severity: "WARNING",
            rulePath: "meta.htfTimeframe",
            message: `HTF ${def.meta.htfTimeframe} yields ${agg?.candles.length ?? 0} aggregated candles — HTF conditions will mostly return NO_DATA.`,
            suggestion: "Choose a nearer HTF or import an HTF dataset.",
          });
          if (validation.status === "VALID") validation.status = "VALID_WITH_WARNINGS";
        }
      }
    }
  }
  return { ok: true as const, validation };
}

export async function explainStrategyAction(raw: unknown) {
  await requireUser();
  const parsed = z.object({ definition: z.unknown() }).safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const integrity = deepIntegrityCheck(parsed.data.definition);
  if (integrity.length > 0)
    return { ok: false as const, message: `Definition rejected: ${integrity[0]}` };
  return {
    ok: true as const,
    explanation: generateExplanation(parsed.data.definition as StrategyDefinitionDoc),
  };
}

/** Sandbox preview (§14): evaluate the last `bars` candles, list sample signals. */
export async function previewStrategyAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      definition: z.unknown(),
      datasetId: z.string().cuid(),
      bars: z.number().int().min(50).max(1000).default(300),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const limit = await rateLimit(`sb-preview:${userId}`, 30, 600);
  if (!limit.success) return { ok: false as const, message: "Preview rate limit reached." };
  const integrity = deepIntegrityCheck(parsed.data.definition);
  if (integrity.length > 0)
    return { ok: false as const, message: `Definition rejected: ${integrity[0]}` };
  const def = parsed.data.definition as StrategyDefinitionDoc;
  const validation = validateDefinition(def);
  if (validation.status === "INVALID")
    return { ok: false as const, message: "Fix validation errors before previewing.", validation };
  const loaded = await loadDatasetCandles(userId, parsed.data.datasetId, 60_000);
  if (!loaded.ok) return { ok: false as const, message: loaded.message ?? "Dataset unavailable." };
  const candles = loaded.candles;
  const specPip = candles.length > 0 && candles[candles.length - 1].close > 20 ? 0.01 : 0.0001;
  const dir = def.entryAction.direction;
  const entryRoot = dir === "LONG" ? def.longEntry : def.shortEntry;
  const from = Math.max(60, candles.length - parsed.data.bars);
  const signals: { time: number; index: number; evaluation: ReturnType<typeof evaluateGroup> }[] =
    [];
  let passBars = 0;
  let noDataBars = 0;
  const news = await newsInfoFor(
    loaded.symbol ?? "",
    candles[from]?.time ?? 0,
    candles[candles.length - 1]?.time ?? 0,
  );
  for (let i = from; i < candles.length; i++) {
    const res = evaluateGroup(entryRoot, {
      candles,
      index: i,
      indicators: {},
      pipSize: specPip,
      news,
    });
    if (res.hasNoData) noDataBars++;
    if (res.satisfied) {
      passBars++;
      if (signals.length < 5) signals.push({ time: candles[i].time, index: i, evaluation: res });
    }
  }
  return {
    ok: true as const,
    validation,
    dataInfo: {
      symbol: loaded.symbol,
      timeframe: loaded.timeframe,
      candles: candles.length,
      from: candles[from]?.time ?? null,
      to: candles[candles.length - 1]?.time ?? null,
    },
    summary: {
      barsEvaluated: candles.length - from,
      passBars,
      noDataBars,
      sampleSignals: signals.length,
    },
    signals: signals.map((s) => ({
      time: s.time,
      conditions: s.evaluation.conditions.map((c) => ({
        label: c.label,
        status: c.status,
        detail: c.detail,
      })),
    })),
  };
}

// ─── Backtest integration (§14 — reuses the Phase 11 engine) ─────────────────

export async function runStrategyBacktestAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      strategyId: z.string().cuid(),
      versionNumber: z.number().int().min(1).optional(),
      datasetId: z.string().cuid(),
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      riskPercentPerTrade: z.number().min(0.01).max(20).optional(),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const limit = await rateLimit(`sb-backtest:${userId}`, 12, 600);
  if (!limit.success)
    return { ok: false as const, message: "Backtest rate limit reached — try again shortly." };
  const strategy = await ownedStrategy(userId, parsed.data.strategyId);
  if (!strategy) return { ok: false as const, message: "Strategy not found (or not yours)." };
  const vn = parsed.data.versionNumber ?? strategy.currentVersion;
  const def = await versionDef(strategy.id, vn);
  if (!def) return { ok: false as const, message: `Version ${vn} not found.` };
  const validation = validateDefinition(def);
  if (validation.status === "INVALID")
    return {
      ok: false as const,
      message: "Strategy is invalid — fix validation errors first.",
      validation,
    };
  const key = `custom:${strategy.id}:v${vn}`;
  // HTF candles for HTF-scope conditions (aggregated from the SAME dataset —
  // derived data, bounded, never future-leaking: decide() clips by time).
  let htfCandles: Candle[] | undefined;
  const loaded = await loadDatasetCandles(userId, parsed.data.datasetId, 60_000);
  if (!loaded.ok) return { ok: false as const, message: loaded.message ?? "Dataset unavailable." };
  if (def.meta.htfTimeframe) {
    try {
      const agg = aggregateCandles(
        loaded.candles,
        loaded.timeframe as Timeframe,
        def.meta.htfTimeframe as Timeframe,
      );
      htfCandles = agg.candles;
      if (agg.candles.length < 60) {
        return {
          ok: false as const,
          message: `HTF ${def.meta.htfTimeframe} yields only ${agg.candles.length} candles — insufficient for higher-timeframe conditions.`,
        };
      }
    } catch (err) {
      return {
        ok: false as const,
        message: `HTF aggregation failed: ${err instanceof Error ? err.message : "unknown"}`,
      };
    }
  }
  const compiled = compileStrategy(def, key, { htfCandles });
  registerCompiledStrategy(key, compiled);
  try {
    const result = await executeBacktest({
      userId,
      name: `${strategy.name} v${vn}`,
      config: {
        market: {
          symbol: loaded.symbol ?? strategy.supportedInstruments[0] ?? "EURUSD",
          timeframe: loaded.timeframe ?? "M15",
          datasetId: parsed.data.datasetId,
          startDate: parsed.data.startDate,
          endDate: parsed.data.endDate,
        },
        account: {
          startingBalance: 10000,
          currency: "USD",
          leverage: 100,
          riskPercentPerTrade: parsed.data.riskPercentPerTrade ?? def.risk.riskPercentPerTrade,
        },
        strategy: { key, version: `v${vn}`, params: {}, direction: def.entryAction.direction },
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
          sizingValue: (parsed.data.riskPercentPerTrade ?? def.risk.riskPercentPerTrade) / 100,
          maxOpenRiskPercent: 6,
          maxDailyLossPercent: 5,
          maxDrawdownPercent: 25,
          maxConcurrentPositions: 1,
          maxTradesPerDay: 50,
          maxConsecutiveLosses: 0,
          maxMarginUtilizationPercent: 80,
          maxExposurePercent: 0,
        },
        filters: {
          sessionStartUtc: "",
          sessionEndUtc: "",
          weekdays: [],
          newsBlackoutMinutes: def.filters.newsBlackoutMinutes,
          minAtrPercent: null,
          maxAtrPercent: null,
        },
      },
    });
    return result;
  } finally {
    unregisterCompiledStrategy(key); // registry hygiene — never leak compiled defs
  }
}

// ─── Replay integration (§15 — blind-safe evaluation at the replay cursor) ───

export async function evaluateAtReplayCursorAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      sessionId: z.string().cuid(),
      strategyId: z.string().cuid(),
      versionNumber: z.number().int().min(1).optional(),
    })
    .safeParse(raw);
  if (!parsed.success) return { ok: false as const, message: "Invalid request." };
  const session = await db.researchSession.findFirst({
    where: { id: parsed.data.sessionId, userId },
  });
  if (!session) return { ok: false as const, message: "Replay session not found (or not yours)." };
  const strategy = await ownedStrategy(userId, parsed.data.strategyId);
  if (!strategy) return { ok: false as const, message: "Strategy not found (or not yours)." };
  const vn = parsed.data.versionNumber ?? strategy.currentVersion;
  const def = await versionDef(strategy.id, vn);
  if (!def) return { ok: false as const, message: `Version ${vn} not found.` };
  const loaded = await loadDatasetCandles(userId, session.datasetId, 60_000);
  if (!loaded.ok) return { ok: false as const, message: loaded.message ?? "Dataset unavailable." };
  // BLIND RULE: candles strictly ≤ the session cursor (server-enforced, §15).
  const cursor =
    session.mode === "BLIND"
      ? session.currentIndex
      : Math.min(session.currentIndex, loaded.candles.length - 1);
  const candles = loaded.candles.slice(0, cursor + 1);
  if (candles.length < 2)
    return { ok: false as const, message: "Not enough revealed candles to evaluate." };
  // HTF aggregated up to the cursor time ONLY (no future leak, §15).
  let htf: { candles: Candle[]; indicators: Record<string, (number | null)[]> } | null = null;
  if (def.meta.htfTimeframe) {
    try {
      const agg = aggregateCandles(
        loaded.candles,
        loaded.timeframe as Timeframe,
        def.meta.htfTimeframe as Timeframe,
      );
      const nowMs = candles[candles.length - 1].time;
      htf = { candles: agg.candles.filter((c) => c.time <= nowMs), indicators: {} };
    } catch {
      htf = null;
    }
  }
  const specPip = candles[candles.length - 1].close > 20 ? 0.01 : 0.0001;
  const dir = def.entryAction.direction;
  const entryRoot = dir === "LONG" ? def.longEntry : def.shortEntry;
  const oppositeRoot = dir === "LONG" ? def.shortEntry : def.longEntry;
  const news = await newsInfoFor(
    session.datasetSymbol,
    candles[0]?.time ?? 0,
    candles[candles.length - 1]?.time ?? 0,
  );
  const input = {
    candles,
    index: candles.length - 1,
    indicators: {},
    pipSize: specPip,
    htf,
    news,
    risk: {
      allowed: true,
      reason: "hard risk limits enforced by the backtest/replay engines (§21)",
    },
  };
  const entryEval = evaluateGroup(entryRoot, input);
  const oppEval = evaluateGroup(oppositeRoot, input);
  const lastClose = candles[candles.length - 1].close;
  return {
    ok: true as const,
    cursor,
    cursorTime: candles[candles.length - 1].time,
    strategy: { id: strategy.id, name: strategy.name, version: vn },
    entry: {
      direction: dir,
      satisfied: entryEval.satisfied,
      waiting: entryEval.waiting,
      hasNoData: entryEval.hasNoData,
      conditions: entryEval.conditions.map((c) => ({
        label: c.label,
        timeframe: c.timeframe,
        status: c.status,
        detail: c.detail,
      })),
      groups: entryEval.group,
    },
    oppositeSignal: {
      satisfied: oppEval.satisfied,
      conditions: oppEval.conditions.map((c) => ({
        label: c.label,
        status: c.status,
        detail: c.detail,
      })),
    },
    lastClose,
  };
}
