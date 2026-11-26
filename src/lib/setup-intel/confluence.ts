/**
 * Phase 9 — Confluence & conflict detection (spec §7).
 *
 * Distinguishes independent, duplicate, correlated and conflicting evidence.
 * Correlated observations are grouped via CONFIGURABLE dependency rules —
 * BOS and MSS on the same narrative are NOT counted as two independent
 * confirmations (§7: "Do not double-count multiple observations of the same
 * underlying condition").
 */
import type { SetupProfileConfig } from "./profiles";
import type {
  CategoryScore,
  ConfluenceReport,
  DataQualityReport,
  EvidenceItem,
  SetupEvaluationInput,
} from "./types";

export function buildConfluenceReport(
  input: SetupEvaluationInput,
  categories: CategoryScore[],
  config: SetupProfileConfig,
  dataQuality: DataQualityReport,
): ConfluenceReport {
  const all: EvidenceItem[] = categories.flatMap((c) => c.evidence);

  // ── Duplicates: same code + same message shape (identical observation) ──
  const duplicates: ConfluenceReport["duplicates"] = [];
  const byKey = new Map<string, string[]>();
  for (const e of all) {
    const key = `${e.code}|${e.message}`;
    const codes = byKey.get(key) ?? [];
    codes.push(e.code);
    byKey.set(key, codes);
  }
  for (const [key, codes] of byKey) {
    if (codes.length > 1) {
      duplicates.push({
        codes: [...new Set(codes)],
        message: `Duplicate observation: "${key.split("|")[1]}" appears more than once — counted once.`,
      });
    }
  }

  // ── Correlated groups via configurable dependency rules (§7) ──
  const correlated: ConfluenceReport["correlated"] = [];
  const rules = new Set(config.dependencyRules);
  const directionOf = (code: string, item: EvidenceItem) => item.direction ?? null;
  const find = (prefix: string) => all.filter((e) => e.code.startsWith(prefix));

  if (rules.has("BOS_MSS_SAME_DIRECTION")) {
    const bos = find("STRUCT_BOS");
    const mss = find("STRUCT_MSS");
    for (const b of bos) {
      for (const m of mss) {
        if (directionOf(b.code, b) === directionOf(m.code, m) && b.direction != null) {
          correlated.push({
            codes: [b.code, m.code],
            rule: "BOS_MSS_SAME_DIRECTION",
            message: `BOS and MSS in the same direction (${b.direction.toLowerCase()}) are treated as ONE structural narrative — the stronger (higher individual weight) counts fully; the other is downweighted.`,
          });
        }
      }
    }
  }
  if (rules.has("SWEEP_MSS_SEQUENCE")) {
    const sweep = find("LIQ_SWEEP");
    const mss = find("STRUCT_MSS");
    for (const s of sweep) {
      for (const m of mss) {
        if (s.direction === m.direction && s.direction != null) {
          correlated.push({
            codes: [s.code, m.code],
            rule: "SWEEP_MSS_SEQUENCE",
            message: `Sweep → MSS is one correlated sequence (${s.direction.toLowerCase()}); counted as a single narrative.`,
          });
        }
      }
    }
  }
  if (rules.has("HTF_BIAS_AND_ALIGNMENT")) {
    const bias = find("HTF_");
    const alignment = find("CONF_HTF_ALIGNMENT");
    if (bias.length > 0 && alignment.length > 0) {
      correlated.push({
        codes: [bias[0].code, alignment[0].code],
        rule: "HTF_BIAS_AND_ALIGNMENT",
        message:
          "The HTF_ALIGNMENT confirmation duplicates the HTF_BIAS observation — not counted twice.",
      });
    }
  }

  // ── Conflicts: assembled from category contradictions + cross-category checks ──
  const conflicting: ConfluenceReport["conflicting"] = [];
  for (const c of categories) {
    for (const contradiction of c.contradictions) {
      const critical = config.criticalCategories.includes(c.category) || c.status === "CONFLICTED";
      conflicting.push({
        code: `CONFLICT_${c.category}`,
        message: contradiction,
        severity: critical ? "CRITICAL" : "WARN",
        explanation: `From the ${c.category} category (status ${c.status}). ${critical ? "This is a CRITICAL conflict — it caps the final outcome regardless of the overall score." : "This reduces the category score."}`,
      });
    }
  }
  // Cross-category conflicts not visible inside one category:
  const htf = categories.find((c) => c.category === "HTF_BIAS");
  if (htf?.status === "CONFLICTED") {
    conflicting.push({
      code: "CONFLICT_HTF_VS_DIRECTION",
      message: "Higher-timeframe bias opposes the trade direction.",
      severity: "WARN",
      explanation:
        "Trading against the supplied HTF bias reduces the reliability of continuation evidence.",
    });
  }
  if (
    input.volatility?.spreadPips != null &&
    categories.find((c) => c.category === "VOLATILITY")?.status === "CONFLICTED"
  ) {
    conflicting.push({
      code: "CONFLICT_EXCESSIVE_SPREAD",
      message: "Reported spread exceeds the profile's acceptable maximum.",
      severity: "WARN",
      explanation: "Wide spreads degrade realized RR and entry quality.",
    });
  }
  if (categories.find((c) => c.category === "RR")?.status === "CONFLICTED") {
    conflicting.push({
      code: "CONFLICT_POOR_RR",
      message: "Reward-to-risk below the profile minimum.",
      severity: "WARN",
      explanation: "The plan's arithmetic RR does not compensate for the planned risk.",
    });
  }
  if (categories.find((c) => c.category === "NEWS")?.status === "CONFLICTED") {
    conflicting.push({
      code: "CONFLICT_NEWS",
      message: "News blackout or high-impact exposure (Phase 8).",
      severity: "CRITICAL",
      explanation: "Mandatory news validation failed — this alone caps the outcome to NO_TRADE.",
    });
  }
  if (categories.find((c) => c.category === "RISK")?.status === "CONFLICTED") {
    conflicting.push({
      code: "CONFLICT_RISK_ENGINE",
      message: "The Phase 4 risk engine returned a blocking decision.",
      severity: "CRITICAL",
      explanation: "The risk engine is authoritative — no score can bypass it.",
    });
  }
  if (dataQuality.staleFields.length > 0) {
    conflicting.push({
      code: "CONFLICT_DATA_QUALITY",
      message: `Stale or missing market data: ${dataQuality.staleFields.join(", ")}.`,
      severity: "WARN",
      explanation: "Evidence reliability is reduced when its provenance is stale or absent.",
    });
  }

  // ── Missing confirmations: profile mandatory evidence + key absent inputs ──
  const missingConfirmations: string[] = [];
  const presentCodes = new Set(all.map((e) => e.code));
  const mandatoryMap: Record<string, (e: EvidenceItem) => boolean> = {
    LIQUIDITY_SWEEP_OR_MSS: (e) => e.code.startsWith("LIQ_SWEEP") || e.code === "STRUCT_MSS",
    STRUCTURE_ALIGNMENT: (e) =>
      e.code.startsWith("STRUCT_") && !e.code.endsWith("_BREAK_CONFIRMED"),
  };
  for (const requirement of config.mandatoryEvidence) {
    const matcher = mandatoryMap[requirement];
    const satisfied = matcher
      ? all.some(matcher)
      : [...presentCodes].some((c) => c.includes(requirement));
    if (!satisfied) missingConfirmations.push(requirement);
  }

  return { supporting: all, conflicting, correlated, duplicates, missingConfirmations };
}
