"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";
import { requireUser } from "@/server/lib/require-user";
import { SCANNER_CONFIG_LIMITS } from "@/lib/scanner/defaults";
import { normalizeSymbol } from "@/lib/scanner/filters";
import type { ScannerStatus } from "@/lib/scanner/types";
import {
  getOrCreateScannerConfig,
  saveScannerConfig,
  normalizeScanRequest,
  enqueueScanJob,
  runScannerEvaluation,
  serializeWatchlist,
} from "@/server/lib/scanner";
import { createNotificationIfAllowed } from "@/server/actions/notifications";

type ActionOk<T extends Record<string, unknown> = Record<string, unknown>> = {
  ok: true;
  message: string;
} & T;
type ActionFail = { ok: false; message: string; fieldErrors?: Record<string, string> };

function zodFail(e: z.ZodError): ActionFail {
  const fieldErrors: Record<string, string> = {};
  for (const issue of e.issues) {
    const key = issue.path.join(".") || "form";
    if (!fieldErrors[key]) fieldErrors[key] = issue.message;
  }
  return { ok: false, message: "Validation failed.", fieldErrors };
}

async function limit(
  userId: string,
  key: string,
  limitN: number,
  windowSec: number,
): Promise<ActionFail | null> {
  const r = await rateLimit(`scanner:${key}:${userId}`, limitN, windowSec);
  if (!r.success)
    return { ok: false, message: "Too many requests. Please wait before trying again." };
  return null;
}

function revalidateScannerPaths() {
  revalidatePath("/app/forex/scanner");
  revalidatePath("/app/forex/scanner/watchlists");
  revalidatePath("/app/forex/scanner/settings");
  revalidatePath("/app/forex/scanner/history");
  revalidatePath("/app/forex/scanner/analytics");
}

const watchlistCreateSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).optional().nullable(),
  enabled: z.boolean().optional().default(true),
  settings: z.record(z.string(), z.unknown()).optional().default({}),
  instruments: z
    .array(z.string())
    .max(SCANNER_CONFIG_LIMITS.maxInstrumentsPerWatchlist)
    .optional()
    .default([]),
});

export async function createScannerWatchlistAction(
  input: unknown,
): Promise<ActionOk<{ id: string }> | ActionFail> {
  const { userId } = await requireUser();
  const rl = await limit(userId, "watchlist-create", 20, 600);
  if (rl) return rl;
  let parsed: z.infer<typeof watchlistCreateSchema>;
  try {
    parsed = watchlistCreateSchema.parse(input ?? {});
  } catch (e) {
    return e instanceof z.ZodError ? zodFail(e) : { ok: false, message: "Invalid input." };
  }

  const existingCount = await db.scannerWatchlist.count({ where: { userId } });
  if (existingCount >= SCANNER_CONFIG_LIMITS.maxWatchlistsPerUser) {
    return {
      ok: false,
      message: `Watchlist limit reached (${SCANNER_CONFIG_LIMITS.maxWatchlistsPerUser}).`,
    };
  }

  const instruments = Array.from(
    new Set(parsed.instruments.map((s) => normalizeSymbol(s)).filter(Boolean)),
  ).slice(0, SCANNER_CONFIG_LIMITS.maxInstrumentsPerWatchlist);

  const row = await db.scannerWatchlist.create({
    data: {
      userId,
      name: parsed.name,
      description: parsed.description ?? null,
      enabled: parsed.enabled ?? true,
      settings: (parsed.settings ?? {}) as any,
      instruments: {
        create: instruments.map((symbol, position) => ({ symbol, position })),
      },
    },
  });

  revalidateScannerPaths();
  revalidatePath(`/app/forex/scanner/watchlists/${row.id}`);
  return { ok: true, message: "Watchlist created.", id: row.id };
}

export async function updateScannerWatchlistAction(
  watchlistId: string,
  input: unknown,
): Promise<ActionOk | ActionFail> {
  const { userId } = await requireUser();
  const rl = await limit(userId, "watchlist-update", 60, 600);
  if (rl) return rl;
  const schema = z.object({
    name: z.string().trim().min(1).max(80).optional(),
    description: z.string().trim().max(500).optional().nullable(),
    enabled: z.boolean().optional(),
    settings: z.record(z.string(), z.unknown()).optional(),
  });
  let parsed: z.infer<typeof schema>;
  try {
    parsed = schema.parse(input ?? {});
  } catch (e) {
    return e instanceof z.ZodError ? zodFail(e) : { ok: false, message: "Invalid input." };
  }

  const owned = await db.scannerWatchlist.findFirst({
    where: { id: watchlistId, userId },
    select: { id: true },
  });
  if (!owned) return { ok: false, message: "Watchlist not found." };

  await db.scannerWatchlist.update({
    where: { id: owned.id },
    data: {
      ...(parsed.name !== undefined ? { name: parsed.name } : {}),
      ...(parsed.description !== undefined ? { description: parsed.description } : {}),
      ...(parsed.enabled !== undefined ? { enabled: parsed.enabled } : {}),
      ...(parsed.settings !== undefined ? { settings: parsed.settings as any } : {}),
    },
  });

  revalidateScannerPaths();
  revalidatePath(`/app/forex/scanner/watchlists/${owned.id}`);
  return { ok: true, message: "Watchlist updated." };
}

export async function deleteScannerWatchlistAction(
  watchlistId: string,
): Promise<ActionOk | ActionFail> {
  const { userId } = await requireUser();
  const rl = await limit(userId, "watchlist-delete", 30, 600);
  if (rl) return rl;
  const owned = await db.scannerWatchlist.findFirst({
    where: { id: watchlistId, userId },
    select: { id: true },
  });
  if (!owned) return { ok: false, message: "Watchlist not found." };
  await db.scannerWatchlist.delete({ where: { id: owned.id } });
  revalidateScannerPaths();
  return { ok: true, message: "Watchlist deleted." };
}

export async function addScannerWatchlistInstrumentAction(
  watchlistId: string,
  symbol: string,
): Promise<ActionOk<{ instrumentId: string }> | ActionFail> {
  const { userId } = await requireUser();
  const rl = await limit(userId, "instrument-add", 60, 600);
  if (rl) return rl;
  const owned = await db.scannerWatchlist.findFirst({
    where: { id: watchlistId, userId },
    include: { instruments: { select: { id: true, symbol: true, position: true } } },
  });
  if (!owned) return { ok: false, message: "Watchlist not found." };
  const normalized = normalizeSymbol(symbol);
  if (!normalized) return { ok: false, message: "Symbol is required." };
  if (owned.instruments.some((i) => i.symbol.toUpperCase() === normalized)) {
    return { ok: false, message: `${normalized} is already in this watchlist.` };
  }
  if (owned.instruments.length >= SCANNER_CONFIG_LIMITS.maxInstrumentsPerWatchlist) {
    return { ok: false, message: "Instrument limit reached for this watchlist." };
  }
  const position = owned.instruments.reduce((m, i) => Math.max(m, i.position), -1) + 1;
  const inst = await db.scannerWatchlistInstrument.create({
    data: { watchlistId: owned.id, symbol: normalized, position },
  });
  revalidateScannerPaths();
  revalidatePath(`/app/forex/scanner/watchlists/${owned.id}`);
  return { ok: true, message: `${normalized} added.`, instrumentId: inst.id };
}

export async function removeScannerWatchlistInstrumentAction(
  watchlistId: string,
  symbol: string,
): Promise<ActionOk | ActionFail> {
  const { userId } = await requireUser();
  const rl = await limit(userId, "instrument-remove", 60, 600);
  if (rl) return rl;
  const owned = await db.scannerWatchlist.findFirst({
    where: { id: watchlistId, userId },
    select: { id: true },
  });
  if (!owned) return { ok: false, message: "Watchlist not found." };
  const normalized = normalizeSymbol(symbol);
  await db.scannerWatchlistInstrument.deleteMany({
    where: { watchlistId: owned.id, symbol: normalized },
  });
  revalidateScannerPaths();
  revalidatePath(`/app/forex/scanner/watchlists/${owned.id}`);
  return { ok: true, message: `${normalized} removed.` };
}

export async function updateScannerWatchlistInstrumentAction(
  watchlistId: string,
  symbol: string,
  input: unknown,
): Promise<ActionOk | ActionFail> {
  const { userId } = await requireUser();
  const rl = await limit(userId, "instrument-update", 120, 600);
  if (rl) return rl;
  const schema = z.object({
    pinned: z.boolean().optional(),
    enabled: z.boolean().optional(),
    position: z.number().int().min(0).optional(),
    strategies: z
      .array(z.string())
      .max(SCANNER_CONFIG_LIMITS.maxStrategiesPerInstrument)
      .optional(),
    timeframes: z.array(z.string()).max(SCANNER_CONFIG_LIMITS.maxTimeframesPerScan).optional(),
  });
  let parsed: z.infer<typeof schema>;
  try {
    parsed = schema.parse(input ?? {});
  } catch (e) {
    return e instanceof z.ZodError ? zodFail(e) : { ok: false, message: "Invalid input." };
  }
  const owned = await db.scannerWatchlist.findFirst({
    where: { id: watchlistId, userId },
    select: { id: true },
  });
  if (!owned) return { ok: false, message: "Watchlist not found." };
  const normalized = normalizeSymbol(symbol);
  const inst = await db.scannerWatchlistInstrument.findFirst({
    where: { watchlistId: owned.id, symbol: normalized },
    select: { id: true },
  });
  if (!inst) return { ok: false, message: "Instrument not found." };

  await db.scannerWatchlistInstrument.update({
    where: { id: inst.id },
    data: {
      ...(parsed.pinned !== undefined ? { pinned: parsed.pinned } : {}),
      ...(parsed.enabled !== undefined ? { enabled: parsed.enabled } : {}),
      ...(parsed.position !== undefined ? { position: parsed.position } : {}),
      ...(parsed.strategies !== undefined ? { strategies: parsed.strategies as any } : {}),
      ...(parsed.timeframes !== undefined ? { timeframes: parsed.timeframes as any } : {}),
    },
  });
  revalidateScannerPaths();
  revalidatePath(`/app/forex/scanner/watchlists/${owned.id}`);
  return { ok: true, message: `${normalized} updated.` };
}

export async function saveScannerConfigurationAction(
  input: unknown,
): Promise<ActionOk | ActionFail> {
  const { userId } = await requireUser();
  const rl = await limit(userId, "config-save", 30, 600);
  if (rl) return rl;
  try {
    await saveScannerConfig(userId, input);
  } catch (e) {
    return e instanceof z.ZodError
      ? zodFail(e)
      : { ok: false, message: e instanceof Error ? e.message : "Unable to save configuration." };
  }
  revalidateScannerPaths();
  return { ok: true, message: "Scanner configuration saved." };
}

export async function requestScannerRunAction(
  input: unknown,
): Promise<ActionOk<{ jobId: string; deduped: boolean; processed?: number }> | ActionFail> {
  const { userId } = await requireUser();
  const rl = await limit(userId, "run", 30, 600);
  if (rl) return rl;
  let parsed: ReturnType<typeof normalizeScanRequest>;
  try {
    parsed = normalizeScanRequest(input);
  } catch (e) {
    return e instanceof z.ZodError ? zodFail(e) : { ok: false, message: "Invalid scan request." };
  }

  if (parsed.watchlistId) {
    const owned = await db.scannerWatchlist.findFirst({
      where: { id: parsed.watchlistId, userId },
      select: { id: true },
    });
    if (!owned) return { ok: false, message: "Watchlist not found." };
  }

  const config = await getOrCreateScannerConfig(userId);
  const job = await enqueueScanJob({
    userId,
    kind: parsed.symbol ? "INSTRUMENT" : parsed.watchlistId ? "WATCHLIST" : "MANUAL",
    watchlistId: parsed.watchlistId,
    symbol: parsed.symbol,
    profile: parsed.profile,
    payload: { ...parsed, requestedBy: "user" },
  });

  let processed = 0;
  if (config.enabled) {
    // Process a small bounded amount immediately so UI has feedback without cron.
    const res = await runScannerEvaluation({
      userId,
      watchlistId: parsed.watchlistId,
      symbol: parsed.symbol,
      profile: parsed.profile,
    });
    processed = res.evaluated;
    await db.scannerJob
      .update({
        where: { id: job.id },
        data: {
          status: res.ok ? "SUCCEEDED" : "FAILED",
          startedAt: new Date(),
          finishedAt: new Date(),
          lastError: res.errors.length > 0 ? res.errors.slice(0, 5).join("; ").slice(0, 500) : null,
          attempts: { increment: 1 },
        },
      })
      .catch(() => undefined);
  }

  revalidateScannerPaths();
  return {
    ok: true,
    message: config.enabled
      ? `Scan requested. ${processed} evaluation${processed === 1 ? "" : "s"} processed.`
      : "Scan queued. Enable the scanner in Settings to process queued jobs.",
    jobId: job.id,
    deduped: job.status === "QUEUED" || job.status === "RUNNING",
    processed,
  };
}

export async function runScannerNowAction(
  input: unknown,
): Promise<ActionOk<{ jobId: string; deduped: boolean; processed?: number }> | ActionFail> {
  return requestScannerRunAction(input);
}

export async function acknowledgeScannerAlertAction(
  alertId: string,
): Promise<ActionOk | ActionFail> {
  const { userId } = await requireUser();
  const rl = await limit(userId, "alert-ack", 120, 600);
  if (rl) return rl;
  const owned = await db.scannerAlert.findFirst({
    where: { id: alertId, userId },
    select: { id: true },
  });
  if (!owned) return { ok: false, message: "Alert not found." };
  await db.scannerAlert.update({
    where: { id: owned.id },
    data: { status: "ACKED" },
  });
  revalidateScannerPaths();
  return { ok: true, message: "Alert acknowledged." };
}

export async function updateScannerCandidateAction(
  candidateId: string,
  patch: unknown,
): Promise<ActionOk | ActionFail> {
  const { userId } = await requireUser();
  const rl = await limit(userId, "candidate-update", 120, 600);
  if (rl) return rl;
  const schema = z.object({
    status: z.string().optional(),
    pinned: z.boolean().optional(),
    dismissed: z.boolean().optional(),
  });
  let parsed: z.infer<typeof schema>;
  try {
    parsed = schema.parse(patch ?? {});
  } catch (e) {
    return e instanceof z.ZodError ? zodFail(e) : { ok: false, message: "Invalid input." };
  }

  const owned = await db.scannerCandidate.findFirst({
    where: { id: candidateId, userId },
    select: { id: true, status: true, pinned: true, dismissed: true, symbol: true },
  });
  if (!owned) return { ok: false, message: "Candidate not found." };

  const data: Record<string, unknown> = {};
  let nextStatus = owned.status;
  if (parsed.pinned !== undefined) data.pinned = parsed.pinned;
  if (parsed.dismissed !== undefined) {
    data.dismissed = parsed.dismissed;
    if (parsed.dismissed) {
      data.status = "DISMISSED";
      nextStatus = "DISMISSED";
    }
  }
  if (parsed.status !== undefined) {
    const status = parsed.status.toUpperCase() as ScannerStatus;
    // Block promoting blocked/insufficient candidates to READY.
    if (
      status === "READY" &&
      (owned.status === "BLOCKED" || owned.status === "INSUFFICIENT_DATA")
    ) {
      return {
        ok: false,
        message: "Blocked or insufficient-data candidates cannot be promoted to READY.",
      };
    }
    data.status = status;
    nextStatus = status;
  }

  await db.scannerCandidate.update({ where: { id: owned.id }, data: data as any });
  if (nextStatus !== owned.status) {
    await db.scannerCandidateLifecycleEvent
      .create({
        data: {
          candidateId: owned.id,
          fromStatus: owned.status,
          toStatus: nextStatus,
          reason: "Manual user update",
        },
      })
      .catch(() => undefined);
  }

  if (nextStatus === "READY") {
    await createNotificationIfAllowed(
      userId,
      "SCANNER_ALERT",
      `Scanner candidate ready: ${owned.symbol}`,
      `${owned.symbol} is marked READY. Review evidence and risk before acting.`,
    ).catch(() => undefined);
  }

  revalidateScannerPaths();
  revalidatePath(`/app/forex/scanner/candidate/${owned.id}`);
  return { ok: true, message: "Candidate updated." };
}
