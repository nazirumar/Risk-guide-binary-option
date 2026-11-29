import { db } from "@/lib/db";
import { DEFAULT_SCANNER_TIMEFRAMES, SCANNER_CONFIG_LIMITS } from "@/lib/scanner/defaults";
import { concentrationGroup, sessionAllowed, sessionAt } from "@/lib/scanner/filters";
import { normalizeTimeframes } from "@/lib/scanner/filters";
import { candidateDedupeKey, evaluationDedupeKey, setupIdentityOf } from "@/lib/scanner/identity";
import { decideLifecycle, expiryFor, isExpired } from "@/lib/scanner/lifecycle";
import { buildTradePlan } from "@/lib/scanner/plan";
import { scoreEvaluation } from "@/lib/scanner/scoring";
import { timeframeMinutes, type Timeframe } from "@/lib/market-data/timeframes";
import { assessDataQuality, DEFAULT_PROFILES, SETUP_ENGINE_VERSION } from "@/lib/setup-intel";
import type { SetupEvaluationInput } from "@/lib/setup-intel";
import type { StrategyDefinitionDoc } from "@/lib/strategy-builder/types";
import { evaluateNewsRiskForInstrument } from "@/server/lib/calendar/service";
import type {
  ScannerDataStatus,
  ScannerDirection,
  ScannerEvaluationInput,
  ScannerEvidence,
  ScannerNewsResult,
  ScannerRiskResult,
  ScannerStrategyResult,
  ScannerTimeframeAlignment,
} from "@/lib/scanner/types";
import { maybeCreateScannerAlert } from "./alerts";
import {
  getOrCreateScannerConfig,
  scoringConfigFromRecord,
  type ScannerConfigRecord,
} from "./config";
import { loadScannerMarketData } from "./market";
import { SCANNER_ENGINE_VERSION } from "./read";
import { analyzeScannerResearch } from "./research";
import { evaluateScannerRisk } from "./risk";
import {
  evaluateStrategyAt,
  resolveStrategyDefinition,
  toCompletedBacktestCandles,
} from "./strategy";

/**
 * Phase 17 — evaluation orchestration.
 *
 * Hard rules: completed candles only, explicit endIndex everywhere, no live
 * provider in the web path, no fabricated levels, no fabricated risk ALLOW,
 * and every persisted candidate is scoped to the owning user.
 */

function toIso(d: Date): string {
  return d.toISOString();
}

function asDecision(value: unknown): ScannerNewsResult["outcome"] {
  const v = String(value ?? "INSUFFICIENT_DATA").toUpperCase();
  if (v === "ALLOW" || v === "ALLOW_WITH_WARNING" || v === "BLOCK" || v === "INSUFFICIENT_DATA")
    return v;
  if (v.includes("BLOCK")) return "BLOCK";
  if (v.includes("WARN")) return "ALLOW_WITH_WARNING";
  if (v === "OK") return "ALLOW";
  return "INSUFFICIENT_DATA";
}

function normalizeNews(context: any): ScannerNewsResult {
  const decision = context?.decision ?? context;
  const outcome = asDecision(decision?.outcome ?? decision?.status ?? decision?.decision);
  return {
    outcome,
    blackoutStatus: String(
      decision?.blackoutStatus ?? "UNAVAILABLE",
    ) as ScannerNewsResult["blackoutStatus"],
    reasons: Array.isArray(decision?.reasons)
      ? decision.reasons.map((r: any) => ({
          code: String(r.code ?? "NEWS"),
          message: String(r.message ?? r.reason ?? "News reason"),
          eventName: r.eventName == null ? undefined : String(r.eventName),
          minutesDelta: typeof r.minutesDelta === "number" ? r.minutesDelta : undefined,
        }))
      : [],
    relevantEvents: Array.isArray(decision?.relevantEvents)
      ? decision.relevantEvents.map((e: any) => ({
          eventName: String(e.eventName ?? e.name ?? "Event"),
          currency: String(e.currency ?? ""),
          impact: String(e.impact ?? ""),
          scheduledAt: String(e.scheduledAt ?? e.time ?? ""),
        }))
      : [],
    dataStatus:
      decision?.dataFreshness?.available === false
        ? "UNAVAILABLE"
        : decision?.dataFreshness?.stale
          ? "STALE"
          : "AVAILABLE",
  };
}

function pipSizeFor(symbol: string): number {
  const s = symbol.toUpperCase();
  if (s.includes("JPY")) return 0.01;
  if (s.startsWith("XAU") || s.startsWith("XAG")) return 0.1;
  return 0.0001;
}

function cloneDefinition(definition: StrategyDefinitionDoc): StrategyDefinitionDoc {
  return JSON.parse(JSON.stringify(definition)) as StrategyDefinitionDoc;
}

function directionScore(result: ScannerStrategyResult & { entryEval?: any }): number {
  return (
    (result.passed ? 1000 : 0) +
    result.requiredConditionsPassed * 10 -
    result.requiredConditionsFailed * 10 +
    (result.entryEval?.waiting ? 1 : 0)
  );
}

function evaluateDirection(
  definition: StrategyDefinitionDoc,
  direction: "LONG" | "SHORT",
  args: Parameters<typeof evaluateStrategyAt>[0],
): ReturnType<typeof evaluateStrategyAt> {
  const directional = cloneDefinition(definition);
  directional.entryAction.direction = direction;
  return evaluateStrategyAt({ ...args, definition: directional });
}

function strategyWithContext(
  definition: StrategyDefinitionDoc,
  direction: "LONG" | "SHORT",
  args: Parameters<typeof evaluateStrategyAt>[0],
  news: ScannerNewsResult,
  risk: ScannerRiskResult,
): ReturnType<typeof evaluateStrategyAt> {
  const events = news.relevantEvents
    .map((event) => ({
      time: Date.parse(event.scheduledAt),
      impact: event.impact,
      currencies: [event.currency],
    }))
    .filter((event) => Number.isFinite(event.time));
  return evaluateDirection(definition, direction, {
    ...args,
    news: { available: news.dataStatus === "AVAILABLE", events },
    risk: {
      allowed: risk.outcome === "ALLOW" || risk.outcome === "ALLOW_WITH_WARNING",
      reason: risk.reasonCodes.join(","),
    },
  });
}

function setupQualityEvidence(args: {
  userId: string;
  symbol: string;
  direction: ScannerDirection;
  plan: ReturnType<typeof buildTradePlan>;
  newestCandleAt: string | null;
  now: Date;
  regime: string;
}): ScannerEvidence[] {
  const { plan, direction } = args;
  if (
    direction === "NEUTRAL" ||
    !plan?.entryZone ||
    plan.stopLoss == null ||
    plan.takeProfits.length === 0
  ) {
    return [
      {
        category: "DATA",
        code: "SETUP_INTEL_INCOMPLETE_GEOMETRY",
        label: "Setup intelligence data-quality check skipped",
        status: "MISSING",
        detail:
          "Complete entry/stop/target geometry is required for the setup-intelligence provenance check.",
        source: `setup-intel:${SETUP_ENGINE_VERSION}`,
        observedAt: toIso(args.now),
        required: false,
      },
    ];
  }
  const capturedAt = args.newestCandleAt ?? toIso(args.now);
  const provenance = { source: "HISTORICAL" as const, capturedAt, mode: "cached" as const };
  const input: SetupEvaluationInput = {
    symbol: args.symbol,
    direction,
    entryPrice: String((plan.entryZone.low + plan.entryZone.high) / 2),
    stopLossPrice: String(plan.stopLoss),
    targetPrices: plan.takeProfits.map(String),
    plannedEntryTime: capturedAt,
    timeframe: "ENTRY",
    marketContext: {
      regime:
        args.regime === "TREND_UP"
          ? "TREND"
          : args.regime === "TREND_DOWN"
            ? "TREND"
            : args.regime === "UNDEFINED"
              ? "UNKNOWN"
              : "RANGE",
      provenance,
    },
    volatility: { provenance },
  };
  const report = assessDataQuality(input, args.now);
  const status = report.status === "STALE" || report.status === "INSUFFICIENT" ? "FAIL" : "PASS";
  return [
    {
      category: "DATA",
      code: `SETUP_INTEL_${report.status}`,
      label: `Setup intelligence data quality: ${report.status}`,
      status,
      detail: `${report.explanation} Profiles: ${DEFAULT_PROFILES.map((p) => p.name).join(",")}.`,
      source: `setup-intel:${SETUP_ENGINE_VERSION}`,
      observedAt: toIso(args.now),
      required: false,
    },
  ];
}

export async function evaluateScannerInstrument(args: {
  userId: string;
  watchlistId?: string | null;
  symbol: string;
  profile: string;
  strategyId?: string | null;
  timeframes?: string[];
  timezone?: string;
  now: Date;
}) {
  const config = await getOrCreateScannerConfig(args.userId);
  const scoringConfig = scoringConfigFromRecord(config);
  const timeframeInput = normalizeForScan(args.timeframes ?? config.timeframes);
  const strategyDef = await resolveStrategyDefinition({
    userId: args.userId,
    profile: args.profile,
    strategyId: args.strategyId,
  });
  if (!strategyDef) {
    return { ok: false as const, error: "No owned strategy definition resolved" };
  }

  const timeframes = timeframeInput as Timeframe[];
  const entryTf = timeframes[0];
  const htfTf = [...timeframes].sort((a, b) => timeframeMinutes(b) - timeframeMinutes(a))[0];
  const market = await loadScannerMarketData({ symbol: args.symbol, timeframes, now: args.now });
  const entry = market.byTimeframe[entryTf];
  const candles = toCompletedBacktestCandles(entry?.candles ?? []);
  const endIndex = Math.max(-1, candles.length - 1);
  const analysisTime = candles[endIndex]?.time ?? args.now.getTime();
  const htf = market.byTimeframe[htfTf];
  const htfCandles = toCompletedBacktestCandles(
    (htf?.candles ?? []).filter((c) => c.time.getTime() <= analysisTime),
  );

  const baseEvalArgs = {
    definition: strategyDef.definition,
    strategyId: strategyDef.id,
    strategyVersion: strategyDef.version,
    profile: args.profile.toUpperCase(),
    candles,
    endIndex,
    htfCandles,
    pipSize: pipSizeFor(args.symbol),
  };
  const longEval = evaluateDirection(strategyDef.definition, "LONG", baseEvalArgs);
  const shortEval = evaluateDirection(strategyDef.definition, "SHORT", baseEvalArgs);
  const chosen = directionScore(longEval) >= directionScore(shortEval) ? longEval : shortEval;
  const direction: ScannerDirection = chosen.passed
    ? chosen === longEval
      ? "LONG"
      : "SHORT"
    : "NEUTRAL";
  const evaluatedDirection: "LONG" | "SHORT" = chosen === longEval ? "LONG" : "SHORT";

  const researchDirection: ScannerDirection =
    direction === "NEUTRAL" ? evaluatedDirection : direction;
  const research = analyzeScannerResearch({
    symbol: args.symbol,
    timeframe: entryTf,
    candles,
    endIndex,
    pipSize: baseEvalArgs.pipSize,
    direction: researchDirection,
    observedAt: toIso(new Date(analysisTime)),
  });
  const htfResearch = analyzeScannerResearch({
    symbol: args.symbol,
    timeframe: htfTf,
    candles: htfCandles,
    endIndex: Math.max(-1, htfCandles.length - 1),
    pipSize: baseEvalArgs.pipSize,
    direction: researchDirection,
    observedAt: toIso(new Date(analysisTime)),
  });

  const plan = buildTradePlan({
    direction: researchDirection,
    entryZone: research.levels.entryZone,
    stopLoss: research.levels.stopLoss,
    takeProfits: research.levels.takeProfits,
    assumptions: [
      "All levels come from as-of structure/FVG/liquidity engines; no price is invented.",
      "Entry requires a confirming completed-candle close; no market order is assumed.",
      "No position size is produced — this is research only, not an order ticket.",
    ],
  });

  let news: ScannerNewsResult;
  try {
    news = normalizeNews(
      await evaluateNewsRiskForInstrument(args.userId, args.symbol, new Date(analysisTime)),
    );
  } catch (e) {
    news = {
      outcome: "INSUFFICIENT_DATA",
      blackoutStatus: "UNAVAILABLE",
      reasons: [
        {
          code: "NEWS_EVAL_FAILED",
          message: e instanceof Error ? e.message : "News evaluation failed",
        },
      ],
      relevantEvents: [],
      dataStatus: "UNAVAILABLE",
    };
  }

  const entryPrice =
    plan?.entryZone != null
      ? (plan.entryZone.low + plan.entryZone.high) / 2
      : (candles[endIndex]?.close ?? null);
  const risk = await evaluateScannerRisk({
    userId: args.userId,
    symbol: args.symbol,
    direction: researchDirection,
    entryPrice,
    stopLoss: plan?.stopLoss ?? null,
    volumeLots: null,
    now: args.now,
  });

  // Second pass supplies the authoritative news/risk gate results to the SAME
  // strategy-builder engine. Missing data stays NO_DATA — it is never assumed.
  const strategy = strategyWithContext(
    strategyDef.definition,
    evaluatedDirection,
    baseEvalArgs,
    news,
    risk,
  );
  const passedDirection: ScannerDirection = strategy.passed
    ? evaluatedDirection === "LONG"
      ? "LONG"
      : "SHORT"
    : direction;

  const session = sessionAt(new Date(analysisTime), args.timezone ?? "UTC");
  const setupQuality = setupQualityEvidence({
    userId: args.userId,
    symbol: args.symbol,
    direction: passedDirection,
    plan,
    newestCandleAt: market.statuses.find((s) => s.timeframe === entryTf)?.newestCandleAt ?? null,
    now: args.now,
    regime: research.regime,
  });

  const evidence: ScannerEvidence[] = [
    ...research.evidence,
    ...setupQuality,
    ...market.statuses.map((d) => ({
      category: "DATA" as const,
      code: d.usable ? "DATA_USABLE" : "DATA_UNUSABLE",
      label: `${d.timeframe} data ${d.usable ? "usable" : "unusable"}`,
      status: d.usable
        ? ("PASS" as const)
        : d.freshness === "STALE"
          ? ("FAIL" as const)
          : ("MISSING" as const),
      detail: d.reason ?? d.stalenessWarning ?? undefined,
      source: `market-data:${d.provider}`,
      timeframe: d.timeframe,
      observedAt: d.newestCandleAt ?? toIso(new Date(analysisTime)),
      required: true,
    })),
    ...strategy.conditionResults.map((cond) => ({
      category: (/HTF|BIAS/i.test(cond.id)
        ? "HTF_BIAS"
        : /SWEEP|LIQUIDITY|EQH|EQL/i.test(cond.id)
          ? "LIQUIDITY"
          : /FVG|OB|ORDER_BLOCK|RETEST|MITIGATION/i.test(cond.id)
            ? "ENTRY"
            : /STRUCTURE|MSS|BOS|HH|HL/i.test(cond.id)
              ? "STRUCTURE"
              : "STRATEGY") as ScannerEvidence["category"],
      code: cond.id,
      label: cond.text,
      status:
        cond.result === "PASS"
          ? ("PASS" as const)
          : cond.result === "FAIL"
            ? ("FAIL" as const)
            : ("MISSING" as const),
      source: "strategy-builder",
      observedAt: toIso(new Date(analysisTime)),
      required: cond.required,
    })),
    {
      category: "SESSION" as const,
      code: `SESSION_${session}`,
      label: `Session ${session} ${sessionAllowed(session, config.sessionFilters) ? "allowed" : "filtered out"}`,
      status: sessionAllowed(session, config.sessionFilters)
        ? ("PASS" as const)
        : ("FAIL" as const),
      source: "scanner:filters",
      observedAt: toIso(new Date(analysisTime)),
      required: false,
    },
    {
      category: "NEWS" as const,
      code:
        news.outcome === "ALLOW"
          ? "NEWS_CLEAR"
          : news.outcome === "BLOCK"
            ? "NEWS_BLOCK"
            : "NEWS_MISSING",
      label: `News ${news.outcome}`,
      status:
        news.outcome === "ALLOW"
          ? ("PASS" as const)
          : news.outcome === "BLOCK"
            ? ("FAIL" as const)
            : ("MISSING" as const),
      detail: news.reasons[0]?.message ?? `${news.blackoutStatus} / ${news.dataStatus}`,
      source: "calendar",
      observedAt: toIso(new Date(analysisTime)),
      required: true,
    },
    {
      category: "RISK" as const,
      code:
        risk.outcome === "ALLOW"
          ? "RISK_ALLOW"
          : risk.outcome === "BLOCK"
            ? "RISK_BLOCK"
            : "RISK_INSUFFICIENT",
      label: `Risk ${risk.outcome}`,
      status:
        risk.outcome === "ALLOW"
          ? ("PASS" as const)
          : risk.outcome === "BLOCK"
            ? ("FAIL" as const)
            : ("MISSING" as const),
      detail:
        risk.violatedRules[0]?.message ?? risk.warnings[0]?.message ?? risk.assumptions.join(" "),
      source: "forex-risk-engine",
      observedAt: toIso(new Date(analysisTime)),
      required: true,
    },
    {
      category: "RR" as const,
      code: plan?.rr != null ? "RR_COMPUTED" : "RR_UNAVAILABLE",
      label: plan?.rr != null ? `Reward:risk ${plan.rr}` : "Reward:risk unavailable",
      status: plan?.rr != null ? ("PASS" as const) : ("MISSING" as const),
      detail: plan?.entryTrigger ?? plan?.assumptions.join(" "),
      source: "scanner:plan",
      observedAt: toIso(new Date(analysisTime)),
      required: false,
    },
  ].slice(0, 80);

  const htfAligned = htfResearch.evidence.some(
    (e) => (e.category === "STRUCTURE" || e.category === "HTF_BIAS") && e.status === "PASS",
  );
  const htfConflicting = htfResearch.evidence.some(
    (e) => (e.category === "STRUCTURE" || e.category === "HTF_BIAS") && e.status === "CONFLICT",
  );
  const alignment: ScannerTimeframeAlignment[] = timeframes.map((tf) => {
    if (tf === htfTf) {
      return {
        timeframe: tf,
        analysis: "HTF context",
        status: htfAligned ? "SUPPORTIVE" : htfConflicting ? "CONFLICT" : "WAITING",
        detail: htfResearch.evidence.find((e) => e.status === "PASS" || e.status === "CONFLICT")
          ?.detail,
      };
    }
    const usable = market.byTimeframe[tf]?.status.usable === true;
    return {
      timeframe: tf,
      analysis: "Entry/context",
      status: usable ? "CONFIRMED" : "NOT_EVALUATED",
      detail: market.byTimeframe[tf]?.status.reason,
    };
  });

  const setupIdentity = {
    userId: args.userId,
    symbol: args.symbol,
    strategyId: strategyDef.id,
    strategyVersion: strategyDef.version,
    direction: passedDirection,
    timeframe: entryTf,
    setupKind: args.profile.toUpperCase(),
    anchorTime: analysisTime,
  };

  const evaluationInput: ScannerEvaluationInput = {
    symbol: args.symbol,
    evaluatedAt: toIso(new Date(analysisTime)),
    timezone: args.timezone ?? "UTC",
    session,
    timeframes,
    strategy,
    data: market.statuses,
    evidence,
    alignment,
    news,
    risk,
    plan,
    config: scoringConfig,
    identity: setupIdentity,
    strategyRequiredConditionIds: strategy.conditionResults
      .filter((c) => c.required)
      .map((c) => c.id),
  };

  const scored = scoreEvaluation(evaluationInput);
  const existing = await db.scannerCandidate.findFirst({
    where: { userId: args.userId, dedupeKey: candidateDedupeKey(setupIdentity) },
  });
  const dataStatus = market.statuses.some((s) => !s.usable) ? "STALE" : "USABLE";
  const lifecycle = decideLifecycle({
    decision: scored.decision,
    quality: scored.quality,
    riskStatus: risk.outcome,
    newsStatus: news.outcome,
    dataStatus,
    confirmationPending: !strategy.passed || plan == null,
    pinned: Boolean(existing?.pinned),
    dismissed: Boolean(existing?.dismissed),
    expired: existing ? isExpired(existing, args.now) : false,
    invalidated:
      strategy.conditionResults.some((c) => c.required && c.result === "FAIL") ||
      risk.outcome === "BLOCK" ||
      news.outcome === "BLOCK",
    now: args.now,
  });

  const dedupeKey = candidateDedupeKey(setupIdentity);
  const evalDedupeKey = evaluationDedupeKey(evaluationInput);
  const expiresAt = expiryFor(timeframes, new Date(analysisTime));
  const group = concentrationGroup(args.symbol);
  const summary = `${args.symbol} ${passedDirection} ${scored.decision} (${Math.round(scored.score)}). ${lifecycle.reason}`;

  const candidate = await db.scannerCandidate.upsert({
    where: { dedupeKey },
    create: {
      userId: args.userId,
      watchlistId: args.watchlistId ?? null,
      symbol: args.symbol,
      direction: passedDirection,
      strategyId: strategy.strategyId,
      strategyVersion: strategy.strategyVersion,
      timeframe: entryTf,
      htfBias: htfAligned ? "SUPPORTIVE" : htfConflicting ? "CONFLICTED" : "UNKNOWN",
      setupIdentity: setupIdentityOf(setupIdentity),
      dedupeKey,
      status: lifecycle.status,
      score: Math.round(scored.score),
      quality: scored.quality,
      decision: scored.decision,
      entryZone: plan?.entryZone as any,
      stopLoss: plan?.stopLoss != null ? String(plan.stopLoss) : null,
      takeProfit: (plan?.takeProfits ?? []).map(String) as any,
      rr: plan?.rr != null ? String(plan.rr) : null,
      session,
      newsRisk: news.outcome,
      riskStatus: risk.outcome,
      dataStatus: market.statuses as any,
      summary,
      lastEvaluatedAt: new Date(analysisTime),
      expiresAt,
    },
    update: {
      watchlistId: args.watchlistId ?? existing?.watchlistId ?? null,
      direction: passedDirection,
      strategyId: strategy.strategyId,
      strategyVersion: strategy.strategyVersion,
      timeframe: entryTf,
      htfBias: htfAligned ? "SUPPORTIVE" : htfConflicting ? "CONFLICTED" : "UNKNOWN",
      status: lifecycle.status,
      score: Math.round(scored.score),
      quality: scored.quality,
      decision: scored.decision,
      entryZone: plan?.entryZone as any,
      stopLoss: plan?.stopLoss != null ? String(plan.stopLoss) : null,
      takeProfit: (plan?.takeProfits ?? []).map(String) as any,
      rr: plan?.rr != null ? String(plan.rr) : null,
      session,
      newsRisk: news.outcome,
      riskStatus: risk.outcome,
      dataStatus: market.statuses as any,
      summary,
      lastEvaluatedAt: new Date(analysisTime),
      expiresAt,
    },
  });

  const existingEval = await db.scannerEvaluation.findFirst({
    where: { userId: args.userId, dedupeKey: evalDedupeKey },
  });
  if (!existingEval) {
    await db.scannerEvaluation.create({
      data: {
        userId: args.userId,
        candidateId: candidate.id,
        watchlistId: args.watchlistId ?? null,
        symbol: args.symbol,
        strategyId: strategy.strategyId,
        strategyVersion: strategy.strategyVersion,
        timeframes: timeframes as any,
        dedupeKey: evalDedupeKey,
        evaluatedAt: new Date(analysisTime),
        dataStatus: market.statuses as any,
        evidence: evidence as any,
        alignment: alignment as any,
        score: Math.round(scored.score),
        quality: scored.quality,
        decision: scored.decision,
        newsResult: news as any,
        riskResult: risk as any,
        strategyResult: { ...strategy, bundle: undefined, entryEval: undefined } as any,
        configSnapshot: {
          ...scoringConfig,
          engineVersion: SCANNER_ENGINE_VERSION,
          setupIntelEngineVersion: SETUP_ENGINE_VERSION,
          setupProfileCount: DEFAULT_PROFILES.length,
          concentrationGroup: group,
        } as any,
      },
    });
  }

  await db.scannerCandidateEvidence.deleteMany({ where: { candidateId: candidate.id } });
  if (evidence.length > 0) {
    await db.scannerCandidateEvidence.createMany({
      data: evidence.map((e) => ({
        candidateId: candidate.id,
        category: e.category,
        code: e.code,
        label: e.label,
        status: e.status,
        detail: e.detail ?? null,
        weight: e.weight ?? null,
        source: e.source,
        timeframe: e.timeframe ?? null,
        observedAt: new Date(e.observedAt),
        level: e.level ?? null,
        timestampMs: e.timestamp != null ? BigInt(Math.floor(e.timestamp)) : null,
        required: Boolean(e.required),
      })),
    });
  }

  if (!existing || existing.status !== lifecycle.status) {
    await db.scannerCandidateLifecycleEvent.create({
      data: {
        candidateId: candidate.id,
        fromStatus: existing?.status ?? "NONE",
        toStatus: lifecycle.status,
        reason: lifecycle.reason,
      },
    });
  }

  await maybeCreateScannerAlert({
    userId: args.userId,
    candidateId: candidate.id,
    candidateDedupeKey: dedupeKey,
    symbol: args.symbol,
    decision: scored.decision,
    status: lifecycle.status,
    score: scored.score,
    riskOutcome: risk.outcome,
    config: config as unknown as Record<string, unknown>,
    now: args.now,
  });

  return {
    ok: true as const,
    candidateId: candidate.id,
    decision: scored.decision,
    status: lifecycle.status,
    score: scored.score,
  };
}

/**
 * Bounded orchestration entry point used by API requests and the cron worker.
 * Every watchlist/instrument lookup is scoped by userId and only enabled rows
 * are evaluated. Nothing here places an order or bypasses risk/news gates.
 */
export async function runScannerEvaluation(args: {
  userId: string;
  watchlistId?: string | null;
  symbol?: string | null;
  profile?: string | null;
  strategyId?: string | null;
  now?: Date;
}): Promise<{ ok: boolean; evaluated: number; errors: string[]; disabled?: boolean }> {
  const config = await getOrCreateScannerConfig(args.userId);
  if (!config.enabled) {
    return { ok: false, evaluated: 0, errors: ["Scanner is disabled."], disabled: true };
  }
  const now = args.now ?? new Date();
  const profiles = args.profile
    ? [args.profile.toUpperCase()]
    : config.strategyProfiles.length > 0
      ? config.strategyProfiles.map((p) => p.toUpperCase())
      : ["ICT"];

  type Target = {
    symbol: string;
    watchlistId: string | null;
    timeframes?: string[];
    strategyId?: string | null;
    profile?: string;
  };
  const targets: Target[] = [];

  if (args.symbol) {
    targets.push({
      symbol: args.symbol,
      watchlistId: args.watchlistId ?? null,
      strategyId: args.strategyId ?? null,
    });
  } else {
    const watchlists = await db.scannerWatchlist.findMany({
      where: {
        userId: args.userId,
        enabled: true,
        ...(args.watchlistId ? { id: args.watchlistId } : {}),
      },
      include: {
        instruments: {
          where: { enabled: true },
          orderBy: [{ pinned: "desc" }, { position: "asc" }],
        },
      },
      take: args.watchlistId ? 1 : 20,
    });
    if (args.watchlistId && watchlists.length === 0) {
      return { ok: false, evaluated: 0, errors: ["Watchlist not found."] };
    }
    for (const watchlist of watchlists) {
      const settings = (watchlist.settings ?? {}) as Record<string, unknown>;
      const settingsTimeframes = normalizeTimeframes(
        Array.isArray(settings.timeframes)
          ? settings.timeframes.filter((v): v is string => typeof v === "string")
          : [],
      );
      for (const instrument of watchlist.instruments) {
        const assigned = Array.isArray(instrument.strategies)
          ? instrument.strategies.filter((v): v is string => typeof v === "string")
          : [];
        const instrumentTimeframes = normalizeTimeframes(
          Array.isArray(instrument.timeframes)
            ? instrument.timeframes.filter((v): v is string => typeof v === "string")
            : [],
        );
        targets.push({
          symbol: instrument.symbol,
          watchlistId: watchlist.id,
          timeframes:
            instrumentTimeframes.length > 0
              ? instrumentTimeframes
              : settingsTimeframes.length > 0
                ? settingsTimeframes
                : undefined,
          strategyId: assigned.find((v) => v.startsWith("cls") || v.startsWith("bstr")) ?? null,
          profile: assigned.find((v) => !v.startsWith("cls") && !v.startsWith("bstr")) ?? undefined,
        });
      }
    }
  }

  // Resource cap: this is decision support, never an unbounded fan-out.
  const bounded = targets.slice(0, SCANNER_CONFIG_LIMITS.maxInstrumentsPerWatchlist * 2);
  let evaluated = 0;
  const errors: string[] = [];
  for (const target of bounded) {
    const targetProfiles = target.profile ? [target.profile.toUpperCase()] : profiles;
    for (const profile of targetProfiles.slice(
      0,
      SCANNER_CONFIG_LIMITS.maxStrategiesPerInstrument,
    )) {
      try {
        const result = await evaluateScannerInstrument({
          userId: args.userId,
          watchlistId: target.watchlistId,
          symbol: target.symbol,
          profile,
          strategyId:
            profile === "CUSTOM" ? (target.strategyId ?? args.strategyId) : args.strategyId,
          timeframes: target.timeframes,
          now,
        });
        if (result.ok) evaluated += 1;
        else errors.push(`${target.symbol}: ${result.error}`);
      } catch (e) {
        errors.push(`${target.symbol}: ${e instanceof Error ? e.message : "evaluation failed"}`);
      }
    }
  }

  return { ok: errors.length === 0, evaluated, errors: errors.slice(0, 20) };
}

function normalizeForScan(input: unknown): string[] {
  const values = Array.isArray(input)
    ? input.filter((v): v is string => typeof v === "string")
    : [];
  const normalized = normalizeTimeframes(values);
  return normalized.length > 0 ? normalized : [...DEFAULT_SCANNER_TIMEFRAMES];
}

// Kept as a named import target for callers/tests that need the config type.
export type ScannerEvaluationConfig = ScannerConfigRecord;
