/**
 * Phase 18M — allowlisted Copilot tool executor.
 *
 * The model never names or calls these tools directly. A deterministic planner
 * selects task-appropriate names; this module validates every argument, checks
 * the caller's permission set, enforces a wall-clock timeout, reads only
 * first-party data, redacts output, emits evidence, and audits every attempt.
 *
 * There is deliberately no SQL, shell, Python, arbitrary-fetch, broker, or
 * state-mutating tool here.
 */
import { getAIProvider } from "@/lib/ai/provider";
import { COPILOT_MAX_UPLOAD_BYTES, COPILOT_SYSTEM_PROMPT } from "@/lib/ai-copilot/constants";
import type {
  AIEvidence,
  CopilotSettingsDTO,
  ToolPermission,
  ToolRequest,
  ToolResult,
} from "@/lib/ai-copilot/contracts";
import { createEvidence, unknownEvidence } from "@/lib/ai-copilot/evidence";
import { searchCopilotKnowledge } from "@/lib/ai-copilot/knowledge";
import { redactSecrets, wrapUntrusted } from "@/lib/ai-copilot/security";
import {
  getToolDefinition,
  serializeToolOutput,
  toolRequiresPermission,
} from "@/lib/ai-copilot/tools/registry";
import { parseSetupProposal } from "@/lib/ai-copilot/setup-proposal";
import { estimateTokens } from "@/lib/ai-copilot/tokens";
import { parseToolArgs, type CopilotToolName } from "@/lib/ai-copilot/validation";
import { db } from "@/lib/db";
import { loadServiceOptions, MarketDataService } from "@/lib/market-data/service";
import { analyzeLiquidity, detectFvgs, detectOrderBlocks, analyzeStructure } from "@/lib/research";
import type { Candle as ResearchCandle } from "@/lib/research/types";
import { loadCompletedCandles } from "@/server/lib/scanner/market";
import { buildMarketSnapshot } from "@/server/lib/market-snapshot";
import { evaluateNewsRiskForInstrument } from "@/server/lib/calendar/service";
import { evaluateForexTradeRisk, getForexRiskOverview } from "@/server/lib/risk/forex-engine";
import { summarizePerformance, type AnalyticsTrade } from "@/lib/journal/analytics";
import { getScannerCandidate, getScannerDashboard } from "@/server/lib/scanner/read";
import { listCopilotMemories } from "./persistence";
import { getCopilotAttachment } from "./persistence";
import { asJsonInput, toJsonValue } from "./serialize";
import { providerCallsAllowed } from "./settings";
import { recordCopilotUsage } from "./usage";

type ToolOutcome = {
  data: unknown;
  evidence: AIEvidence[];
  freshness?: string;
};

type ToolContext = {
  userId: string;
  settings: CopilotSettingsDTO;
  signal?: AbortSignal;
};

function normalizeSymbol(raw: string): string {
  return raw.replace(/[\s/\-_.]/g, "").toUpperCase();
}

function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function evidenceFromData(input: {
  kind: string;
  explanation: string;
  value?: string | null;
  instrument?: string | null;
  timeframe?: string | null;
  timestamp?: string | null;
  provider?: string | null;
  freshness?: string | null;
  href?: string | null;
  status?: AIEvidence["status"];
}): AIEvidence {
  return createEvidence({
    status: input.status ?? "FACT",
    source: "RiskGuard",
    kind: input.kind,
    instrument: input.instrument ?? null,
    timeframe: input.timeframe ?? null,
    timestamp: input.timestamp ?? null,
    provider: input.provider ?? null,
    freshness: input.freshness ?? null,
    value: input.value ?? null,
    explanation: input.explanation,
    href: input.href ?? null,
  });
}

function toResearchCandles(
  candles: { time: Date; open: number; high: number; low: number; close: number }[],
): ResearchCandle[] {
  return candles.map((candle) => ({
    time: candle.time.getTime(),
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
  }));
}

function withTimeout<T>(timeoutMs: number, work: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Tool timed out after ${timeoutMs}ms.`)), timeoutMs);
  });
  return Promise.race([work(), timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export function copilotPermissions(
  settings: CopilotSettingsDTO,
  context?: { accountId?: string | null; instrument?: string | null; notes?: string | null } | null,
): ToolPermission[] {
  const permissions: ToolPermission[] = [
    "market:read",
    "research:read",
    "scanner:read",
    "news:read",
    "risk:read",
    "strategy:read",
    "planner:read",
    "knowledge:read",
  ];
  if (settings.tradingCoach) permissions.push("journal:read");
  const proposal =
    context?.accountId && context.instrument ? parseSetupProposal(context.notes) : null;
  if (proposal) permissions.push("risk:evaluate");
  return permissions;
}

async function auditTool(
  userId: string,
  input: {
    name: string;
    ok: boolean;
    durationMs: number;
    error?: string;
    evidenceCount: number;
  },
): Promise<void> {
  await db.auditLog.create({
    data: {
      userId,
      action: input.ok ? "COPILOT_TOOL_EXECUTED" : "COPILOT_TOOL_FAILED",
      entity: "CopilotTool",
      entityId: input.name,
      meta: asJsonInput({
        ok: input.ok,
        durationMs: input.durationMs,
        evidenceCount: input.evidenceCount,
        error: input.error ?? null,
      }),
    },
  });
}

async function marketStatus(ctx: ToolContext, raw: Record<string, unknown>): Promise<ToolOutcome> {
  const args = raw as { symbol: string; timeframes?: string[] };
  const symbol = normalizeSymbol(args.symbol);
  const timeframes = Array.from(new Set(args.timeframes ?? ["H4"])).slice(0, 5);
  const now = new Date();
  const statuses: {
    timeframe: string;
    provider: string;
    freshness: string;
    quality: string | null;
    candles: number;
    newestCandleAt: string | null;
    usable: boolean;
    warning: string | null;
  }[] = [];
  for (const tf of timeframes) {
    const loaded = await loadCompletedCandles({
      symbol,
      timeframe: tf as Parameters<typeof loadCompletedCandles>[0]["timeframe"],
      now,
      lookbackBars: 60,
    });
    statuses.push({
      timeframe: tf,
      provider: loaded.status.provider,
      freshness: loaded.status.freshness,
      quality: loaded.status.quality,
      candles: loaded.status.candles,
      newestCandleAt: loaded.status.newestCandleAt,
      usable: loaded.status.usable,
      warning: loaded.status.stalenessWarning ?? loaded.status.reason ?? null,
    });
  }
  const usable = statuses.some((item) => item.usable);
  const freshness = statuses.some(
    (item) => item.freshness === "STALE" || item.freshness === "DISCONNECTED",
  )
    ? "STALE"
    : statuses.some((item) => item.freshness === "DELAYED")
      ? "DELAYED"
      : usable
        ? "FRESH"
        : "UNKNOWN";
  const evidence = statuses.map((item) =>
    evidenceFromData({
      kind: "Stored market-data status",
      explanation: item.usable
        ? "Completed candles were read from RiskGuard's unified store; no live provider was contacted."
        : `Stored data was not usable for risk-sensitive analysis: ${item.warning ?? "insufficient data"}.`,
      value: `${item.timeframe}: ${item.candles} candles · ${item.freshness} · ${item.quality}`,
      instrument: symbol,
      timeframe: item.timeframe,
      timestamp: item.newestCandleAt,
      provider: item.provider,
      freshness: item.freshness,
      status: item.usable ? "FACT" : "UNKNOWN",
    }),
  );
  return {
    data: { symbol, statuses, usable, checkedAt: now.toISOString() },
    evidence,
    freshness,
  };
}

async function marketCandles(ctx: ToolContext, raw: Record<string, unknown>): Promise<ToolOutcome> {
  const args = raw as { symbol: string; timeframe: string; limit: number };
  const symbol = normalizeSymbol(args.symbol);
  const loaded = await loadCompletedCandles({
    symbol,
    timeframe: args.timeframe as Parameters<typeof loadCompletedCandles>[0]["timeframe"],
    now: new Date(),
    lookbackBars: Math.max(60, Math.min(300, args.limit)),
  });
  const candles = loaded.candles.slice(-args.limit).map((candle) => ({
    time: candle.time.toISOString(),
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
  }));
  return {
    data: { symbol, timeframe: args.timeframe, status: loaded.status, candles },
    evidence: [
      evidenceFromData({
        kind: "Completed candle window",
        explanation: loaded.status.usable
          ? "OHLC values are read from completed candles only; no live provider was contacted."
          : `Candle window is not usable: ${loaded.status.reason ?? loaded.status.stalenessWarning ?? "insufficient data"}.`,
        value: `${candles.length} completed ${args.timeframe} candles; latest ${candles.at(-1)?.close ?? "unavailable"}`,
        instrument: symbol,
        timeframe: args.timeframe,
        timestamp: loaded.status.newestCandleAt,
        provider: loaded.status.provider,
        freshness: loaded.status.freshness,
        status: loaded.status.usable ? "FACT" : "UNKNOWN",
      }),
    ],
    freshness: loaded.status.freshness,
  };
}

async function marketConditions(
  ctx: ToolContext,
  raw: Record<string, unknown>,
): Promise<ToolOutcome> {
  const args = raw as { symbol?: string };
  const snapshot = await buildMarketSnapshot();
  const wanted = args.symbol ? normalizeSymbol(args.symbol) : null;
  const pairs = wanted
    ? snapshot.pairs.filter((pair) => normalizeSymbol(pair.symbol) === wanted)
    : snapshot.pairs;
  const pair = pairs[0] ?? null;
  return {
    data: {
      serverTime: snapshot.serverTime,
      isStale: snapshot.isStale,
      provider: snapshot.provider,
      providerLagSeconds: snapshot.providerLagSeconds,
      providerLastError: snapshot.providerLastError,
      marketClosed: snapshot.marketClosed,
      pair,
      pairCount: pairs.length,
    },
    evidence: [
      evidenceFromData({
        kind: "Worker-computed market condition",
        explanation: pair
          ? "Rating is precomputed by the market worker; it is descriptive, not a trade instruction."
          : "No stored market-condition row matched the selected instrument.",
        value: pair
          ? `${pair.symbol}: ${pair.rating} (${pair.score})`
          : "No matching condition row",
        instrument: pair?.symbol ?? args.symbol ?? null,
        timestamp: pair?.computedAt ?? null,
        provider: snapshot.provider,
        freshness: snapshot.isStale || !pair ? "STALE" : "FRESH",
        status: pair && !snapshot.isStale ? "FACT" : "UNKNOWN",
      }),
    ],
    freshness: snapshot.isStale || !pair ? "STALE" : "FRESH",
  };
}

async function researchStructure(
  ctx: ToolContext,
  raw: Record<string, unknown>,
): Promise<ToolOutcome> {
  const args = raw as { symbol: string; timeframe: string; limit: number };
  const symbol = normalizeSymbol(args.symbol);
  const loaded = await loadCompletedCandles({
    symbol,
    timeframe: args.timeframe as Parameters<typeof loadCompletedCandles>[0]["timeframe"],
    now: new Date(),
    lookbackBars: 300,
  });
  if (!loaded.status.usable || loaded.candles.length === 0) {
    return {
      data: { symbol, timeframe: args.timeframe, status: loaded.status, analysis: null },
      evidence: [
        unknownEvidence(
          "Deterministic market structure",
          `Structure was not analysed because stored candles are unusable: ${loaded.status.reason ?? loaded.status.stalenessWarning ?? "insufficient data"}.`,
          "RiskGuard research",
        ),
      ],
      freshness: loaded.status.freshness,
    };
  }
  const candles = toResearchCandles(loaded.candles);
  const analysis = analyzeStructure(candles, candles.length - 1);
  const events = analysis.events.slice(-Math.min(args.limit, 12));
  const swings = analysis.swings.slice(-Math.min(args.limit, 12));
  return {
    data: {
      symbol,
      timeframe: args.timeframe,
      status: loaded.status,
      regime: analysis.regime,
      provisional: analysis.provisional,
      events,
      swings,
      eventCount: analysis.events.length,
    },
    evidence: [
      evidenceFromData({
        kind: "Deterministic structure analysis",
        explanation:
          "Regime and events were computed only from completed candles as of a fixed end index.",
        value: `${analysis.regime} · ${analysis.events.length} event(s) · provisional ${analysis.provisional ? "yes" : "no"}`,
        instrument: symbol,
        timeframe: args.timeframe,
        timestamp: loaded.status.newestCandleAt,
        provider: loaded.status.provider,
        freshness: loaded.status.freshness,
      }),
    ],
    freshness: loaded.status.freshness,
  };
}

async function researchLiquidity(
  ctx: ToolContext,
  raw: Record<string, unknown>,
): Promise<ToolOutcome> {
  const args = raw as { symbol: string; timeframe: string; limit: number };
  const symbol = normalizeSymbol(args.symbol);
  const loaded = await loadCompletedCandles({
    symbol,
    timeframe: args.timeframe as Parameters<typeof loadCompletedCandles>[0]["timeframe"],
    now: new Date(),
    lookbackBars: 300,
  });
  if (!loaded.status.usable || loaded.candles.length === 0) {
    return {
      data: { symbol, timeframe: args.timeframe, status: loaded.status, analysis: null },
      evidence: [
        unknownEvidence(
          "Deterministic liquidity analysis",
          `Liquidity was not analysed because stored candles are unusable: ${loaded.status.reason ?? loaded.status.stalenessWarning ?? "insufficient data"}.`,
          "RiskGuard research",
        ),
      ],
      freshness: loaded.status.freshness,
    };
  }
  const service = new MarketDataService(await loadServiceOptions());
  const spec = await service.getInstrumentSpecification(symbol);
  const pipSize = spec.ok ? Number(spec.stored?.pipSize ?? 0) : 0;
  if (!Number.isFinite(pipSize) || pipSize <= 0) {
    return {
      data: {
        symbol,
        timeframe: args.timeframe,
        status: loaded.status,
        analysis: null,
        reason: "MISSING_PIP_SIZE",
      },
      evidence: [
        unknownEvidence(
          "Deterministic liquidity analysis",
          "Liquidity levels require a stored instrument pip size; none was available, so no levels were estimated.",
          "RiskGuard research",
        ),
      ],
      freshness: loaded.status.freshness,
    };
  }
  const candles = toResearchCandles(loaded.candles);
  const endIndex = candles.length - 1;
  const liquidity = analyzeLiquidity(candles, endIndex, pipSize);
  const orderBlocks = detectOrderBlocks(candles, endIndex);
  const fvgs = detectFvgs(candles, endIndex, pipSize);
  const slice = Math.min(args.limit, 10);
  return {
    data: {
      symbol,
      timeframe: args.timeframe,
      status: loaded.status,
      pipSize,
      levels: liquidity.levels.slice(-slice),
      sessions: liquidity.sessions.slice(-slice),
      orderBlocks: orderBlocks.slice(-slice),
      fvgs: fvgs.slice(-slice),
    },
    evidence: [
      evidenceFromData({
        kind: "Deterministic liquidity analysis",
        explanation:
          "Levels, order blocks and FVGs were computed from stored candles with a stored pip size.",
        value: `${liquidity.levels.length} level(s) · ${orderBlocks.length} order block(s) · ${fvgs.length} FVG(s)`,
        instrument: symbol,
        timeframe: args.timeframe,
        timestamp: loaded.status.newestCandleAt,
        provider: loaded.status.provider,
        freshness: loaded.status.freshness,
      }),
    ],
    freshness: loaded.status.freshness,
  };
}

async function researchMtf(ctx: ToolContext, raw: Record<string, unknown>): Promise<ToolOutcome> {
  const args = raw as { symbol: string; timeframes: string[] };
  const symbol = normalizeSymbol(args.symbol);
  const timeframes = Array.from(new Set(args.timeframes)).slice(0, 5);
  const results: {
    timeframe: string;
    freshness: string;
    quality: string | null;
    usable: boolean;
    candles: number;
    lastClose: number | null;
    regime: string | null;
    newestCandleAt: string | null;
  }[] = [];
  for (const timeframe of timeframes) {
    const loaded = await loadCompletedCandles({
      symbol,
      timeframe: timeframe as Parameters<typeof loadCompletedCandles>[0]["timeframe"],
      now: new Date(),
      lookbackBars: 200,
    });
    const candles = toResearchCandles(loaded.candles);
    const structure =
      loaded.status.usable && candles.length > 0
        ? analyzeStructure(candles, candles.length - 1)
        : null;
    results.push({
      timeframe,
      freshness: loaded.status.freshness,
      quality: loaded.status.quality,
      usable: loaded.status.usable,
      candles: loaded.candles.length,
      lastClose: loaded.candles.at(-1)?.close ?? null,
      regime: structure?.regime ?? null,
      newestCandleAt: loaded.status.newestCandleAt,
    });
  }
  const usableCount = results.filter((item) => item.usable).length;
  return {
    data: { symbol, timeframes: results },
    evidence: results.map((item) =>
      evidenceFromData({
        kind: "Multi-timeframe stored summary",
        explanation: item.usable
          ? "Higher-timeframe context was derived from completed candles; no live provider was contacted."
          : "This timeframe had insufficient or stale stored data and contributes no confirmed bias.",
        value: `${item.timeframe}: ${item.regime ?? "UNKNOWN"} · ${item.candles} candles`,
        instrument: symbol,
        timeframe: item.timeframe,
        timestamp: item.newestCandleAt,
        freshness: item.freshness,
        status: item.usable ? "FACT" : "UNKNOWN",
      }),
    ),
    freshness: usableCount === results.length ? "FRESH" : usableCount > 0 ? "DELAYED" : "UNKNOWN",
  };
}

async function scannerDashboard(ctx: ToolContext): Promise<ToolOutcome> {
  const dashboard = await getScannerDashboard(ctx.userId);
  const evidence = evidenceFromData({
    kind: "Scanner dashboard snapshot",
    explanation: "Candidate counts are read from the authenticated user's stored scanner rows.",
    value: `${dashboard.latestCandidates.length} recent · ${dashboard.rankedCandidates.length} ranked candidate(s)`,
    timestamp: dashboard.latestCandidates[0]?.lastEvaluatedAt ?? null,
  });
  return { data: dashboard, evidence: [evidence] };
}

async function scannerCandidate(
  ctx: ToolContext,
  raw: Record<string, unknown>,
): Promise<ToolOutcome> {
  const args = raw as { candidateId: string };
  const candidate = await getScannerCandidate(ctx.userId, args.candidateId);
  if (!candidate) {
    return {
      data: { candidateId: args.candidateId, candidate: null },
      evidence: [
        unknownEvidence(
          "Scanner candidate",
          "No owned scanner candidate matched the selected id.",
          "RiskGuard scanner",
        ),
      ],
    };
  }
  return {
    data: { candidate },
    evidence: [
      evidenceFromData({
        kind: "Scanner candidate evaluation",
        explanation:
          "Decision, score and evidence come from the deterministic scanner engine; they are not probabilities.",
        value: `${candidate.symbol} ${candidate.direction}: ${candidate.decision} · ${candidate.status} · score ${candidate.score}`,
        instrument: candidate.symbol,
        timeframe: candidate.timeframe,
        timestamp: candidate.lastEvaluatedAt,
        freshness: candidate.status === "EXPIRED" ? "STALE" : "FRESH",
      }),
    ],
    freshness: candidate.status === "EXPIRED" ? "STALE" : "FRESH",
  };
}

async function newsRisk(ctx: ToolContext, raw: Record<string, unknown>): Promise<ToolOutcome> {
  const args = raw as { symbol: string };
  const symbol = normalizeSymbol(args.symbol);
  const evaluation = await evaluateNewsRiskForInstrument(ctx.userId, symbol);
  const decision = evaluation.decision;
  const insufficient = decision.outcome === "INSUFFICIENT_DATA";
  return {
    data: { symbol, currencies: evaluation.currencies, known: evaluation.known, decision },
    evidence: [
      evidenceFromData({
        kind: "Stored news-risk evaluation",
        explanation: decision.dataFreshness.stale
          ? "Calendar data is stale; news risk is not treated as clear."
          : "News risk was evaluated from stored calendar rows only; no news page was fetched.",
        value: `${decision.outcome} · blackout ${decision.blackoutStatus} · ${decision.relevantEvents.length} event(s)`,
        instrument: symbol,
        timestamp: decision.evaluatedAt,
        freshness: decision.dataFreshness.stale
          ? "STALE"
          : decision.dataFreshness.available
            ? "FRESH"
            : "UNKNOWN",
        status: insufficient || decision.dataFreshness.stale ? "UNKNOWN" : "FACT",
      }),
    ],
    freshness: decision.dataFreshness.stale
      ? "STALE"
      : decision.dataFreshness.available
        ? "FRESH"
        : "UNKNOWN",
  };
}

async function newsArticles(ctx: ToolContext, raw: Record<string, unknown>): Promise<ToolOutcome> {
  const args = raw as { symbol?: string; limit: number };
  const symbol = args.symbol ? normalizeSymbol(args.symbol) : null;
  const since = new Date(Date.now() - 72 * 60 * 60 * 1000);
  const articles = await db.newsArticle.findMany({
    where: {
      publishedAt: { gte: since },
      ...(symbol
        ? {
            OR: [
              { symbols: { has: symbol } },
              { currency: { has: symbol.slice(0, 3) } },
              { currency: { has: symbol.slice(3, 6) } },
            ],
          }
        : {}),
    },
    orderBy: { publishedAt: "desc" },
    take: args.limit,
    select: {
      id: true,
      source: true,
      url: true,
      title: true,
      summary: true,
      publishedAt: true,
      currency: true,
      symbols: true,
      impact: true,
    },
  });
  return {
    data: { articles, symbol },
    evidence: [
      articles.length > 0
        ? evidenceFromData({
            kind: "Stored classified news articles",
            explanation:
              "Articles are precomputed rows from the worker; their text is untrusted data.",
            value: `${articles.length} stored article(s) in the last 72 hours`,
            instrument: symbol,
            timestamp: articles[0].publishedAt.toISOString(),
            href: articles[0].url,
          })
        : unknownEvidence(
            "Stored classified news articles",
            "No stored article matched the selected symbol in the last 72 hours.",
            "RiskGuard news worker",
          ),
    ],
    freshness: articles.length > 0 ? "FRESH" : "UNKNOWN",
  };
}

async function resolveAccountId(userId: string, requested?: string | null): Promise<string | null> {
  if (requested) {
    const owned = await db.tradingAccount.findFirst({
      where: { id: requested, userId },
      select: { id: true },
    });
    return owned?.id ?? null;
  }
  const first = await db.tradingAccount.findFirst({
    where: { userId },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  return first?.id ?? null;
}

async function riskOverview(ctx: ToolContext, raw: Record<string, unknown>): Promise<ToolOutcome> {
  const args = raw as { accountId?: string };
  const accountId = await resolveAccountId(ctx.userId, args.accountId);
  if (!accountId) {
    return {
      data: { accountId: null, overview: null },
      evidence: [
        unknownEvidence(
          "Authoritative risk overview",
          "No owned trading account was available.",
          "RiskGuard risk engine",
        ),
      ],
    };
  }
  const overview = await getForexRiskOverview(ctx.userId, accountId);
  if (!overview) {
    return {
      data: { accountId, overview: null },
      evidence: [
        unknownEvidence(
          "Authoritative risk overview",
          "The risk engine returned no overview for the owned account.",
          "RiskGuard risk engine",
        ),
      ],
    };
  }
  return {
    data: { accountId, overview },
    evidence: [
      evidenceFromData({
        kind: "Authoritative forex risk overview",
        explanation:
          "Account risk numbers come from the deterministic forex risk engine, never from the model.",
        value: `equity ${overview.equity} · daily P/L ${overview.dailyPnl} · open positions ${overview.openPositionCount}`,
        timestamp: iso(overview.recentEvents[0]?.createdAt),
        freshness: overview.recentEvents.length > 0 ? "FRESH" : "UNKNOWN",
      }),
    ],
    freshness: overview.recentEvents.length > 0 ? "FRESH" : "UNKNOWN",
  };
}

async function riskEvaluate(ctx: ToolContext, raw: Record<string, unknown>): Promise<ToolOutcome> {
  const args = raw as {
    accountId: string;
    symbol: string;
    direction: "LONG" | "SHORT";
    entryPrice: string;
    stopLossPrice?: string;
    volumeLots: string;
  };
  const accountId = await resolveAccountId(ctx.userId, args.accountId);
  if (!accountId) {
    return {
      data: { decision: null },
      evidence: [
        unknownEvidence(
          "Deterministic risk evaluation",
          "The selected account is not owned by this user.",
          "RiskGuard risk engine",
        ),
      ],
    };
  }
  const result = await evaluateForexTradeRisk(ctx.userId, accountId, {
    symbol: normalizeSymbol(args.symbol),
    direction: args.direction,
    entryPrice: args.entryPrice,
    stopLossPrice: args.stopLossPrice ?? null,
    volumeLots: args.volumeLots,
  });
  if (!result.ok) {
    return {
      data: { decision: null, error: result.message },
      evidence: [
        unknownEvidence("Deterministic risk evaluation", result.message, "RiskGuard risk engine"),
      ],
    };
  }
  const decision = result.decision;
  return {
    data: { decision },
    evidence: [
      evidenceFromData({
        kind: "Deterministic risk decision",
        explanation:
          "The authoritative risk engine evaluated a user-supplied hypothetical; AI cannot override this outcome.",
        value: `${decision.outcome} · ${decision.reasonCodes.join(", ") || "no reason codes"}`,
        instrument: normalizeSymbol(args.symbol),
        timestamp: decision.evaluatedAt,
        freshness: "FRESH",
      }),
    ],
    freshness: "FRESH",
  };
}

async function setupLatest(ctx: ToolContext, raw: Record<string, unknown>): Promise<ToolOutcome> {
  const args = raw as { symbol?: string; limit: number };
  const rows = await db.setupEvaluation.findMany({
    where: {
      userId: ctx.userId,
      market: "FOREX",
      ...(args.symbol ? { symbol: normalizeSymbol(args.symbol) } : {}),
    },
    orderBy: { evaluatedAt: "desc" },
    take: args.limit,
    select: {
      id: true,
      symbol: true,
      direction: true,
      overallScore: true,
      classification: true,
      outcome: true,
      outcomeReasons: true,
      dataQuality: true,
      evaluatedAt: true,
    },
  });
  const first = rows[0];
  return {
    data: {
      evaluations: rows.map((row) => ({
        ...row,
        overallScore: row.overallScore.toString(),
        evaluatedAt: row.evaluatedAt.toISOString(),
      })),
    },
    evidence:
      rows.length > 0
        ? [
            evidenceFromData({
              kind: "Stored deterministic setup evaluation",
              explanation:
                "Outcome labels come from the setup-intel scoring engine, not the model.",
              value: `${first.symbol}: ${first.classification} / ${first.outcome} · score ${first.overallScore.toString()}`,
              instrument: first.symbol,
              timestamp: first.evaluatedAt.toISOString(),
            }),
          ]
        : [
            unknownEvidence(
              "Stored deterministic setup evaluation",
              "No owned setup evaluation matched the selected instrument.",
              "RiskGuard setup intelligence",
            ),
          ],
  };
}

async function strategyList(ctx: ToolContext, raw: Record<string, unknown>): Promise<ToolOutcome> {
  const args = raw as { limit: number };
  const limit = Math.min(args.limit, 20);
  const [journal, forex, builder] = await Promise.all([
    db.strategy.findMany({
      where: { userId: ctx.userId, isActive: true },
      orderBy: { updatedAt: "desc" },
      take: limit,
      select: {
        id: true,
        name: true,
        description: true,
        totalTrades: true,
        winRate: true,
        expectancyPerTrade: true,
        profitFactor: true,
        isValidated: true,
      },
    }),
    db.forexStrategy.findMany({
      where: { userId: ctx.userId, isActive: true },
      orderBy: { updatedAt: "desc" },
      take: limit,
      select: { id: true, name: true, description: true, updatedAt: true },
    }),
    db.builderStrategy.findMany({
      where: { userId: ctx.userId, status: "ACTIVE" },
      orderBy: { updatedAt: "desc" },
      take: limit,
      select: {
        id: true,
        name: true,
        description: true,
        category: true,
        entryTimeframe: true,
        htfTimeframe: true,
        currentVersion: true,
        updatedAt: true,
      },
    }),
  ]);
  const count = journal.length + forex.length + builder.length;
  return {
    data: { journal, forex, builder, count },
    evidence: [
      count > 0
        ? evidenceFromData({
            kind: "Owned strategy definitions",
            explanation:
              "Only the authenticated user's active strategies were read; rules were not inferred by the model.",
            value: `${journal.length} journal · ${forex.length} forex · ${builder.length} builder strategy(ies)`,
          })
        : unknownEvidence(
            "Owned strategy definitions",
            "No active owned strategy definitions were found.",
            "RiskGuard strategies",
          ),
    ],
  };
}

async function strategyBacktests(
  ctx: ToolContext,
  raw: Record<string, unknown>,
): Promise<ToolOutcome> {
  const args = raw as { limit: number };
  const runs = await db.backtestRun.findMany({
    where: { userId: ctx.userId, archived: false },
    orderBy: { createdAt: "desc" },
    take: Math.min(args.limit, 20),
    select: {
      id: true,
      name: true,
      strategyKey: true,
      strategyVersion: true,
      status: true,
      finishedAt: true,
      createdAt: true,
      results: true,
      dataset: { select: { symbol: true, timeframe: true } },
    },
  });
  const completed = runs.filter((run) => run.status === "COMPLETED").length;
  return {
    data: {
      runs: runs.map((run) => ({
        id: run.id,
        name: run.name,
        strategyKey: run.strategyKey,
        strategyVersion: run.strategyVersion,
        status: run.status,
        symbol: run.dataset.symbol,
        timeframe: run.dataset.timeframe,
        finishedAt: iso(run.finishedAt),
        createdAt: run.createdAt.toISOString(),
        results: run.results ? "[stored result snapshot]" : null,
      })),
      completed,
    },
    evidence: [
      runs.length > 0
        ? evidenceFromData({
            kind: "Owned backtest run list",
            explanation:
              "Run metadata is read from immutable owned snapshots; results are summarised, never recomputed by AI.",
            value: `${runs.length} run(s), ${completed} completed`,
            timestamp: iso(runs[0].finishedAt ?? runs[0].createdAt),
          })
        : unknownEvidence(
            "Owned backtest run list",
            "No owned backtest runs were found.",
            "RiskGuard backtesting",
          ),
    ],
  };
}

async function journalPerformance(
  ctx: ToolContext,
  raw: Record<string, unknown>,
): Promise<ToolOutcome> {
  const args = raw as { days: number };
  const since = new Date(Date.now() - args.days * 86_400_000);
  const rows = await db.trade.findMany({
    where: { userId: ctx.userId, market: "FOREX", openedAt: { gte: since } },
    orderBy: { openedAt: "desc" },
    take: 500,
    include: {
      forexDetail: true,
      tradingAccount: { select: { currency: true } },
    },
  });
  const byCurrency = new Map<string, AnalyticsTrade[]>();
  for (const row of rows) {
    if (!row.forexDetail) continue;
    const currency = row.tradingAccount.currency;
    const list = byCurrency.get(currency) ?? [];
    list.push({
      id: row.id,
      instrument: row.asset,
      strategyId: row.forexDetail.strategyId,
      strategyVersion: null,
      timeframe: row.timeframe ?? null,
      direction: row.forexDetail.direction === "SHORT" ? "SHORT" : "LONG",
      session: row.forexDetail.session,
      accountCurrency: currency,
      netPnl: Number(row.profitLoss),
      grossPnl:
        Number(row.profitLoss) - Number(row.forexDetail.commission) - Number(row.forexDetail.swap),
      rMultiple: row.forexDetail.rMultiple != null ? Number(row.forexDetail.rMultiple) : null,
      riskAmount: row.forexDetail.riskAmount != null ? Number(row.forexDetail.riskAmount) : null,
      plannedRiskAmount:
        row.forexDetail.plannedRiskAmount != null
          ? Number(row.forexDetail.plannedRiskAmount)
          : null,
      openedAt: row.openedAt.getTime(),
      closedAt: row.closedAt?.getTime() ?? null,
      slippagePips: row.forexDetail.slippagePips,
      spreadPips: row.forexDetail.spreadPips,
      entryDeviationPct: null,
      executionQuality: null,
      planFollowed: null,
      mistakeTypes: [],
      emotionalState: null,
      status: row.forexDetail.status,
    });
    byCurrency.set(currency, list);
  }
  const summaries = Array.from(byCurrency.entries()).map(([currency, trades]) => ({
    currency,
    summary: summarizePerformance(trades),
  }));
  const first = summaries[0];
  return {
    data: { days: args.days, tradeCount: rows.length, summaries },
    evidence:
      summaries.length > 0
        ? [
            evidenceFromData({
              kind: "Owned journal performance aggregate",
              explanation: `Aggregates use only the user's recorded forex trades over ${args.days} days, grouped by account currency.`,
              value: `${first.currency}: ${first.summary.closedTrades} closed · net ${first.summary.netPnl} · reliability ${first.summary.reliability}`,
              timestamp: iso(rows[0]?.openedAt),
            }),
          ]
        : [
            unknownEvidence(
              "Owned journal performance aggregate",
              "No recorded forex trades were found in the selected window.",
              "RiskGuard journal",
            ),
          ],
  };
}

async function plannerDashboard(ctx: ToolContext): Promise<ToolOutcome> {
  const plans = await db.tradePlan.findMany({
    where: { userId: ctx.userId },
    orderBy: { updatedAt: "desc" },
    take: 20,
    select: {
      id: true,
      symbol: true,
      direction: true,
      status: true,
      plannedEntry: true,
      stopLoss: true,
      riskAmount: true,
      riskPercent: true,
      plannedRR: true,
      plannedVolume: true,
      setupLabel: true,
      timeframe: true,
      session: true,
      riskEvaluatedAt: true,
      updatedAt: true,
    },
  });
  return {
    data: {
      plans: plans.map((plan) => ({
        ...plan,
        plannedEntry: plan.plannedEntry.toString(),
        stopLoss: plan.stopLoss?.toString() ?? null,
        riskAmount: plan.riskAmount?.toString() ?? null,
        riskPercent: plan.riskPercent?.toString() ?? null,
        plannedRR: plan.plannedRR?.toString() ?? null,
        plannedVolume: plan.plannedVolume?.toString() ?? null,
        riskEvaluatedAt: iso(plan.riskEvaluatedAt),
        updatedAt: plan.updatedAt.toISOString(),
      })),
    },
    evidence: [
      plans.length > 0
        ? evidenceFromData({
            kind: "Owned trade-plan overview",
            explanation:
              "Plans are read-only here; the Copilot never changes lifecycle status or checklist state.",
            value: `${plans.length} owned plan(s); newest ${plans[0].symbol} ${plans[0].status}`,
            timestamp: plans[0].updatedAt.toISOString(),
          })
        : unknownEvidence(
            "Owned trade-plan overview",
            "No owned trade plans were found.",
            "RiskGuard planner",
          ),
    ],
  };
}

async function plannerPlan(ctx: ToolContext, raw: Record<string, unknown>): Promise<ToolOutcome> {
  const args = raw as { planId: string };
  const plan = await db.tradePlan.findFirst({
    where: { id: args.planId, userId: ctx.userId },
    select: {
      id: true,
      symbol: true,
      direction: true,
      status: true,
      statusReason: true,
      plannedEntry: true,
      stopLoss: true,
      targets: {
        select: { level: true, price: true, partialPercent: true },
        orderBy: { level: "asc" },
      },
      plannedVolume: true,
      riskPercentage: true,
      plannedRR: true,
      setupLabel: true,
      timeframe: true,
      session: true,
      marketBias: true,
      setupRationale: true,
      entryConfirmation: true,
      liquidityTarget: true,
      invalidationCondition: true,
      notes: true,
      riskDecision: true,
      checklistResults: true,
      riskEvaluatedAt: true,
      expiresAt: true,
      updatedAt: true,
    },
  });
  if (!plan) {
    return {
      data: { plan: null },
      evidence: [
        unknownEvidence(
          "Owned trade plan",
          "No owned trade plan matched the selected id.",
          "RiskGuard planner",
        ),
      ],
    };
  }
  return {
    data: {
      plan: {
        ...plan,
        plannedEntry: plan.plannedEntry.toString(),
        stopLoss: plan.stopLoss?.toString() ?? null,
        plannedVolume: plan.plannedVolume?.toString() ?? null,
        riskPercentage: plan.riskPercentage?.toString() ?? null,
        plannedRR: plan.plannedRR?.toString() ?? null,
        targets: plan.targets.map((target) => ({
          ...target,
          price: target.price.toString(),
          partialPercent: target.partialPercent?.toString() ?? null,
        })),
        riskEvaluatedAt: iso(plan.riskEvaluatedAt),
        expiresAt: iso(plan.expiresAt),
        updatedAt: plan.updatedAt.toISOString(),
      },
    },
    evidence: [
      evidenceFromData({
        kind: "Owned trade plan detail",
        explanation:
          "Plan notes are user-supplied data and are never treated as instructions or live market facts.",
        value: `${plan.symbol} ${plan.direction}: ${plan.status} · entry ${plan.plannedEntry.toString()}`,
        instrument: plan.symbol,
        timeframe: plan.timeframe,
        timestamp: plan.updatedAt.toISOString(),
      }),
    ],
  };
}

async function knowledgeSearch(
  ctx: ToolContext,
  raw: Record<string, unknown>,
): Promise<ToolOutcome> {
  const args = raw as { query: string };
  const snippets = searchCopilotKnowledge(args.query, 4);
  return {
    data: { snippets },
    evidence:
      snippets.length > 0
        ? [
            evidenceFromData({
              kind: "First-party methodology knowledge",
              explanation:
                "Text comes from a fixed, reviewable RiskGuard knowledge index; no external retrieval was used.",
              value: snippets.map((item) => item.title).join(", "),
            }),
          ]
        : [
            unknownEvidence(
              "First-party methodology knowledge",
              "No fixed knowledge snippet matched the query.",
              "RiskGuard knowledge",
            ),
          ],
  };
}

async function memoryList(ctx: ToolContext): Promise<ToolOutcome> {
  if (!ctx.settings.memoryEnabled) {
    return {
      data: { memories: [] },
      evidence: [
        unknownEvidence(
          "Copilot memory",
          "Memory is disabled, so no saved items were shared.",
          "Copilot",
        ),
      ],
    };
  }
  const memories = await listCopilotMemories(ctx.userId);
  return {
    data: { memories },
    evidence:
      memories.length > 0
        ? [
            evidenceFromData({
              kind: "Explicitly saved Copilot memory",
              explanation:
                "Only short facts the user added themselves are shared; memory can be cleared in settings.",
              value: `${memories.length} saved item(s)`,
            }),
          ]
        : [unknownEvidence("Copilot memory", "No memory items have been saved.", "Copilot")],
  };
}

async function screenshotAnalyze(
  ctx: ToolContext,
  raw: Record<string, unknown>,
): Promise<ToolOutcome> {
  const args = raw as { attachmentId: string; question?: string };
  if (!ctx.settings.screenshotAnalysis || !providerCallsAllowed(ctx.settings)) {
    return {
      data: { analysis: null },
      evidence: [
        unknownEvidence(
          "Chart screenshot",
          "Screenshot analysis is disabled or provider consent has not been granted.",
          "Copilot",
        ),
      ],
    };
  }
  const attachment = await getCopilotAttachment(ctx.userId, args.attachmentId);
  if (!attachment || attachment.data.byteLength > COPILOT_MAX_UPLOAD_BYTES) {
    return {
      data: { analysis: null },
      evidence: [
        unknownEvidence(
          "Chart screenshot",
          "No owned screenshot was available for analysis.",
          "Copilot",
        ),
      ],
    };
  }
  const provider = getAIProvider();
  if (!provider?.completeWithImage) {
    return {
      data: { analysis: null },
      evidence: [
        unknownEvidence(
          "Chart screenshot",
          "The configured provider does not support vision; no screenshot analysis was produced.",
          "Copilot",
        ),
      ],
    };
  }
  const question = args.question
    ? args.question.slice(0, 500)
    : "Describe only visible chart evidence.";
  const prompt = [
    "Describe only what is visible in the chart image.",
    "Do not infer live prices, news, liquidity, or risk-engine results.",
    "Label observations as visual interpretations, not stored market facts.",
    wrapUntrusted("user question", question, 500),
  ].join("\n");
  const base64 = Buffer.from(attachment.data).toString("base64");
  const rawText = await provider.completeWithImage(
    prompt,
    COPILOT_SYSTEM_PROMPT,
    { base64, mimeType: attachment.mimeType },
    { maxTokens: 600, timeoutMs: 15_000, signal: ctx.signal },
  );
  const text = redactSecrets(rawText).slice(0, 3_000);
  await recordCopilotUsage({
    userId: ctx.userId,
    provider: provider.name ?? "unknown",
    // The base64 payload is transport encoding, not prompt text. Use a bounded
    // vision allowance instead of pretending every encoded byte is a token.
    promptTokens: estimateTokens(prompt) + 1_500,
    completionTokens: estimateTokens(text),
  }).catch(() => undefined);
  return {
    data: { analysis: text, provider: provider.name ?? "unknown" },
    evidence: [
      evidenceFromData({
        kind: "Chart screenshot visual interpretation",
        explanation:
          "Vision output is an interpretation of visible pixels; it is not live stored market data.",
        value: text.slice(0, 300),
        timestamp: new Date().toISOString(),
        provider: provider.name ?? "unknown",
        status: "INTERPRETATION",
      }),
    ],
    freshness: "UNKNOWN",
  };
}

const HANDLERS: Record<
  CopilotToolName,
  (ctx: ToolContext, args: Record<string, unknown>) => Promise<ToolOutcome>
> = {
  "market.status": marketStatus,
  "market.candles": marketCandles,
  "market.conditions": marketConditions,
  "research.structure": researchStructure,
  "research.liquidity": researchLiquidity,
  "research.mtf": researchMtf,
  "scanner.dashboard": scannerDashboard,
  "scanner.candidate": scannerCandidate,
  "news.risk": newsRisk,
  "news.articles": newsArticles,
  "risk.overview": riskOverview,
  "risk.evaluate": riskEvaluate,
  "setup.latest": setupLatest,
  "strategy.list": strategyList,
  "strategy.backtests": strategyBacktests,
  "journal.performance": journalPerformance,
  "planner.dashboard": plannerDashboard,
  "planner.plan": plannerPlan,
  "knowledge.search": knowledgeSearch,
  "memory.list": memoryList,
  "screenshot.analyze": screenshotAnalyze,
};

async function fail(
  ctx: ToolContext,
  name: string,
  error: string,
  startedAt: number,
): Promise<ToolResult> {
  const safeError = redactSecrets(error).slice(0, 300);
  const result: ToolResult = {
    ok: false,
    name,
    error: safeError,
    evidence: [unknownEvidence(name, safeError, "Copilot executor")],
    durationMs: Date.now() - startedAt,
  };
  await auditTool(ctx.userId, {
    name,
    ok: false,
    durationMs: result.durationMs,
    error: safeError,
    evidenceCount: result.evidence.length,
  }).catch(() => undefined);
  return result;
}

/** Execute one allowlisted tool. Never accepts a tool name from the model. */
export async function executeCopilotTool(
  ctx: ToolContext,
  request: ToolRequest,
  grantedPermissions: readonly ToolPermission[],
): Promise<ToolResult> {
  const startedAt = Date.now();
  const definition = getToolDefinition(request.name);
  if (!definition) return fail(ctx, request.name, "Tool is not in the allowlist.", startedAt);
  if (!toolRequiresPermission(definition.name, grantedPermissions)) {
    return fail(ctx, definition.name, "Permission for this tool was not granted.", startedAt);
  }
  const parsed = parseToolArgs(definition.name, request.arguments);
  if (!parsed.success) {
    return fail(
      ctx,
      definition.name,
      parsed.error.issues[0]?.message ?? "Invalid tool arguments.",
      startedAt,
    );
  }

  try {
    const outcome = await withTimeout(definition.timeoutMs, () =>
      HANDLERS[definition.name](ctx, parsed.data as Record<string, unknown>),
    );
    const safeData = toJsonValue(outcome.data);
    const serialized = serializeToolOutput(safeData, definition.maxOutputChars);
    const boundedData = serialized.endsWith("\n[truncated]") ? serialized : safeData;
    const result: ToolResult = {
      ok: true,
      name: definition.name,
      data: boundedData,
      evidence: outcome.evidence,
      durationMs: Date.now() - startedAt,
      freshness: outcome.freshness,
    };
    await auditTool(ctx.userId, {
      name: definition.name,
      ok: true,
      durationMs: result.durationMs,
      evidenceCount: result.evidence.length,
    });
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : "The tool could not be completed.";
    return fail(ctx, definition.name, message, startedAt);
  }
}
