import { z } from "zod";
import {
  SCANNER_CONFIG_LIMITS,
  SCANNER_SESSION_FILTERS,
  SCANNER_STRATEGY_PROFILES,
} from "@/lib/scanner/defaults";
import { normalizeSymbol, normalizeTimeframes } from "@/lib/scanner/filters";

export const watchlistSchema = z.object({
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

export const watchlistUpdateSchema = watchlistSchema.partial().extend({
  id: z.string().min(1),
});

export const instrumentSchema = z.object({
  watchlistId: z.string().min(1),
  symbol: z.string().min(1),
  pinned: z.boolean().optional(),
  enabled: z.boolean().optional(),
  position: z.number().int().min(0).optional(),
  strategies: z.array(z.string()).max(SCANNER_CONFIG_LIMITS.maxStrategiesPerInstrument).optional(),
  timeframes: z.array(z.string()).max(SCANNER_CONFIG_LIMITS.maxTimeframesPerScan).optional(),
});

export const configSchema = z.object({
  enabled: z.boolean().optional(),
  scanIntervalMinutes: z
    .number()
    .int()
    .min(SCANNER_CONFIG_LIMITS.minIntervalMinutes)
    .max(SCANNER_CONFIG_LIMITS.maxIntervalMinutes)
    .optional(),
  minScore: z.number().int().min(0).max(100).optional(),
  maxConcurrentScans: z.number().int().min(1).max(16).optional(),
  timeframes: z.array(z.string()).max(SCANNER_CONFIG_LIMITS.maxTimeframesPerScan).optional(),
  strategyProfiles: z
    .array(z.string())
    .max(SCANNER_CONFIG_LIMITS.maxStrategiesPerInstrument)
    .optional(),
  sessionFilters: z.array(z.string()).optional(),
  newsFilters: z.record(z.string(), z.unknown()).optional(),
  riskFilters: z.record(z.string(), z.unknown()).optional(),
  scoreWeights: z.record(z.string(), z.number()).optional(),
  rankingWeights: z.record(z.string(), z.number()).optional(),
  alertPrefs: z.record(z.string(), z.unknown()).optional(),
});

export const scanRequestSchema = z.object({
  watchlistId: z.string().min(1).optional().nullable(),
  symbol: z.string().optional().nullable(),
  profile: z.string().optional().nullable(),
});

export function normalizeScanRequest(input: unknown) {
  const parsed = scanRequestSchema.parse(input ?? {});
  return {
    watchlistId: parsed.watchlistId ?? null,
    symbol: parsed.symbol ? normalizeSymbol(parsed.symbol) : null,
    profile: parsed.profile ? parsed.profile.trim().toUpperCase() : null,
  };
}

export function validateConfigInput(input: unknown) {
  const parsed = configSchema.parse(input ?? {});
  if (parsed.timeframes) parsed.timeframes = normalizeTimeframes(parsed.timeframes);
  if (parsed.strategyProfiles) {
    const allowed = new Set(SCANNER_STRATEGY_PROFILES.map((p) => p.toUpperCase()));
    parsed.strategyProfiles = parsed.strategyProfiles
      .map((p) => p.trim().toUpperCase())
      .filter((p) => allowed.has(p));
  }
  if (parsed.sessionFilters) {
    const allowed = new Set(
      [...SCANNER_SESSION_FILTERS, "ANY", "ALL", "CUSTOM"].map((s) => s.toUpperCase()),
    );
    parsed.sessionFilters = parsed.sessionFilters
      .map((s) => s.trim().toUpperCase())
      .filter((s) => allowed.has(s));
  }
  return parsed;
}
