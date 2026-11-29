import type {
  ScannerAlertDTO,
  ScannerCandidateDTO,
  ScannerCandidateDetail,
  ScannerJobDTO,
  ScannerWatchlistDTO,
} from "@/lib/scanner/types";

function toIso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    const d = new Date(value);
    return Number.isFinite(d.getTime()) ? d.toISOString() : null;
  }
  return null;
}

function toIsoRequired(value: unknown, fallback = new Date(0).toISOString()): string {
  return toIso(value) ?? fallback;
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  // Prisma Decimal
  if (value && typeof value === "object" && "toString" in value) {
    const n = Number((value as { toString(): string }).toString());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function asString(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (value && typeof value === "object" && "toString" in value) {
    const s = (value as { toString(): string }).toString();
    return s === "[object Object]" ? null : s;
  }
  return null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date)
  );
}

function sanitizeJson(value: unknown): unknown {
  if (value == null) return value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "bigint") return Number(value);
  if (Array.isArray(value)) return value.map(sanitizeJson);
  if (isPlainObject(value)) {
    // Prisma Decimal-like / numeric wrapper objects
    if (typeof (value as any).toString === "function") {
      const s = (value as any).toString();
      if (s !== "[object Object]") {
        const n = Number(s);
        const hasDecimalApi =
          "toFixed" in value || "toNumber" in value || "toDecimalPlaces" in value;
        if (hasDecimalApi || Number.isFinite(n)) {
          return Number.isFinite(n) ? s : s;
        }
      }
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = sanitizeJson(v);
    return out;
  }
  if (typeof value === "object") {
    const s = (value as { toString?: () => string }).toString?.();
    if (s && s !== "[object Object]") {
      const n = Number(s);
      if (Number.isFinite(n)) return s;
    }
  }
  return value;
}

function asDataStatus(value: unknown): ScannerCandidateDTO["dataStatus"] {
  return Array.isArray(value) ? (value as ScannerCandidateDTO["dataStatus"]) : [];
}

export function serializeWatchlist(row: any): ScannerWatchlistDTO {
  const instruments = Array.isArray(row?.instruments) ? row.instruments : [];
  return {
    id: String(row.id),
    name: String(row.name ?? ""),
    description: row.description == null ? null : String(row.description),
    enabled: Boolean(row.enabled),
    settings: asObject(row.settings),
    instruments: instruments.map((inst: any) => ({
      id: String(inst.id),
      symbol: String(inst.symbol ?? ""),
      pinned: Boolean(inst.pinned),
      enabled: Boolean(inst.enabled),
      position: Number.isFinite(inst.position) ? Number(inst.position) : 0,
      strategies: asStringArray(inst.strategies),
      timeframes: asStringArray(inst.timeframes),
    })),
    createdAt: toIsoRequired(row.createdAt),
    updatedAt: toIsoRequired(row.updatedAt),
  };
}

export function serializeJob(row: any): ScannerJobDTO {
  return {
    id: String(row.id),
    kind: String(row.kind ?? ""),
    status: String(row.status ?? "QUEUED") as ScannerJobDTO["status"],
    dedupeKey: String(row.dedupeKey ?? ""),
    requestedAt: toIsoRequired(row.requestedAt),
    startedAt: toIso(row.startedAt),
    finishedAt: toIso(row.finishedAt),
    lastError: row.lastError == null ? null : String(row.lastError),
    attempts: Number.isFinite(row.attempts) ? Number(row.attempts) : 0,
  };
}

export function serializeAlert(row: any): ScannerAlertDTO {
  const payload = asObject(row.payload);
  return {
    id: String(row.id),
    candidateId: row.candidateId == null ? null : String(row.candidateId),
    symbol: typeof payload.symbol === "string" ? payload.symbol : (row.candidate?.symbol ?? null),
    kind: String(row.kind ?? "") as ScannerAlertDTO["kind"],
    channel: String(row.channel ?? "IN_APP"),
    status: String(row.status ?? "PENDING"),
    payload,
    createdAt: toIsoRequired(row.createdAt),
    sentAt: toIso(row.sentAt),
  };
}

export function serializeCandidate(row: any): ScannerCandidateDTO {
  return {
    id: String(row.id),
    symbol: String(row.symbol ?? ""),
    direction: String(row.direction ?? "NEUTRAL") as ScannerCandidateDTO["direction"],
    strategyId: String(row.strategyId ?? ""),
    strategyVersion: String(row.strategyVersion ?? ""),
    timeframe: String(row.timeframe ?? ""),
    status: String(row.status ?? "DETECTED") as ScannerCandidateDTO["status"],
    score: Number.isFinite(row.score) ? Number(row.score) : 0,
    quality: String(row.quality ?? "INSUFFICIENT_DATA") as ScannerCandidateDTO["quality"],
    decision: String(row.decision ?? "INSUFFICIENT_DATA") as ScannerCandidateDTO["decision"],
    summary: String(row.summary ?? ""),
    riskStatus: row.riskStatus == null ? null : String(row.riskStatus),
    newsRisk: row.newsRisk == null ? null : String(row.newsRisk),
    session: row.session == null ? null : String(row.session),
    dataStatus: asDataStatus(row.dataStatus),
    entryZone:
      row.entryZone &&
      typeof row.entryZone === "object" &&
      row.entryZone.low != null &&
      row.entryZone.high != null
        ? { low: Number(row.entryZone.low), high: Number(row.entryZone.high) }
        : null,
    stopLoss: asString(row.stopLoss),
    takeProfits: Array.isArray(row.takeProfit)
      ? row.takeProfit.map((v: unknown) => asString(v) ?? String(v))
      : [],
    rr: asString(row.rr),
    pinned: Boolean(row.pinned),
    dismissed: Boolean(row.dismissed),
    reviewedAt: toIso(row.reviewedAt),
    lastEvaluatedAt: toIsoRequired(row.lastEvaluatedAt),
    expiresAt: toIso(row.expiresAt),
    concentrationGroup:
      typeof row.concentrationGroup === "string" ? row.concentrationGroup : "OTHER",
  };
}

export function serializeCandidateDetail(row: any): ScannerCandidateDetail {
  const base = serializeCandidate(row);
  const evidence = Array.isArray(row.evidence) ? row.evidence : [];
  const lifecycle = Array.isArray(row.lifecycleEvents) ? row.lifecycleEvents : [];
  const evaluations = Array.isArray(row.evaluations) ? row.evaluations : [];
  const latestEval = evaluations[0];
  return {
    ...base,
    evidence: evidence.map((e: any) => ({
      category: String(e.category) as any,
      code: String(e.code ?? ""),
      label: String(e.label ?? ""),
      status: String(e.status) as any,
      detail: e.detail == null ? undefined : String(e.detail),
      weight: asNumber(e.weight) ?? undefined,
      source: String(e.source ?? ""),
      timeframe: e.timeframe == null ? undefined : String(e.timeframe),
      observedAt: toIsoRequired(e.observedAt),
      level: asNumber(e.level) ?? undefined,
      timestamp: e.timestampMs == null ? undefined : Number(e.timestampMs),
      required: Boolean(e.required),
    })),
    alignment: Array.isArray(latestEval?.alignment)
      ? (sanitizeJson(latestEval.alignment) as any[])
      : [],
    plan: latestEval?.strategyResult?.plan
      ? (sanitizeJson(latestEval.strategyResult.plan) as any)
      : null,
    lifecycle: lifecycle.map((e: any) => ({
      fromStatus: String(e.fromStatus ?? ""),
      toStatus: String(e.toStatus ?? ""),
      reason: String(e.reason ?? ""),
      createdAt: toIsoRequired(e.createdAt),
    })),
    evaluations: evaluations.map((ev: any) => ({
      id: String(ev.id),
      evaluatedAt: toIsoRequired(ev.evaluatedAt),
      score: Number(ev.score ?? 0),
      quality: String(ev.quality ?? ""),
      decision: String(ev.decision ?? ""),
      strategyResult: sanitizeJson(asObject(ev.strategyResult)) as any,
      newsResult: sanitizeJson(asObject(ev.newsResult)) as any,
      riskResult: sanitizeJson(asObject(ev.riskResult)) as any,
    })),
    outcome: row.outcome
      ? {
          kind: String(row.outcome.kind ?? ""),
          result: row.outcome.result == null ? null : String(row.outcome.result),
          pnl: asString(row.outcome.pnl),
          note: row.outcome.note == null ? null : String(row.outcome.note),
        }
      : null,
  };
}
