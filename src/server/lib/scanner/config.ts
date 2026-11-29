import { db } from "@/lib/db";
import { DEFAULT_SCANNER_CONFIG } from "@/lib/scanner/defaults";
import type { ScannerScoringConfig } from "@/lib/scanner/types";
import { validateConfigInput } from "./guards";

export type ScannerConfigRecord = {
  id?: string;
  userId: string;
  enabled: boolean;
  scanIntervalMinutes: number;
  minScore: number;
  maxConcurrentScans: number;
  timeframes: string[];
  strategyProfiles: string[];
  sessionFilters: string[];
  newsFilters: Record<string, unknown>;
  riskFilters: Record<string, unknown>;
  scoreWeights: Record<string, number>;
  rankingWeights: Record<string, number>;
  alertPrefs: Record<string, unknown>;
};

function asArray(v: unknown, fallback: string[]): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : fallback;
}

function asObject(v: unknown, fallback: Record<string, unknown> = {}): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : fallback;
}

function asNumberRecord(v: unknown, fallback: Record<string, number>): Record<string, number> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return fallback;
  const out: Record<string, number> = { ...fallback };
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (typeof val === "number" && Number.isFinite(val)) out[k] = val;
  }
  return out;
}

export function toConfigRecord(row: any, userId: string): ScannerConfigRecord {
  const d = DEFAULT_SCANNER_CONFIG;
  if (!row) {
    return {
      userId,
      enabled: d.enabled,
      scanIntervalMinutes: d.scanIntervalMinutes,
      minScore: d.minScore,
      maxConcurrentScans: d.maxConcurrentScans,
      timeframes: [...d.timeframes],
      strategyProfiles: [...d.strategyProfiles],
      sessionFilters: [...d.sessionFilters],
      newsFilters: { ...d.newsFilters },
      riskFilters: { ...d.riskFilters },
      scoreWeights: { ...d.scoreWeights },
      rankingWeights: { ...d.rankingWeights } as Record<string, number>,
      alertPrefs: { ...d.alertPrefs },
    };
  }
  return {
    id: row.id,
    userId: row.userId,
    enabled: Boolean(row.enabled),
    scanIntervalMinutes: Number(row.scanIntervalMinutes ?? d.scanIntervalMinutes),
    minScore: Number(row.minScore ?? d.minScore),
    maxConcurrentScans: Number(row.maxConcurrentScans ?? d.maxConcurrentScans),
    timeframes: asArray(row.timeframes, [...d.timeframes]),
    strategyProfiles: asArray(row.strategyProfiles, [...d.strategyProfiles]),
    sessionFilters: asArray(row.sessionFilters, [...d.sessionFilters]),
    newsFilters: asObject(row.newsFilters, { ...d.newsFilters }),
    riskFilters: asObject(row.riskFilters, { ...d.riskFilters }),
    scoreWeights: asNumberRecord(row.scoreWeights, { ...d.scoreWeights }),
    rankingWeights: asNumberRecord(row.rankingWeights, { ...d.rankingWeights } as Record<
      string,
      number
    >),
    alertPrefs: asObject(row.alertPrefs, { ...d.alertPrefs }),
  };
}

export async function getOrCreateScannerConfig(userId: string): Promise<ScannerConfigRecord> {
  const existing = await db.scannerConfiguration.findUnique({ where: { userId } });
  if (existing) return toConfigRecord(existing, userId);
  const d = DEFAULT_SCANNER_CONFIG;
  const created = await db.scannerConfiguration.create({
    data: {
      userId,
      enabled: d.enabled,
      scanIntervalMinutes: d.scanIntervalMinutes,
      minScore: d.minScore,
      maxConcurrentScans: d.maxConcurrentScans,
      timeframes: [...d.timeframes],
      strategyProfiles: [...d.strategyProfiles],
      sessionFilters: [...d.sessionFilters],
      newsFilters: { ...d.newsFilters } as any,
      riskFilters: { ...d.riskFilters } as any,
      scoreWeights: { ...d.scoreWeights } as any,
      rankingWeights: { ...d.rankingWeights } as any,
      alertPrefs: { ...d.alertPrefs } as any,
    },
  });
  return toConfigRecord(created, userId);
}

export async function saveScannerConfig(
  userId: string,
  input: unknown,
): Promise<ScannerConfigRecord> {
  const parsed = validateConfigInput(input);
  const current = await getOrCreateScannerConfig(userId);
  const data = {
    enabled: parsed.enabled ?? current.enabled,
    scanIntervalMinutes: parsed.scanIntervalMinutes ?? current.scanIntervalMinutes,
    minScore: parsed.minScore ?? current.minScore,
    maxConcurrentScans: parsed.maxConcurrentScans ?? current.maxConcurrentScans,
    timeframes: parsed.timeframes ?? current.timeframes,
    strategyProfiles: parsed.strategyProfiles ?? current.strategyProfiles,
    sessionFilters: parsed.sessionFilters ?? current.sessionFilters,
    newsFilters: (parsed.newsFilters ?? current.newsFilters) as any,
    riskFilters: (parsed.riskFilters ?? current.riskFilters) as any,
    scoreWeights: (parsed.scoreWeights ?? current.scoreWeights) as any,
    rankingWeights: (parsed.rankingWeights ?? current.rankingWeights) as any,
    alertPrefs: (parsed.alertPrefs ?? current.alertPrefs) as any,
  };
  const row = await db.scannerConfiguration.upsert({
    where: { userId },
    create: { userId, ...data },
    update: data,
  });
  return toConfigRecord(row, userId);
}

export function scoringConfigFromRecord(config: ScannerConfigRecord): ScannerScoringConfig {
  const d = DEFAULT_SCANNER_CONFIG;
  return {
    weights: {
      ...d.scoreWeights,
      ...(config.scoreWeights ?? {}),
    } as ScannerScoringConfig["weights"],
    minScore: config.minScore ?? d.minScore,
    excellentScore: 85,
    strongScore: 75,
    moderateScore: 60,
    weakScore: 40,
    requireHtfAlignment: true,
    requireStructureConfirmation: true,
    requireRiskAllow: Boolean((config.riskFilters as any)?.requireRiskAllow ?? true),
    treatMissingNewsAsBlock: Boolean((config.newsFilters as any)?.requireCalendarData ?? true),
  };
}
