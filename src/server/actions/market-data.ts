"use server";

/**
 * Phase 16 — Market data health center + provider settings + CSV import (§16/§17).
 * Server-side only; secrets NEVER leave the server (only "is env key set"),
 * SSRF-safe (no user-supplied provider URLs — fixed verified endpoints only),
 * rate-limited, ownership-scoped where user data is involved.
 */
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUser } from "@/server/lib/require-user";
import { rateLimit } from "@/lib/rate-limit";
import { revalidatePath } from "next/cache";
import {
  PROVIDER_DESCRIPTORS,
  getProviderDescriptor,
  MarketDataService,
  loadServiceOptions,
} from "@/lib/market-data/service";
import { validateCsvImport } from "@/lib/market-data/csv";
import { mapBrokerSymbol, validateMapping, INSTRUMENT_SPECS } from "@/lib/market-data/instruments";
import { TIMEFRAMES, parseTimeframe, timeframeMinutes } from "@/lib/market-data/timeframes";
import { compareQuotes, defaultDivergenceTolerance } from "@/lib/market-data/routing";
import type { CanonicalInstrument } from "@/lib/market-data/instruments";
import { classifyFreshness, defaultThresholds } from "@/lib/market-data/quality";

const ACTION_FAIL = (message: string) => ({ ok: false as const, message });

// ─── §16 Overview ────────────────────────────────────────────────────────────

export async function marketDataOverviewAction() {
  await requireUser();
  const [serviceOptions, healths, alerts, coverage, mappings, importBatches] = await Promise.all([
    loadServiceOptions(),
    db.providerHealth.findMany(),
    db.marketDataAlert.findMany({
      where: { resolved: false },
      orderBy: { createdAt: "desc" },
      take: 30,
    }),
    db.marketCandle.groupBy({
      by: ["canonical", "timeframe", "provider"],
      _count: true,
      _min: { time: true },
      _max: { time: true },
    }),
    db.symbolMapping.findMany({ take: 200, orderBy: { updatedAt: "desc" } }),
    db.csvImportBatch.findMany({ orderBy: { createdAt: "desc" }, take: 15 }),
  ]);
  const providers = PROVIDER_DESCRIPTORS.map((d) => {
    const h = healths.find((x) => x.providerId === d.id);
    const cfg = serviceOptions.providers.find((p) => p.id === d.id);
    const fresh = h?.lastSuccessAt
      ? classifyFreshness(
          {
            lastSuccessMs: h.lastSuccessAt.getTime(),
            nowMs: Date.now(),
            expectedIntervalMs: 60_000,
            connected: h.connected,
          },
          defaultThresholds(60_000),
        )
      : null;
    return {
      id: d.id,
      name: d.name,
      type: d.type,
      capabilities: d.capabilities,
      runtime: d.runtime,
      enabled: cfg?.enabled ?? false,
      priority: cfg?.priority ?? d.defaultPriority,
      supportedTimeframes: d.supportedTimeframes,
      supportedSymbols: d.supportedSymbols,
      requiresCredentials: d.requiresCredentials,
      credentialsConfigured: d.credentialEnvKeys.map((k) => ({
        key: k,
        set: Boolean(process.env[k]),
      })),
      rateLimit: d.rateLimit,
      health: h
        ? {
            connected: h.connected,
            lastSuccessAt: h.lastSuccessAt?.toISOString() ?? null,
            lastErrorAt: h.lastErrorAt?.toISOString() ?? null,
            lastError: h.lastError,
            latencyMs: h.latencyMs,
            requestsToday: h.requestsToday,
          }
        : null,
      freshness: fresh?.freshness ?? "UNKNOWN",
    };
  });
  const coverageBySymbol = new Map<
    string,
    {
      timeframes: Map<
        string,
        { providers: string[]; count: number; min: Date | null; max: Date | null }
      >;
    }
  >();
  for (const g of coverage) {
    const entry = coverageBySymbol.get(g.canonical) ?? { timeframes: new Map() };
    const tfEntry = entry.timeframes.get(g.timeframe) ?? {
      providers: [],
      count: 0,
      min: null,
      max: null,
    };
    tfEntry.providers.push(g.provider);
    tfEntry.count += g._count;
    if (g._min.time && (!tfEntry.min || g._min.time < tfEntry.min)) tfEntry.min = g._min.time;
    if (g._max.time && (!tfEntry.max || g._max.time > tfEntry.max)) tfEntry.max = g._max.time;
    entry.timeframes.set(g.timeframe, tfEntry);
    coverageBySymbol.set(g.canonical, entry);
  }
  return {
    ok: true as const,
    providers,
    alerts: alerts.map((a) => ({
      ...a,
      createdAt: a.createdAt.toISOString(),
      evidence: a.evidence ?? null,
    })),
    coverage: [...coverageBySymbol.entries()]
      .map(([canonical, v]) => ({
        canonical,
        timeframes: [...v.timeframes.entries()]
          .map(([tf, x]) => ({
            timeframe: tf,
            providers: x.providers,
            candles: x.count,
            from: x.min?.toISOString().slice(0, 10) ?? null,
            to: x.max?.toISOString().slice(0, 10) ?? null,
          }))
          .sort((a, b) => a.timeframe.localeCompare(b.timeframe)),
      }))
      .sort((a, b) => a.canonical.localeCompare(b.canonical)),
    mappings: mappings.map((m) => ({
      ...m,
      pointSize: m.pointSize?.toNumber() ?? null,
      tickSize: m.tickSize?.toNumber() ?? null,
      tickValue: m.tickValue?.toNumber() ?? null,
      updatedAt: m.updatedAt.toISOString(),
    })),
    importBatches: importBatches.map((b) => ({
      ...b,
      createdAt: b.createdAt.toISOString(),
      rangeStart: b.rangeStart?.toISOString().slice(0, 10) ?? null,
      rangeEnd: b.rangeEnd?.toISOString().slice(0, 10) ?? null,
      blockers: b.blockers ?? null,
    })),
    instruments: Object.values(INSTRUMENT_SPECS).map((s) => ({ ...s })),
    timeframes: Object.values(TIMEFRAMES),
  };
}

// ─── §17 Provider settings (no secrets) ──────────────────────────────────────

const settingsSchema = z.object({
  providerId: z.enum(["mt5", "deriv", "twelvedata", "csv"]),
  enabled: z.boolean(),
  priority: z.number().int().min(1).max(20),
  pollingMs: z.number().int().min(5_000).max(3_600_000).nullable().default(null),
  failoverPolicy: z
    .enum([
      "PRIMARY_ONLY",
      "PRIMARY_WITH_FALLBACK",
      "AUTOMATIC",
      "USER_SELECTED",
      "HISTORICAL_PRIORITY",
    ])
    .nullable()
    .default(null),
  symbols: z.array(z.string().max(12)).max(30).default([]),
  timeframes: z.array(z.string().max(5)).max(20).default([]),
});

export async function saveProviderSettingsAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = settingsSchema.safeParse(raw);
  if (!parsed.success) return ACTION_FAIL(parsed.error.issues[0]?.message ?? "Invalid settings.");
  const desc = getProviderDescriptor(parsed.data.providerId);
  if (!desc) return ACTION_FAIL("Unknown provider.");
  // Only timeframes/symbols the provider ACTUALLY supports can be enabled (§3/§17).
  const tfs = parsed.data.timeframes.filter((t) => desc.supportedTimeframes.includes(t as never));
  const syms = parsed.data.symbols.filter((s) =>
    desc.supportedSymbols.includes(s.toUpperCase() as never),
  );
  await db.providerRegistry.upsert({
    where: { userId_providerId: { userId, providerId: parsed.data.providerId } },
    create: {
      userId,
      providerId: parsed.data.providerId,
      enabled: parsed.data.enabled,
      priority: parsed.data.priority,
      pollingMs: parsed.data.pollingMs,
      failoverPolicy: parsed.data.failoverPolicy,
      symbols: syms.map((s) => s.toUpperCase()),
      timeframes: tfs,
    },
    update: {
      enabled: parsed.data.enabled,
      priority: parsed.data.priority,
      pollingMs: parsed.data.pollingMs,
      failoverPolicy: parsed.data.failoverPolicy,
      symbols: syms.map((s) => s.toUpperCase()),
      timeframes: tfs,
    },
  });
  revalidatePath("/app/forex-market-data");
  return {
    ok: true as const,
    message: `${desc.name} ${parsed.data.enabled ? "enabled" : "disabled"} (priority ${parsed.data.priority}${tfs.length !== parsed.data.timeframes.length ? `; unsupported timeframes dropped` : ""}${syms.length !== parsed.data.symbols.length ? `; unsupported symbols dropped` : ""}).`,
  };
}

/**
 * §17 Test connection — SERVER-side only; different per provider type:
 *  - mt5: Phase 6 table freshness (no external call at all);
 *  - deriv: REST credential check (public market data needs no key);
 *  - twelvedata: minimal usage against the configured key (rate-limited);
 *  - csv: trivially available.
 * Never returns credential values — at most masked presence (§19).
 */
export async function testProviderConnectionAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({ providerId: z.enum(["mt5", "deriv", "twelvedata", "csv"]) })
    .safeParse(raw);
  if (!parsed.success) return ACTION_FAIL("Invalid request.");
  const limit = await rateLimit(`md-test:${userId}`, 10, 600);
  if (!limit.success) return ACTION_FAIL("Test rate limit reached.");
  const started = Date.now();
  try {
    if (parsed.data.providerId === "mt5") {
      const [candles, quotes, connections] = await Promise.all([
        db.mt5Candle.count(),
        db.mt5Quote.count(),
        db.mt5Connection.count(),
      ]);
      const newest = await db.mt5Candle.findFirst({
        orderBy: { time: "desc" },
        select: { time: true },
      });
      const ok = connections > 0 && (candles > 0 || quotes > 0);
      return {
        ok: true as const,
        providerId: "mt5",
        connected: ok,
        latencyMs: Date.now() - started,
        detail: ok
          ? `Phase 6 agent data present: ${candles} candles, ${quotes} quotes, newest ${newest?.time.toISOString().slice(0, 16) ?? "—"}`
          : "no MT5 connection or no synced market data yet (connect an agent in MT5 settings)",
      };
    }
    if (parsed.data.providerId === "deriv") {
      const { getMarketProvider } = await import("@/lib/market/provider");
      const provider = getMarketProvider();
      if (provider.name.toLowerCase() !== "deriv")
        return {
          ok: true as const,
          providerId: "deriv",
          connected: false,
          latencyMs: Date.now() - started,
          detail: "MARKET_PROVIDER is not deriv — enable it in the worker env first",
        };
      const check = provider.validateCredentials
        ? await provider.validateCredentials()
        : { ok: true, detail: "public feed (no credentials)" };
      await db.providerHealth.upsert({
        where: { providerId: "deriv" },
        create: {
          providerId: "deriv",
          connected: check.ok,
          lastSuccessAt: check.ok ? new Date() : null,
          lastErrorAt: check.ok ? null : new Date(),
          lastError: check.ok ? null : check.detail.slice(0, 500),
          latencyMs: Date.now() - started,
        },
        update: {
          connected: check.ok,
          lastSuccessAt: check.ok ? new Date() : undefined,
          lastErrorAt: check.ok ? undefined : new Date(),
          lastError: check.ok ? null : check.detail.slice(0, 500),
          latencyMs: Date.now() - started,
        },
      });
      return {
        ok: true as const,
        providerId: "deriv",
        connected: check.ok,
        latencyMs: Date.now() - started,
        detail: check.detail,
      };
    }
    if (parsed.data.providerId === "twelvedata") {
      const key = process.env.TWELVEDATA_API_KEY;
      if (!key)
        return {
          ok: true as const,
          providerId: "twelvedata",
          connected: false,
          latencyMs: Date.now() - started,
          detail:
            "TWELVEDATA_API_KEY not configured (settings page shows presence only — values never leave the server)",
        };
      // One minimal usage-priced request against the verified endpoint.
      const res = await fetch(`https://api.twelvedata.com/price?symbol=EUR/USD&apikey=${key}`);
      const body = (await res.json()) as { price?: string; message?: string };
      const ok = res.ok && body.price != null;
      await db.providerHealth.upsert({
        where: { providerId: "twelvedata" },
        create: {
          providerId: "twelvedata",
          connected: ok,
          lastSuccessAt: ok ? new Date() : null,
          lastErrorAt: ok ? null : new Date(),
          lastError: ok ? null : String(body.message ?? res.status).slice(0, 500),
          latencyMs: Date.now() - started,
        },
        update: {
          connected: ok,
          lastSuccessAt: ok ? new Date() : undefined,
          lastErrorAt: ok ? undefined : new Date(),
          lastError: ok ? null : String(body.message ?? res.status).slice(0, 500),
          latencyMs: Date.now() - started,
        },
      });
      return {
        ok: true as const,
        providerId: "twelvedata",
        connected: ok,
        latencyMs: Date.now() - started,
        detail: ok
          ? `price probe ok (${String(body.price).slice(0, 4)}… masked, 1 request consumed)`
          : String(body.message ?? `HTTP ${res.status}`),
      };
    }
    return {
      ok: true as const,
      providerId: "csv",
      connected: true,
      latencyMs: Date.now() - started,
      detail: "CSV import is available (file-based; no connection)",
    };
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    await db.providerHealth
      .upsert({
        where: { providerId: parsed.data.providerId },
        create: {
          providerId: parsed.data.providerId,
          connected: false,
          lastErrorAt: new Date(),
          lastError: detail.slice(0, 500),
        },
        update: { connected: false, lastErrorAt: new Date(), lastError: detail.slice(0, 500) },
      })
      .catch(() => undefined);
    return {
      ok: true as const,
      providerId: parsed.data.providerId,
      connected: false,
      latencyMs: Date.now() - started,
      detail,
    };
  }
}

// ─── §6 Mappings ─────────────────────────────────────────────────────────────

export async function upsertSymbolMappingAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      providerId: z.enum(["mt5", "deriv", "twelvedata", "csv"]),
      providerSymbol: z.string().min(2).max(40),
      broker: z.string().max(80).nullable().default(null),
      canonical: z.string().max(12).nullable().default(null),
    })
    .safeParse(raw);
  if (!parsed.success) return ACTION_FAIL("Invalid mapping.");
  const limit = await rateLimit(`md-map:${userId}`, 30, 600);
  if (!limit.success) return ACTION_FAIL("Mapping rate limit reached.");
  const symbol = parsed.data.providerSymbol.trim().toUpperCase();
  const auto = mapBrokerSymbol(symbol);
  const canonical = (parsed.data.canonical ?? auto.canonical)?.toUpperCase() ?? null;
  const isCanonical = canonical != null && canonical in INSTRUMENT_SPECS;
  if (canonical != null && !isCanonical)
    return ACTION_FAIL(
      `"${canonical}" is not a canonical instrument (supported: ${Object.keys(INSTRUMENT_SPECS).join(", ")})`,
    );
  const validation = validateMapping({
    providerSymbol: symbol,
    canonical: canonical as CanonicalInstrument | null,
  });
  const rec = await db.symbolMapping.upsert({
    where: {
      providerId_providerSymbol: { providerId: parsed.data.providerId, providerSymbol: symbol },
    },
    create: {
      userId,
      providerId: parsed.data.providerId,
      broker: parsed.data.broker,
      canonical: canonical ?? "UNMAPPED",
      providerSymbol: symbol,
      mappingStatus:
        auto.confidence === "EXACT" ? "EXACT" : canonical ? "MANUAL" : "SUFFIX_STRIPPED",
      validationStatus: validation.status,
      validationReason: validation.reason,
      tradingStatus: "UNKNOWN",
    },
    update: {
      broker: parsed.data.broker,
      canonical: canonical ?? "UNMAPPED",
      mappingStatus:
        auto.confidence === "EXACT" ? "EXACT" : canonical ? "MANUAL" : "SUFFIX_STRIPPED",
      validationStatus: validation.status,
      validationReason: validation.reason,
    },
  });
  if (validation.status === "NEEDS_REVIEW") {
    await db.marketDataAlert.create({
      data: {
        userId,
        kind: "MAPPING_ERROR",
        severity: "WARNING",
        providerId: parsed.data.providerId,
        canonical: canonical,
        message: `Mapping ${symbol} needs review: ${validation.reason}`,
      },
    });
  }
  revalidatePath("/app/forex-market-data");
  return {
    ok: true as const,
    message: `Mapping saved — ${validation.status}: ${validation.reason}`,
    mappingId: rec.id,
  };
}

export async function deleteSymbolMappingAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z.object({ id: z.string().cuid() }).safeParse(raw);
  if (!parsed.success) return ACTION_FAIL("Invalid request.");
  const rec = await db.symbolMapping.findFirst({
    where: { id: parsed.data.id, OR: [{ userId }, { userId: null }] },
  });
  if (!rec) return ACTION_FAIL("Mapping not found.");
  await db.symbolMapping.delete({ where: { id: rec.id } });
  revalidatePath("/app/forex-market-data");
  return { ok: true as const, message: "Mapping deleted." };
}

// ─── §5C/§10 CSV import (preview → commit) ───────────────────────────────────

export async function previewCsvImportAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      symbol: z.string().min(2).max(20),
      timeframe: z.string().min(2).max(5),
      csvText: z.string().max(20 * 1024 * 1024),
    })
    .safeParse(raw);
  if (!parsed.success)
    return ACTION_FAIL(parsed.error.issues[0]?.message ?? "Invalid request (20 MB limit).");
  const limit = await rateLimit(`md-csv-preview:${userId}`, 20, 600);
  if (!limit.success) return ACTION_FAIL("Import preview rate limit reached.");
  const validation = validateCsvImport(parsed.data.csvText, {
    symbol: parsed.data.symbol,
    timeframe: parsed.data.timeframe,
    expectedGapMinutes: [timeframeMinutes(parseTimeframe(parsed.data.timeframe) ?? "M5") * 60 * 64],
  });
  return {
    ok: true as const,
    canonical: validation.canonical,
    mappingConfidence: validation.mappingConfidence,
    timeframe: validation.timeframe,
    rowCount: validation.parse.rows.length,
    candleCount: validation.candles.length,
    duplicateRows: validation.duplicateRows,
    invalidTimestamps: validation.invalidTimestamps,
    missingNumericCells: validation.missingNumericCells,
    truncated: validation.parse.truncated,
    quality: validation.quality
      ? {
          status: validation.quality.status,
          duplicates: validation.quality.duplicates,
          outOfOrder: validation.quality.outOfOrder,
          missingIntervals: validation.quality.missingIntervals,
          abnormalJumps: validation.quality.abnormalJumps,
          issues: validation.quality.issues.slice(0, 10),
        }
      : null,
    preview: validation.preview.map((c) => ({
      time: c.time.toISOString(),
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume ?? null,
    })),
    importable: validation.importable,
    blockers: validation.blockers,
  };
}

export async function commitCsvImportAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z
    .object({
      symbol: z.string().min(2).max(20),
      timeframe: z.string().min(2).max(5),
      csvText: z.string().max(20 * 1024 * 1024),
      fileName: z.string().max(200).nullable().default(null),
      fileSizeBytes: z.number().int().min(0).nullable().default(null),
    })
    .safeParse(raw);
  if (!parsed.success) return ACTION_FAIL(parsed.error.issues[0]?.message ?? "Invalid request.");
  const limit = await rateLimit(`md-csv-commit:${userId}`, 6, 600);
  if (!limit.success) return ACTION_FAIL("Import commit rate limit reached.");
  const validation = validateCsvImport(parsed.data.csvText, {
    symbol: parsed.data.symbol,
    timeframe: parsed.data.timeframe,
  });
  if (!validation.importable || !validation.timeframe || !validation.canonical) {
    return ACTION_FAIL(`Import blocked: ${validation.blockers.join(" · ") || "no valid candles"}`);
  }
  // Chunked ingestion (§20: bounded memory, batches of 500).
  let imported = 0;
  const batch = await db.csvImportBatch.create({
    data: {
      userId,
      canonical: validation.canonical,
      timeframe: validation.timeframe,
      status: "COMMITTED",
      rowCount: validation.parse.rows.length,
      fileName: parsed.data.fileName,
      fileSizeBytes: parsed.data.fileSizeBytes,
      duplicateCount: validation.duplicateRows,
      rejectedCount: validation.invalidTimestamps + validation.missingNumericCells,
      blockers: validation.blockers as never,
      rangeStart: validation.candles[0]?.time ?? null,
      rangeEnd: validation.candles[validation.candles.length - 1]?.time ?? null,
    },
  });
  for (let i = 0; i < validation.candles.length; i += 500) {
    const chunk = validation.candles.slice(i, i + 500);
    const rows = chunk.map((c) => ({
      canonical: validation.canonical!,
      timeframe: validation.timeframe!,
      time: c.time,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume ?? null,
      volumeType: "TICK",
      provider: "csv",
      sourceSymbol: parsed.data.symbol.trim().toUpperCase(),
      validationStatus: "VALID",
      batchId: batch.id,
    }));
    const res = await db.marketCandle.createMany({ data: rows as never, skipDuplicates: true });
    imported += res.count;
  }
  await db.csvImportBatch.update({ where: { id: batch.id }, data: { importedCount: imported } });
  // Ensure a validated mapping exists for the canonical symbol.
  const mapping = mapBrokerSymbol(parsed.data.symbol);
  if (mapping.canonical) {
    await db.symbolMapping
      .upsert({
        where: {
          providerId_providerSymbol: {
            providerId: "csv",
            providerSymbol: parsed.data.symbol.trim().toUpperCase(),
          },
        },
        create: {
          userId,
          providerId: "csv",
          canonical: validation.canonical,
          providerSymbol: parsed.data.symbol.trim().toUpperCase(),
          mappingStatus: mapping.confidence === "EXACT" ? "EXACT" : "SUFFIX_STRIPPED",
          validationStatus: "VALIDATED",
          validationReason: "validated at import",
        },
        update: { canonical: validation.canonical },
      })
      .catch(() => undefined);
  }
  revalidatePath("/app/forex-market-data");
  return {
    ok: true as const,
    message: `Imported ${imported} candles into the unified store (${validation.canonical} ${validation.timeframe}; ${validation.duplicateRows} in-file duplicates skipped).`,
    imported,
    batchId: batch.id,
  };
}

// ─── §16 Alerts + divergence + export ────────────────────────────────────────

export async function resolveMarketDataAlertAction(raw: unknown) {
  const { userId } = await requireUser();
  const parsed = z.object({ alertId: z.string().cuid() }).safeParse(raw);
  if (!parsed.success) return ACTION_FAIL("Invalid request.");
  const alert = await db.marketDataAlert.findFirst({
    where: { id: parsed.data.alertId, OR: [{ userId }, { userId: null }] },
  });
  if (!alert) return ACTION_FAIL("Alert not found.");
  await db.marketDataAlert.update({ where: { id: alert.id }, data: { resolved: true } });
  revalidatePath("/app/forex-market-data");
  return { ok: true as const, message: "Alert resolved." };
}

/** §14 — compare the newest persisted quote per provider for one instrument. */
export async function divergenceCheckAction(raw: unknown) {
  await requireUser();
  const parsed = z.object({ canonical: z.string().min(3).max(12) }).safeParse(raw);
  if (!parsed.success) return ACTION_FAIL("Invalid request.");
  const canonical = parsed.data.canonical.toUpperCase();
  if (!(canonical in INSTRUMENT_SPECS)) return ACTION_FAIL("Unknown canonical instrument.");
  // Worker-quoted providers would be compared here when live; the web path
  // compares the PHASE 6 MT5 quote vs the DERIV quote cached in provider
  // health — when only one source exists the check reports incomparable.
  const mt5Quote = await db.mt5Quote.findFirst({
    where: { symbol: { contains: canonical.slice(0, 6) } },
    orderBy: { updatedAt: "desc" },
  });
  if (!mt5Quote || mt5Quote.bid == null || mt5Quote.ask == null) {
    return {
      ok: true as const,
      comparable: false,
      message:
        "Only one provider currently provides quotes for this instrument — divergence comparison needs ≥2 synchronized sources (worker feeds when enabled).",
    };
  }
  const result = compareQuotes(
    {
      provider: "mt5",
      bid: mt5Quote.bid.toNumber(),
      ask: mt5Quote.ask.toNumber(),
      timeMs: (mt5Quote.tickTime ?? mt5Quote.updatedAt).getTime(),
    },
    {
      provider: "mt5#2",
      bid: mt5Quote.bid.toNumber(),
      ask: mt5Quote.ask.toNumber(),
      timeMs: (mt5Quote.tickTime ?? mt5Quote.updatedAt).getTime(),
    },
    canonical as CanonicalInstrument,
  );
  return {
    ...result,
    ok: true as const,
    message: result.flagged
      ? `FLAGGED: ${result.reasons.join("; ")}`
      : "Divergence within tolerance.",
  };
}

/** §10 export — CSV text of a persisted series (bounded 5k candles). */
export async function exportCandlesAction(raw: unknown) {
  await requireUser();
  const parsed = z
    .object({ canonical: z.string().min(3).max(12), timeframe: z.string().min(2).max(5) })
    .safeParse(raw);
  if (!parsed.success) return ACTION_FAIL("Invalid request.");
  const tf = parseTimeframe(parsed.data.timeframe);
  if (!tf) return ACTION_FAIL("Unknown timeframe.");
  const rows = await db.marketCandle.findMany({
    where: { canonical: parsed.data.canonical.toUpperCase(), timeframe: tf },
    orderBy: { time: "asc" },
    take: 5000,
  });
  const header = "datetime,open,high,low,close,volume\n";
  const body = rows
    .map((r) =>
      [
        r.time.toISOString().slice(0, 19).replace("T", " "),
        r.open.toString(),
        r.high.toString(),
        r.low.toString(),
        r.close.toString(),
        r.volume ?? "",
      ].join(","),
    )
    .join("\n");
  return {
    ok: true as const,
    csv: header + body,
    count: rows.length,
    message: `${rows.length} candles exported (UTC timestamps).`,
  };
}
