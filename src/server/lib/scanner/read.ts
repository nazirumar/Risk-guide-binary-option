import { db } from "@/lib/db";
import { DEFAULT_SCANNER_CONFIG } from "@/lib/scanner/defaults";
import { computeAnalytics } from "@/lib/scanner/analytics";
import type {
  ScannerAnalyticsDTO,
  ScannerDashboardData,
  ScannerWatchlistDTO,
} from "@/lib/scanner/types";
import { rankCandidates } from "@/lib/scanner/ranking";
import { getOrCreateScannerConfig, toConfigRecord } from "./config";
import {
  serializeAlert,
  serializeCandidate,
  serializeCandidateDetail,
  serializeJob,
  serializeWatchlist,
} from "./serialize";

export const SCANNER_ENGINE_VERSION = "phase17-scanner-v1";

export async function getScannerConfig(userId: string) {
  return getOrCreateScannerConfig(userId);
}

export async function getScannerWatchlists(userId: string): Promise<ScannerWatchlistDTO[]> {
  const rows = await db.scannerWatchlist.findMany({
    where: { userId },
    include: {
      instruments: { orderBy: [{ pinned: "desc" }, { position: "asc" }, { symbol: "asc" }] },
    },
    orderBy: [{ updatedAt: "desc" }],
  });
  return rows.map(serializeWatchlist);
}

export async function getScannerWatchlist(
  userId: string,
  id: string,
): Promise<ScannerWatchlistDTO | null> {
  const row = await db.scannerWatchlist.findFirst({
    where: { id, userId },
    include: {
      instruments: { orderBy: [{ pinned: "desc" }, { position: "asc" }, { symbol: "asc" }] },
    },
  });
  return row ? serializeWatchlist(row) : null;
}

export async function getScannerCandidate(userId: string, id: string) {
  const row = await db.scannerCandidate.findFirst({
    where: { id, userId },
    include: {
      evidence: { orderBy: [{ observedAt: "desc" }] },
      lifecycleEvents: { orderBy: [{ createdAt: "asc" }] },
      evaluations: { orderBy: [{ evaluatedAt: "desc" }], take: 10 },
      outcome: true,
    },
  });
  return row ? serializeCandidateDetail(row) : null;
}

export async function listScannerCandidates(args: {
  userId: string;
  watchlistId?: string | null;
  symbol?: string | null;
  status?: string | null;
  limit?: number;
  offset?: number;
}) {
  const limit = Math.max(1, Math.min(args.limit ?? 100, 200));
  const rows = await db.scannerCandidate.findMany({
    where: {
      userId: args.userId,
      ...(args.watchlistId ? { watchlistId: args.watchlistId } : {}),
      ...(args.symbol ? { symbol: args.symbol.toUpperCase() } : {}),
      ...(args.status ? { status: args.status } : {}),
    },
    orderBy: [{ pinned: "desc" }, { score: "desc" }, { lastEvaluatedAt: "desc" }],
    skip: Math.max(0, Math.floor(args.offset ?? 0)),
    take: limit,
  });
  return rows.map(serializeCandidate);
}

/** Bounded history snapshot for the /history and /analytics pages. */
export async function getScannerHistory(userId: string, limit = 5000) {
  const bounded = Math.max(1, Math.min(limit, 5000));
  const rows = await db.scannerCandidate.findMany({
    where: { userId },
    orderBy: [{ lastEvaluatedAt: "desc" }, { createdAt: "desc" }],
    take: bounded,
  });
  return rows.map(serializeCandidate);
}

/** Alias kept for API consumers that use the shorter candidates name. */
export const getScannerCandidates = listScannerCandidates;

export async function getScannerAlerts(userId: string, limit = 100) {
  const bounded = Math.max(1, Math.min(limit, 200));
  const rows = await db.scannerAlert.findMany({
    where: { userId },
    include: { candidate: { select: { symbol: true } } },
    orderBy: { createdAt: "desc" },
    take: bounded,
  });
  return rows.map(serializeAlert);
}

export async function getScannerJobs(userId: string, limit = 100) {
  const bounded = Math.max(1, Math.min(limit, 200));
  const rows = await db.scannerJob.findMany({
    where: { userId },
    orderBy: { requestedAt: "desc" },
    take: bounded,
  });
  return rows.map(serializeJob);
}

export async function getScannerAnalytics(userId: string): Promise<ScannerAnalyticsDTO> {
  const [rows, alertsSent] = await Promise.all([
    db.scannerCandidate.findMany({
      where: { userId },
      select: {
        symbol: true,
        direction: true,
        status: true,
        decision: true,
        quality: true,
        score: true,
        riskStatus: true,
        createdAt: true,
        lastEvaluatedAt: true,
      },
      orderBy: { createdAt: "desc" },
      take: 5000,
    }),
    db.scannerAlert.count({ where: { userId, status: "SENT" } }),
  ]);
  return computeAnalytics(
    rows.map((r) => ({
      symbol: r.symbol,
      direction: r.direction,
      status: r.status,
      decision: r.decision,
      quality: r.quality,
      score: r.score,
      riskStatus: r.riskStatus ?? "",
      createdAt: r.createdAt.toISOString(),
      evaluatedAt: r.lastEvaluatedAt.toISOString(),
    })),
    alertsSent,
  );
}

export async function getScannerDashboard(userId: string): Promise<ScannerDashboardData> {
  const [configRow, watchlists, candidates, alerts, jobs, analytics] = await Promise.all([
    db.scannerConfiguration.findUnique({ where: { userId } }),
    db.scannerWatchlist.findMany({
      where: { userId },
      include: {
        instruments: { orderBy: [{ pinned: "desc" }, { position: "asc" }, { symbol: "asc" }] },
      },
      orderBy: [{ updatedAt: "desc" }],
      take: 20,
    }),
    db.scannerCandidate.findMany({
      where: { userId, dismissed: false },
      orderBy: [{ pinned: "desc" }, { score: "desc" }, { lastEvaluatedAt: "desc" }],
      take: 50,
    }),
    db.scannerAlert.findMany({
      where: { userId },
      include: { candidate: { select: { symbol: true } } },
      orderBy: [{ createdAt: "desc" }],
      take: 20,
    }),
    db.scannerJob.findMany({
      where: { userId },
      orderBy: [{ requestedAt: "desc" }],
      take: 20,
    }),
    getScannerAnalytics(userId),
  ]);

  const config = toConfigRecord(configRow, userId);
  const candidateDtos = candidates.map(serializeCandidate);
  const rankedCandidates = rankCandidates(
    candidateDtos.map((c) => ({
      id: c.id,
      symbol: c.symbol,
      direction: c.direction,
      strategyId: c.strategyId,
      strategyVersion: c.strategyVersion,
      timeframe: c.timeframe,
      status: c.status,
      score: c.score,
      quality: c.quality,
      decision: c.decision,
      dedupeKey: "",
      setupIdentity: "",
      lastEvaluatedAt: c.lastEvaluatedAt,
      riskStatus: c.riskStatus ?? "INSUFFICIENT_DATA",
      dataStatus: c.dataStatus.some((d) => !d.usable) ? "STALE" : "USABLE",
      concentrationGroup: c.concentrationGroup,
    })),
    {
      weights: config.rankingWeights as any,
      correlationGroupBonusPenalty: DEFAULT_SCANNER_CONFIG.rankingWeights ? 8 : 8,
      maxConcentrationPerGroup: 3,
    },
  );

  return {
    config: config as unknown as Record<string, unknown>,
    watchlists: watchlists.map(serializeWatchlist),
    latestCandidates: candidateDtos,
    rankedCandidates,
    alerts: alerts.map(serializeAlert),
    jobs: jobs.map(serializeJob),
    analytics,
    engineVersion: SCANNER_ENGINE_VERSION,
  };
}
