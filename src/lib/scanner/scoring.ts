/**
 * Phase 17 — explainable deterministic scanner scoring.
 *
 * The score is a 0..100 evidence-strength indicator, NEVER a probability of a
 * winning trade. PASS evidence contributes positively, FAIL negatively; every
 * category is clamped to its configured weight so no single narrative can
 * dominate. Correlated evidence codes are counted once using the documented
 * groups below. Hard gates always outrank score arithmetic.
 */
import {
  SCANNER_EVIDENCE_CATEGORIES,
  type ScannerDecision,
  type ScannerEvidence,
  type ScannerEvidenceCategory,
  type ScannerEvidenceStatus,
  type ScannerEvaluationInput,
  type ScannerQuality,
  type ScannerScoreComponent,
  type ScannerScoreResult,
} from "./types";

/**
 * Correlated evidence mapping (documented, static — no AI inference):
 *   MSS / BOS / HH / HL / higher-low / break-of-structure
 *      -> STRUCTURE_CONFIRMATION
 *   equal highs / equal lows / sweep / liquidity sweep
 *      -> LIQUIDITY_EVENT
 *   FVG / order block / retest / mitigation
 *      -> ENTRY_CONFIRMATION
 * Same group + same category + same status is counted ONCE; evidence with a
 * different status is retained so contradictions stay visible.
 */
const CORRELATED_GROUPS: Readonly<Record<string, string>> = {
  MSS: "STRUCTURE_CONFIRMATION",
  MARKET_STRUCTURE_SHIFT: "STRUCTURE_CONFIRMATION",
  BOS: "STRUCTURE_CONFIRMATION",
  BREAK_OF_STRUCTURE: "STRUCTURE_CONFIRMATION",
  HH: "STRUCTURE_CONFIRMATION",
  HIGHER_HIGH: "STRUCTURE_CONFIRMATION",
  HL: "STRUCTURE_CONFIRMATION",
  HIGHER_LOW: "STRUCTURE_CONFIRMATION",
  EQH: "LIQUIDITY_EVENT",
  EQUAL_HIGHS: "LIQUIDITY_EVENT",
  EQL: "LIQUIDITY_EVENT",
  EQUAL_LOWS: "LIQUIDITY_EVENT",
  SWEEP: "LIQUIDITY_EVENT",
  SWEEP_EQH: "LIQUIDITY_EVENT",
  SWEEP_EQL: "LIQUIDITY_EVENT",
  LIQUIDITY_SWEEP: "LIQUIDITY_EVENT",
  BUY_SIDE_SWEEP: "LIQUIDITY_EVENT",
  SELL_SIDE_SWEEP: "LIQUIDITY_EVENT",
  FVG: "ENTRY_CONFIRMATION",
  FAIR_VALUE_GAP: "ENTRY_CONFIRMATION",
  OB: "ENTRY_CONFIRMATION",
  ORDER_BLOCK: "ENTRY_CONFIRMATION",
  RETEST: "ENTRY_CONFIRMATION",
  FVG_RETEST: "ENTRY_CONFIRMATION",
  OB_RETEST: "ENTRY_CONFIRMATION",
  ORDER_BLOCK_RETEST: "ENTRY_CONFIRMATION",
  MITIGATION: "ENTRY_CONFIRMATION",
};

const CORRELATED_PREFIXES: ReadonlyArray<readonly [string, string]> = [
  ["MSS_", "STRUCTURE_CONFIRMATION"],
  ["BOS_", "STRUCTURE_CONFIRMATION"],
  ["HIGHER_HIGH", "STRUCTURE_CONFIRMATION"],
  ["HIGHER_LOW", "STRUCTURE_CONFIRMATION"],
  ["EQUAL_HIGH", "LIQUIDITY_EVENT"],
  ["EQUAL_LOW", "LIQUIDITY_EVENT"],
  ["SWEEP", "LIQUIDITY_EVENT"],
  ["FVG", "ENTRY_CONFIRMATION"],
  ["ORDER_BLOCK", "ENTRY_CONFIRMATION"],
  ["OB_", "ENTRY_CONFIRMATION"],
];

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function uniqueSorted(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))].sort(compareText);
}

function correlationKey(evidence: ScannerEvidence): string | null {
  const code = typeof evidence.code === "string" ? evidence.code.trim().toUpperCase() : "";
  if (!code) return null;
  const exact = CORRELATED_GROUPS[code];
  const group =
    exact ?? CORRELATED_PREFIXES.find(([prefix]) => code.startsWith(prefix))?.[1] ?? null;
  if (!group) return null;
  return `${evidence.category}|${evidence.status}|${group}`;
}

function statusValue(status: ScannerEvidenceStatus): number {
  switch (status) {
    case "PASS":
      return 1;
    case "FAIL":
      return -1;
    case "CONFLICT":
      return -0.5;
    default:
      return 0;
  }
}

function categoryStatus(rows: ScannerEvidence[]): ScannerEvidenceStatus {
  if (rows.some((e) => e.status === "FAIL")) return "FAIL";
  if (rows.some((e) => e.status === "CONFLICT")) return "CONFLICT";
  if (rows.length === 0) return "MISSING";
  if (rows.every((e) => e.status === "PASS")) return "PASS";
  if (rows.some((e) => e.status === "PENDING")) return "PENDING";
  return "MISSING";
}

const DECISION_SEVERITY: Record<ScannerDecision, number> = {
  BLOCKED: 0,
  INSUFFICIENT_DATA: 1,
  NO_TRADE: 2,
  WATCH: 3,
  TRADE_CANDIDATE_WITH_WARNINGS: 4,
  TRADE_CANDIDATE: 5,
};

/** Only ever weakens a decision; a later gate cannot rescue an earlier block. */
function downgrade(current: ScannerDecision, target: ScannerDecision): ScannerDecision {
  return DECISION_SEVERITY[target] < DECISION_SEVERITY[current] ? target : current;
}

function isBlockStatus(value: unknown): boolean {
  return typeof value === "string" && /BLOCK|REJECT/i.test(value);
}

function isInsufficientStatus(value: unknown): boolean {
  return typeof value === "string" && /INSUFFICIENT|NO_DATA|MISSING|UNAVAILABLE/i.test(value);
}

function isStaleStatus(value: unknown): boolean {
  return typeof value === "string" && /STALE|DISCONNECTED|UNUSABLE|INVALID|INCOMPLETE/i.test(value);
}

function describeDataProblem(reason: string | undefined, fallback: string): string {
  const text = reason?.trim();
  return text && text !== fallback ? `${fallback} (${text})` : fallback;
}

export function scoreEvaluation(input: ScannerEvaluationInput): ScannerScoreResult {
  const config = input.config;
  const evidence = Array.isArray(input.evidence) ? input.evidence : [];
  const data = Array.isArray(input.data) ? input.data : [];
  const alignment = Array.isArray(input.alignment) ? input.alignment : [];
  const strategy = input.strategy;
  const news = input.news;
  const risk = input.risk;

  // 1) Deterministic de-duplication: sorted by observedAt, then category/code,
  //    so process restarts and input-order changes cannot change the score.
  const ordered = evidence
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const byTime = compareText(String(a.item.observedAt ?? ""), String(b.item.observedAt ?? ""));
      if (byTime !== 0) return byTime;
      const byCategory = compareText(a.item.category ?? "", b.item.category ?? "");
      if (byCategory !== 0) return byCategory;
      const byCode = compareText(a.item.code ?? "", b.item.code ?? "");
      return byCode !== 0 ? byCode : a.index - b.index;
    })
    .map(({ item }) => item);

  const counted: ScannerEvidence[] = [];
  const excludedDuplicateCodes: string[] = [];
  const keys = new Set<string>();
  for (const item of ordered) {
    const key = correlationKey(item);
    if (key && keys.has(key)) {
      excludedDuplicateCodes.push(item.code);
      continue;
    }
    if (key) keys.add(key);
    counted.push(item);
  }

  // 2) Per-category transparent components.
  const components: ScannerScoreComponent[] = SCANNER_EVIDENCE_CATEGORIES.map((category) => {
    const rows = counted.filter((e) => e.category === category);
    const configured = config?.weights?.[category];
    const weight = clamp(Number.isFinite(configured) ? (configured as number) : 0, 0, 100);
    let signedUnits = 0;
    for (const row of rows) {
      const supplied = row.weight;
      const rowWeight =
        typeof supplied === "number" && Number.isFinite(supplied) ? clamp(supplied, 0, 1) : 1;
      signedUnits += statusValue(row.status) * rowWeight;
    }
    // Normalizing by the number of independent rows keeps each category
    // bounded by its configured weight; clamping is explicit for transparency.
    const raw =
      rows.length === 0 ? 0 : round2(clamp((signedUnits / rows.length) * weight, -weight, weight));
    return {
      category,
      raw,
      weight,
      weighted: raw,
      status: categoryStatus(rows),
      codes: uniqueSorted(rows.map((e) => e.code)),
    };
  });

  const score = round2(
    clamp(
      components.reduce((sum, component) => sum + component.weighted, 0),
      0,
      100,
    ),
  );

  const hardBlocks: string[] = [];
  const missing: string[] = [];
  const conflicts: string[] = [];
  const warnings: string[] = [];
  let decision: ScannerDecision = "TRADE_CANDIDATE";

  // 3) Hard gates, in the mandated priority order.
  const unusableData = data.filter(
    (d) => !d?.usable || isStaleStatus(d?.freshness) || isStaleStatus(d?.quality),
  );
  if (data.length === 0 || unusableData.length > 0) {
    const invalid = unusableData.some((d) =>
      /INVALID|DISCONNECTED/i.test(`${d?.freshness ?? ""} ${d?.quality ?? ""}`),
    );
    const label = unusableData[0]
      ? `${unusableData[0].symbol ?? "?"}:${unusableData[0].timeframe ?? "?"}`
      : "no-data";
    hardBlocks.push(
      describeDataProblem(
        unusableData[0]?.reason ?? unusableData[0]?.stalenessWarning ?? undefined,
        `DATA_UNUSABLE:${label}`,
      ),
    );
    decision = downgrade(decision, invalid ? "BLOCKED" : "INSUFFICIENT_DATA");
    warnings.push("MARKET_DATA_NOT_USABLE");
  }

  const newsOutcome = news?.outcome ?? "INSUFFICIENT_DATA";
  const blackout = news?.blackoutStatus ?? "UNAVAILABLE";
  if (newsOutcome === "BLOCK" || blackout === "ACTIVE") {
    hardBlocks.push("NEWS_BLOCK");
    conflicts.push(...(news?.reasons ?? []).map((reason) => `NEWS:${reason.code}`));
    decision = downgrade(decision, "BLOCKED");
  } else if (
    newsOutcome === "INSUFFICIENT_DATA" ||
    blackout === "UNAVAILABLE" ||
    news?.dataStatus !== "AVAILABLE"
  ) {
    hardBlocks.push("NEWS_DATA_MISSING");
    decision = downgrade(
      decision,
      config?.treatMissingNewsAsBlock ? "BLOCKED" : "INSUFFICIENT_DATA",
    );
    warnings.push("NEWS_EXPOSURE_UNPROVEN");
  } else if (newsOutcome === "ALLOW_WITH_WARNING") {
    warnings.push("NEWS_WARNING");
  }

  const riskOutcome = risk?.outcome ?? "INSUFFICIENT_DATA";
  if (riskOutcome === "BLOCK") {
    hardBlocks.push("RISK_BLOCK");
    conflicts.push(...(risk?.violatedRules ?? []).map((rule) => `RISK:${rule.code}`));
    decision = downgrade(decision, "BLOCKED");
  } else if (riskOutcome === "INSUFFICIENT_DATA") {
    hardBlocks.push("RISK_DATA_MISSING");
    decision = downgrade(decision, "INSUFFICIENT_DATA");
  } else if (
    config?.requireRiskAllow &&
    riskOutcome !== "ALLOW" &&
    riskOutcome !== "ALLOW_WITH_WARNING"
  ) {
    hardBlocks.push("RISK_NOT_ALLOWED");
    decision = downgrade(decision, "WATCH");
  }
  if (riskOutcome === "ALLOW_WITH_WARNING") {
    warnings.push("RISK_WARNING");
    warnings.push(...(risk?.warnings ?? []).map((warning) => `RISK:${warning.code}`));
  }

  // 4) Strategy requirements, HTF alignment and structure confirmation are
  //    hard requirements of a candidate, not optional score bonuses.
  const requiredIds = new Set(input.strategyRequiredConditionIds ?? []);
  const conditionResults = Array.isArray(strategy?.conditionResults)
    ? strategy.conditionResults
    : [];
  const failed = conditionResults
    .filter((condition) => condition.required || requiredIds.has(condition.id))
    .filter((condition) => condition.result === "FAIL");
  const missingConditions = conditionResults
    .filter((condition) => condition.required || requiredIds.has(condition.id))
    .filter((condition) => condition.result === "NO_DATA");
  for (const id of requiredIds) {
    if (!conditionResults.some((condition) => condition.id === id))
      missingConditions.push({
        id,
        scope: "STRATEGY",
        result: "NO_DATA",
        text: `Required condition ${id} was not evaluated.`,
        required: true,
      });
  }
  if (failed.length > 0) {
    hardBlocks.push(`REQUIRED_STRATEGY_CONDITIONS_FAILED:${failed.map((c) => c.id).join(",")}`);
    conflicts.push(...failed.map((condition) => `STRATEGY:${condition.id}`));
    decision = downgrade(decision, "NO_TRADE");
  }
  if (missingConditions.length > 0) {
    missing.push(...missingConditions.map((condition) => `STRATEGY:${condition.id}`));
    hardBlocks.push(
      `REQUIRED_STRATEGY_CONDITIONS_MISSING:${missingConditions.map((c) => c.id).join(",")}`,
    );
    decision = downgrade(decision, "WATCH");
  }
  if (strategy && strategy.passed === false) {
    hardBlocks.push("STRATEGY_NOT_PASSED");
    decision = downgrade(decision, "NO_TRADE");
  }

  const htfSupportive = alignment.some(
    (item) =>
      (item.status === "SUPPORTIVE" || item.status === "CONFIRMED") && Boolean(item.timeframe),
  );
  if (config?.requireHtfAlignment && !htfSupportive) {
    missing.push("HTF_ALIGNMENT");
    hardBlocks.push("HTF_ALIGNMENT_REQUIRED");
    decision = downgrade(decision, "WATCH");
  }
  const structureConfirmed = counted.some(
    (item) => item.category === "STRUCTURE" && item.status === "PASS",
  );
  if (config?.requireStructureConfirmation && !structureConfirmed) {
    missing.push("STRUCTURE_CONFIRMATION");
    hardBlocks.push("STRUCTURE_CONFIRMATION_REQUIRED");
    decision = downgrade(decision, "WATCH");
  }

  // 5) Evidence conflicts/missing/warnings that do not block on their own.
  for (const item of counted) {
    if (item.status === "CONFLICT") conflicts.push(`${item.category}:${item.code}`);
    if (item.status === "MISSING" || item.status === "PENDING") {
      missing.push(`${item.category}:${item.code}`);
    }
  }
  for (const item of alignment) {
    if (item.status === "CONFLICT") conflicts.push(`ALIGNMENT:${item.timeframe}`);
    if (item.status === "WAITING" || item.status === "NOT_EVALUATED") {
      missing.push(`ALIGNMENT:${item.timeframe}`);
    }
  }
  if (unusableData.length === 0) {
    for (const status of data) {
      if (status.stalenessWarning) warnings.push(`DATA:${status.symbol}:${status.timeframe}`);
    }
  }
  if (newsOutcome === "ALLOW_WITH_WARNING") warnings.push("NEWS_WARNING");

  // 6) Score thresholds cannot create a candidate; they can only remove one.
  const minScore = Number.isFinite(config?.minScore) ? (config.minScore as number) : 0;
  if (score < minScore) {
    hardBlocks.push(`SCORE_BELOW_MINIMUM:${score}<${minScore}`);
    decision = downgrade(decision, score < (config?.weakScore ?? 40) ? "NO_TRADE" : "WATCH");
  } else if (decision === "TRADE_CANDIDATE" && warnings.length > 0) {
    decision = "TRADE_CANDIDATE_WITH_WARNINGS";
  }

  // A blocked/insufficient-data setup must never be presented as tradeable.
  if (decision === "BLOCKED" || decision === "INSUFFICIENT_DATA") {
    decision = downgrade(decision, decision);
  }

  let quality: ScannerQuality;
  if (data.length === 0 || unusableData.length > 0 || decision === "INSUFFICIENT_DATA") {
    quality = "INSUFFICIENT_DATA";
  } else if (decision === "BLOCKED" || score < (config?.weakScore ?? 40)) {
    quality = "INVALID";
  } else if (score >= (config?.excellentScore ?? 85)) {
    quality = "EXCELLENT";
  } else if (score >= (config?.strongScore ?? 75)) {
    quality = "STRONG";
  } else if (score >= (config?.moderateScore ?? 60)) {
    quality = "MODERATE";
  } else {
    quality = "WEAK";
  }

  return {
    score,
    quality,
    decision,
    components,
    conflicts: uniqueSorted(conflicts),
    missing: uniqueSorted(missing),
    hardBlocks: [...new Set(hardBlocks)],
    warnings: uniqueSorted(warnings),
    countedEvidenceCodes: uniqueSorted(counted.map((item) => item.code)),
    excludedDuplicateCodes: uniqueSorted(excludedDuplicateCodes),
  };
}

/** Exposed for tests/UI legends: the documented correlated-code groups. */
export function correlatedEvidenceGroups(): Record<string, string> {
  return { ...CORRELATED_GROUPS };
}

/** Exposed for callers that need the exact category iteration order. */
export function evidenceCategoryOrder(): ScannerEvidenceCategory[] {
  return [...SCANNER_EVIDENCE_CATEGORIES];
}
