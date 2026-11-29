import { db } from "@/lib/db";
import { stableHash } from "@/lib/scanner/identity";
import { runScannerEvaluation } from "./evaluate";

export type ScanJobKind = "WATCHLIST" | "INSTRUMENT" | "STRATEGY" | "MANUAL";

export function scanJobDedupeKey(args: {
  userId: string;
  watchlistId?: string | null;
  symbol?: string | null;
  profile?: string | null;
  kind: ScanJobKind;
}): string {
  return `scanner-job:${stableHash({
    userId: args.userId,
    watchlistId: args.watchlistId ?? null,
    symbol: args.symbol ? args.symbol.toUpperCase() : null,
    profile: args.profile ? args.profile.toUpperCase() : null,
    kind: args.kind,
  })}`;
}

export async function enqueueScanJob(args: {
  userId: string;
  kind: ScanJobKind;
  watchlistId?: string | null;
  symbol?: string | null;
  profile?: string | null;
  payload?: Record<string, unknown>;
}) {
  const dedupeKey = scanJobDedupeKey(args);
  const existing = await db.scannerJob.findUnique({ where: { dedupeKey } });
  if (existing && (existing.status === "QUEUED" || existing.status === "RUNNING")) {
    return existing;
  }
  if (existing) {
    return db.scannerJob.update({
      where: { id: existing.id },
      data: {
        status: "QUEUED",
        requestedAt: new Date(),
        startedAt: null,
        finishedAt: null,
        lastError: null,
        attempts: 0,
        payload: (args.payload ?? {}) as any,
        watchlistId: args.watchlistId ?? null,
      },
    });
  }
  return db.scannerJob.create({
    data: {
      userId: args.userId,
      kind: args.kind,
      status: "QUEUED",
      dedupeKey,
      watchlistId: args.watchlistId ?? null,
      payload: (args.payload ?? {
        watchlistId: args.watchlistId ?? null,
        symbol: args.symbol ?? null,
        profile: args.profile ?? null,
      }) as any,
    },
  });
}

export async function claimScannerJobs(limit: number, now = new Date()) {
  const staleBefore = new Date(now.getTime() - 10 * 60_000);
  await db.scannerJob.updateMany({
    where: { status: "RUNNING", startedAt: { lt: staleBefore } },
    data: { status: "QUEUED", lastError: "Recovered stale running job", startedAt: null },
  });
  const queued = await db.scannerJob.findMany({
    where: { status: "QUEUED" },
    orderBy: [{ requestedAt: "asc" }],
    take: Math.max(1, Math.min(limit, 20)),
  });
  const claimed: typeof queued = [];
  for (const job of queued) {
    const res = await db.scannerJob.updateMany({
      where: { id: job.id, status: "QUEUED" },
      data: { status: "RUNNING", startedAt: now, attempts: { increment: 1 } },
    });
    if (res.count === 1)
      claimed.push({ ...job, status: "RUNNING", startedAt: now, attempts: job.attempts + 1 });
  }
  return claimed;
}

export async function completeScannerJob(
  id: string,
  status: "SUCCEEDED" | "FAILED" | "CANCELLED",
  error?: string | null,
) {
  return db.scannerJob.update({
    where: { id },
    data: { status, finishedAt: new Date(), lastError: error ?? null },
  });
}

/**
 * CRON entry point: claim a bounded batch and process each owned job. Disabled
 * scanners cancel their queued jobs instead of silently evaluating them.
 */
export async function processScannerQueue(args: { limit?: number; now?: Date } = {}) {
  const now = args.now ?? new Date();
  const limit = Math.max(1, Math.min(args.limit ?? 5, 20));
  const claimed = await claimScannerJobs(limit, now);
  let processed = 0;
  let succeeded = 0;
  let failed = 0;
  const failures: Array<{ jobId: string; error: string }> = [];

  for (const job of claimed) {
    const config = await db.scannerConfiguration.findUnique({ where: { userId: job.userId } });
    if (!config?.enabled) {
      await completeScannerJob(job.id, "CANCELLED", "Scanner disabled");
      continue;
    }
    const payload = (job.payload ?? {}) as Record<string, unknown>;
    try {
      const res = await runScannerEvaluation({
        userId: job.userId,
        watchlistId:
          typeof payload.watchlistId === "string" ? payload.watchlistId : job.watchlistId,
        symbol: typeof payload.symbol === "string" ? payload.symbol : null,
        profile: typeof payload.profile === "string" ? payload.profile : null,
        now,
      });
      processed += res.evaluated;
      if (res.ok) {
        succeeded += 1;
        await completeScannerJob(job.id, "SUCCEEDED", null);
      } else {
        failed += 1;
        const error = res.errors.slice(0, 5).join("; ").slice(0, 500) || "Evaluation failed";
        failures.push({ jobId: job.id, error });
        await completeScannerJob(job.id, "FAILED", error);
      }
    } catch (e) {
      failed += 1;
      const error = (e instanceof Error ? e.message : "Unknown error").slice(0, 500);
      failures.push({ jobId: job.id, error });
      await completeScannerJob(job.id, "FAILED", error);
    }
  }

  return { claimed: claimed.length, processed, succeeded, failed, failures };
}

export const claimNextJobs = claimScannerJobs;
export const completeJob = completeScannerJob;
