/**
 * Phase 14 — Portfolio allocation engine (spec §4).
 * Pure + deterministic. RESEARCH capital only — clearly distinct from broker
 * capital; never more risk than the portfolio risk budget allows (§4/§12).
 */
import { z } from "zod";

export const ALLOCATION_METHODS = [
  "EQUAL",
  "FIXED",
  "RISK_BASED",
  "VOL_ADJUSTED",
  "CUSTOM",
] as const;
export type AllocationMethod = (typeof ALLOCATION_METHODS)[number];

export interface AllocationLinkInput {
  strategyId: string;
  enabled: boolean;
  /** Custom/fixed percent (0..100) when method = FIXED/CUSTOM. */
  fixedPercent?: number | null;
  /** Risk budget percent per trade (0.01..20) for RISK_BASED. */
  riskPercentPerTrade?: number | null;
  /** Measured historical volatility (annualized % or ATR points) for VOL_ADJUSTED. */
  historicalVol?: number | null;
  priority: number;
}

export interface AllocationResult {
  method: AllocationMethod;
  allocations: { strategyId: string; weightPercent: number; capital: number; priority: number }[];
  allocatedPercent: number;
  unallocatedPercent: number;
  issues: { code: string; message: string; severity: "ERROR" | "WARNING" }[];
}

export const allocationInputSchema = z.object({
  method: z.enum(ALLOCATION_METHODS),
  capital: z.number().min(100).max(100_000_000),
  /** Hard portfolio cap on total allocated percent (≤ 100). */
  maxTotalPercent: z.number().min(1).max(100).default(100),
  links: z
    .array(
      z.object({
        strategyId: z.string().min(1),
        enabled: z.boolean(),
        fixedPercent: z.number().min(0).max(100).nullable().default(null),
        riskPercentPerTrade: z.number().min(0.01).max(20).nullable().default(null),
        historicalVol: z.number().min(0).nullable().default(null),
        priority: z.number().int().min(0).max(1000).default(0),
      }),
    )
    .min(1)
    .max(12),
});

/** Compute validated allocation weights for the enabled links. */
export function computeAllocation(raw: unknown): AllocationResult {
  const parsed = allocationInputSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      method: "EQUAL",
      allocations: [],
      allocatedPercent: 0,
      unallocatedPercent: 100,
      issues: [
        {
          code: "SCHEMA_INVALID",
          message: parsed.error.issues[0]?.message ?? "Invalid allocation input",
          severity: "ERROR",
        },
      ],
    };
  }
  const { method, capital, maxTotalPercent, links } = parsed.data;
  const enabled = links.filter((l) => l.enabled);
  const issues: AllocationResult["issues"] = [];
  const allocations: AllocationResult["allocations"] = [];

  if (enabled.length === 0) {
    issues.push({
      code: "NO_ENABLED_STRATEGIES",
      message: "No enabled strategies — nothing to allocate.",
      severity: "ERROR",
    });
    return { method, allocations, allocatedPercent: 0, unallocatedPercent: 100, issues };
  }

  let weights: number[];
  switch (method) {
    case "EQUAL":
    case "FIXED": {
      if (method === "FIXED") {
        const missing = enabled.filter((l) => l.fixedPercent == null);
        if (missing.length > 0) {
          issues.push({
            code: "MISSING_FIXED_PERCENT",
            message: `${missing.length} enabled strategy(ies) have no fixed percent.`,
            severity: "ERROR",
          });
        }
      }
      weights = enabled.map((l) => (method === "EQUAL" ? 1 : Math.max(0, l.fixedPercent ?? 0)));
      break;
    }
    case "RISK_BASED": {
      // Weight by each strategy's risk budget (risk budgets are the exposure
      // proxy — the sizing engine still sizes each trade on portfolio capital).
      const budgets = enabled.map((l) => Math.max(0.01, l.riskPercentPerTrade ?? 1));
      weights = budgets;
      break;
    }
    case "VOL_ADJUSTED": {
      // Inverse-volatility weights; strategies without a measured vol fall back
      // to the mean of measured vols (flagged, not fabricated — §4D/§10 honesty).
      const vols = enabled.map((l) => l.historicalVol);
      const measured = vols.filter((v): v is number => v != null && v > 0);
      if (measured.length === 0) {
        issues.push({
          code: "NO_VOLATILITY_DATA",
          message: "No measured volatility on any strategy — falling back to equal weights.",
          severity: "WARNING",
        });
        weights = enabled.map(() => 1);
      } else {
        const fallback = measured.reduce((a, b) => a + b, 0) / measured.length;
        weights = vols.map((v) => (v != null && v > 0 ? 1 / v : 1 / fallback));
        if (measured.length < enabled.length) {
          issues.push({
            code: "PARTIAL_VOLATILITY_DATA",
            message: `${enabled.length - measured.length} strategy(ies) lack measured volatility — using the measured mean for them.`,
            severity: "WARNING",
          });
        }
      }
      break;
    }
    case "CUSTOM": {
      const missing = enabled.filter((l) => l.fixedPercent == null);
      if (missing.length > 0)
        issues.push({
          code: "MISSING_CUSTOM_PERCENT",
          message: `${missing.length} enabled strategy(ies) have no custom percent.`,
          severity: "ERROR",
        });
      weights = enabled.map((l) => Math.max(0, l.fixedPercent ?? 0));
      break;
    }
  }

  const rawSum = weights.reduce((a, b) => a + b, 0);
  if (rawSum <= 0) {
    issues.push({ code: "ZERO_ALLOCATION", message: "All weights are zero.", severity: "ERROR" });
    return { method, allocations: [], allocatedPercent: 0, unallocatedPercent: 100, issues };
  }
  let allocatedPercent = 0;
  enabled.forEach((l, i) => {
    const pct =
      method === "FIXED" || method === "CUSTOM"
        ? weights[i] // user-specified percents are used AS percentages
        : (weights[i] / rawSum) * Math.min(100, maxTotalPercent);
    allocations.push({
      strategyId: l.strategyId,
      weightPercent: Math.round(pct * 100) / 100,
      capital: Math.round(((capital * pct) / 100) * 100) / 100,
      priority: l.priority,
    });
    allocatedPercent += pct;
  });
  allocatedPercent = Math.round(allocatedPercent * 100) / 100;
  if (allocatedPercent > 100.0001) {
    issues.push({
      code: "OVER_ALLOCATION",
      message: `Total allocation ${allocatedPercent.toFixed(2)}% exceeds 100% — rejected.`,
      severity: "ERROR",
    });
  }
  if (allocatedPercent > maxTotalPercent + 0.0001) {
    issues.push({
      code: "OVER_PORTFOLIO_CAP",
      message: `Total allocation exceeds the portfolio cap (${maxTotalPercent}%).`,
      severity: "ERROR",
    });
  }
  const duplicates = new Map<string, number>();
  for (const l of links) duplicates.set(l.strategyId, (duplicates.get(l.strategyId) ?? 0) + 1);
  for (const [id, n] of duplicates)
    if (n > 1)
      issues.push({
        code: "DUPLICATE_STRATEGY",
        message: `Strategy ${id} appears ${n} times.`,
        severity: "ERROR",
      });

  return {
    method,
    allocations,
    allocatedPercent,
    unallocatedPercent: Math.round((100 - allocatedPercent) * 100) / 100,
    issues,
  };
}
