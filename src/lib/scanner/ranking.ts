/**
 * Phase 17 — deterministic ranking of scanner candidates.
 *
 * Only genuinely tradeable, data-usable candidates are ranked. Bonuses are
 * small and come exclusively from configured evidence-category weights;
 * concentration is punished so a watchlist full of the same USD majors cannot
 * masquerade as diversified opportunity.
 */
import { concentrationGroup } from "./filters";
import type {
  ScannerCandidateSnapshot,
  ScannerEvidence,
  ScannerEvidenceCategory,
  ScannerRankedCandidate,
  ScannerRankingConfig,
} from "./types";

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function uniqueSorted(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))].sort(compareText);
}

function normalizeStatus(value: unknown): string {
  return typeof value === "string"
    ? value
        .trim()
        .toUpperCase()
        .replace(/[\s-]+/g, "_")
    : "";
}

const UNUSABLE_DATA = new Set([
  "STALE",
  "INVALID",
  "DISCONNECTED",
  "INSUFFICIENT_DATA",
  "NO_DATA",
  "MISSING",
  "UNAVAILABLE",
  "UNUSABLE",
  "BLOCKED",
]);
const USABLE_DATA = new Set(["USABLE", "FRESH", "AVAILABLE", "VALID", "OK", "GOOD", "COMPLETE"]);

function dataIsUsable(value: unknown): boolean {
  const status = normalizeStatus(value);
  if (!status) return false;
  if (UNUSABLE_DATA.has(status)) return false;
  if (USABLE_DATA.has(status)) return true;
  // Unknown provider labels default to usable unless they name a known
  // failure mode (so new positive labels are not silently dropped).
  return !/STALE|INVALID|DISCONNECT|MISSING|UNAVAILABLE/.test(status);
}

function riskIsAllowed(value: unknown): boolean {
  const status = normalizeStatus(value);
  return status === "ALLOW" || status === "ALLOW_WITH_WARNING" || status === "ALLOW_WITH_WARNINGS";
}

function eligible(candidate: ScannerCandidateSnapshot): boolean {
  const decision = normalizeStatus(candidate.decision);
  return (
    (decision === "TRADE_CANDIDATE" || decision === "TRADE_CANDIDATE_WITH_WARNINGS") &&
    dataIsUsable(candidate.dataStatus) &&
    riskIsAllowed(candidate.riskStatus)
  );
}

/** Optional evidence may be present on richer snapshots; handle both shapes. */
type EvidenceBearing = ScannerCandidateSnapshot & {
  evidence?: ScannerEvidence[];
  evidenceCategories?: ScannerEvidenceCategory[];
};

function supportingCategories(candidate: ScannerCandidateSnapshot): ScannerEvidenceCategory[] {
  const extended = candidate as EvidenceBearing;
  const direct = Array.isArray(extended.evidence)
    ? extended.evidence
        .filter((item) => item && item.status === "PASS")
        .map((item) => item.category)
    : [];
  if (direct.length > 0) return [...new Set(direct)];
  if (Array.isArray(extended.evidenceCategories)) {
    return [...new Set(extended.evidenceCategories.filter(Boolean))];
  }
  // Deterministic fallback derived from stable snapshot fields. These map to
  // the same category names as the scoring engine; no evidence is invented.
  const derived: ScannerEvidenceCategory[] = [];
  if (dataIsUsable(candidate.dataStatus)) derived.push("DATA");
  if (riskIsAllowed(candidate.riskStatus)) derived.push("RISK");
  if (
    normalizeStatus(candidate.quality) === "EXCELLENT" ||
    normalizeStatus(candidate.quality) === "STRONG"
  ) {
    derived.push("CONFLUENCE");
  }
  if (["READY", "ALERTED", "VIEWED"].includes(normalizeStatus(candidate.status))) {
    derived.push("ENTRY");
  }
  if (candidate.strategyId && candidate.strategyVersion) derived.push("STRATEGY");
  if (candidate.timeframe) derived.push("HTF_BIAS");
  return derived;
}

function reasonCodes(candidate: ScannerCandidateSnapshot): string[] {
  const reasons: string[] = [];
  const quality = normalizeStatus(candidate.quality);
  if (quality === "EXCELLENT" || quality === "STRONG") reasons.push(`QUALITY_${quality}`);
  if (riskIsAllowed(candidate.riskStatus)) reasons.push("RISK_ALLOWED");
  if (dataIsUsable(candidate.dataStatus)) reasons.push("DATA_USABLE");
  if (normalizeStatus(candidate.decision) === "TRADE_CANDIDATE") reasons.push("ALL_GATES_PASSED");
  return uniqueSorted(reasons);
}

function conflictCodes(candidate: ScannerCandidateSnapshot): string[] {
  const conflicts: string[] = [];
  const decision = normalizeStatus(candidate.decision);
  if (decision === "TRADE_CANDIDATE_WITH_WARNINGS") conflicts.push("WARNINGS_PRESENT");
  if (normalizeStatus(candidate.riskStatus) === "ALLOW_WITH_WARNING") {
    conflicts.push("RISK_WARNING");
  }
  if (normalizeStatus(candidate.quality) === "WEAK") conflicts.push("LOW_QUALITY");
  return uniqueSorted(conflicts);
}

function missingCodes(candidate: ScannerCandidateSnapshot): string[] {
  const missing: string[] = [];
  if (normalizeStatus(candidate.quality) === "INSUFFICIENT_DATA") missing.push("DATA_INSUFFICIENT");
  if (!candidate.strategyId) missing.push("STRATEGY_ID");
  if (!candidate.timeframe) missing.push("TIMEFRAME");
  return uniqueSorted(missing);
}

export function rankCandidates(
  inputs: ScannerCandidateSnapshot[],
  config: ScannerRankingConfig,
): ScannerRankedCandidate[] {
  const candidates = Array.isArray(inputs) ? inputs.filter(eligible) : [];
  const weights = config?.weights ?? {};
  const penalty = Number.isFinite(config?.correlationGroupBonusPenalty)
    ? Math.max(0, config.correlationGroupBonusPenalty)
    : 0;
  const maxPerGroup = Number.isFinite(config?.maxConcentrationPerGroup)
    ? Math.max(1, Math.floor(config.maxConcentrationPerGroup))
    : 1;

  const scored = candidates.map((candidate) => {
    let bonus = 0;
    for (const category of supportingCategories(candidate)) {
      const configured = weights[category];
      if (typeof configured === "number" && Number.isFinite(configured)) {
        // Small, bounded evidence-category bonus only — never a new score.
        bonus += Math.min(5, Math.max(-5, configured));
      }
    }
    const rankScore = Math.round((candidate.score + bonus) * 100) / 100;
    const group = candidate.concentrationGroup?.trim() || concentrationGroup(candidate.symbol);
    return { candidate, rankScore, group };
  });

  // Preliminary order decides which members of a concentrated group are the
  // "extra" ones; the strongest (by bonus, score, id) keeps the full score.
  scored.sort((a, b) => {
    if (b.rankScore !== a.rankScore) return b.rankScore - a.rankScore;
    if (b.candidate.score !== a.candidate.score) return b.candidate.score - a.candidate.score;
    return compareText(a.candidate.id, b.candidate.id);
  });

  const groupSizes = new Map<string, number>();
  for (const item of scored) {
    groupSizes.set(item.group, (groupSizes.get(item.group) ?? 0) + 1);
  }
  const seenInGroup = new Map<string, number>();
  const penalized = scored.map((item) => {
    const seen = (seenInGroup.get(item.group) ?? 0) + 1;
    seenInGroup.set(item.group, seen);
    const concentrationPenalty = Math.max(0, seen - maxPerGroup) * penalty;
    const rankScore = Math.round((item.rankScore - concentrationPenalty) * 100) / 100;
    return { ...item, rankScore, concentrationPenalty };
  });

  // Final stable ordering uses the post-penalty rankScore.
  penalized.sort((a, b) => {
    if (b.rankScore !== a.rankScore) return b.rankScore - a.rankScore;
    if (b.candidate.score !== a.candidate.score) return b.candidate.score - a.candidate.score;
    return compareText(a.candidate.id, b.candidate.id);
  });

  return penalized.map((item, index) => {
    const concentrationWarning = (groupSizes.get(item.group) ?? 0) > maxPerGroup;
    const reasons = reasonCodes(item.candidate);
    const conflicts = conflictCodes(item.candidate);
    if (concentrationWarning) reasons.push("CONCENTRATION_WARNING");
    if (item.concentrationPenalty > 0) conflicts.push("CONCENTRATION_PENALTY");
    return {
      id: item.candidate.id,
      rank: index + 1,
      score: item.candidate.score,
      rankScore: item.rankScore,
      reasons: uniqueSorted(reasons),
      conflicts: uniqueSorted(conflicts),
      missing: missingCodes(item.candidate),
      riskStatus: normalizeStatus(item.candidate.riskStatus),
      dataStatus: normalizeStatus(item.candidate.dataStatus),
      concentrationGroup: item.group,
      concentrationWarning,
    };
  });
}
