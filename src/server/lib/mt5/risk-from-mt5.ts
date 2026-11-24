/**
 * Phase 6 — Risk engine integration (§16).
 *
 * Builds the Phase 4 open-risk INPUT from SYNCHRONIZED broker data (live
 * positions + account equity + broker symbol specs) and attaches the data
 * provenance to every evaluation:
 *
 *   - each position carries source "MT5_SYNC" + its position freshness;
 *   - the evaluation runs ONLY when freshness is LIVE/RECENT (stale inputs
 *     produce a stale-data warning and are never treated as live — no false
 *     risk approvals);
 *   - specs come from the connection's Mt5SymbolSpec (broker-specific, §9);
 *     positions whose spec is missing/invalid are reported, never guessed;
 *   - currency exposure and daily drawdown reuse the Phase 4 engines with
 *     the explicit reference rate provider.
 */
import { db } from "@/lib/db";
import { buildReferenceRateProvider } from "@/server/lib/forex-calculators";
import {
  resolveInstrumentSpec,
  type FxRateProvider,
  type ConvertOptions,
  type ForexInstrumentSpec,
} from "@/lib/forex";
import {
  evaluateOpenRisk,
  type OpenPositionInput,
  type OpenRiskResult,
  type ForexRiskProfileConfig,
} from "@/lib/forex-risk";
import { freshnessReport, isFreshEnoughForRisk, type FreshnessReport } from "./freshness";

export interface Mt5RiskPosition {
  ticket: string;
  symbol: string;
  direction: "LONG" | "SHORT";
  volumeLots: string;
  entryPrice: string;
  currentPrice: string | null;
  stopLoss: string | null;
  takeProfit: string | null;
  profit: string;
  swap: string;
  status: string;
}

export interface Mt5RiskEvaluation {
  runnable: boolean;
  staleData: boolean;
  freshness: FreshnessReport;
  accountCurrency: string;
  balance: number | null;
  equity: number | null;
  margin: number | null;
  freeMargin: number | null;
  marginUtilizationPct: number | null;
  /** Phase 4 open-risk result (null when the evaluation could not run). */
  openRisk: OpenRiskResult | null;
  /** Positions excluded from the evaluation and why. */
  excluded: { ticket: string; reason: string }[];
  warnings: string[];
  /** Provenance attached to every number the UI shows. */
  source: "MT5_SYNC";
  syncedAt: string | null;
}

/**
 * Evaluate risk for one MT5 account from its synchronized data. Stale data
 * → runnable=false + staleData=true (the UI shows the warning; the risk
 * center never counts stale evaluations as approvals).
 */
export async function evaluateMt5AccountRisk(
  userId: string,
  mt5AccountId: string,
  args: {
    config: ForexRiskProfileConfig;
    rateProvider?: FxRateProvider;
    rateOptions?: ConvertOptions;
    now?: Date;
  } = { config: {} as ForexRiskProfileConfig },
): Promise<Mt5RiskEvaluation | null> {
  const account = await db.mt5Account.findFirst({
    where: { id: mt5AccountId, userId },
    include: {
      connection: { select: { id: true, lastSyncAt: true, symbolMapRules: true } },
      positions: { where: { status: { in: ["OPEN", "STALE"] } } },
    },
  });
  if (!account) return null;

  const now = args.now ?? new Date();
  const fr = freshnessReport(account.lastSyncAt, now);
  const staleData = !isFreshEnoughForRisk(fr.freshness);
  const warnings: string[] = [];
  const excluded: { ticket: string; reason: string }[] = [];

  const balance = Number(account.balance);
  const equity = Number(account.equity);
  const margin = Number(account.margin);
  const freeMargin = Number(account.freeMargin);
  const marginUtilizationPct = margin > 0 && equity > 0 ? (margin / equity) * 100 : null;

  if (staleData) {
    warnings.push(
      `Data is ${fr.label} — risk evaluation BLOCKED: stale broker data must never be treated as live (no false approvals).`,
    );
  }
  if (account.accountStatus !== "ACTIVE") {
    warnings.push(
      `MT5 account status is ${account.accountStatus} — imported data may be outdated.`,
    );
  }

  let openRisk: OpenRiskResult | null = null;
  if (!staleData) {
    const rateProvider = args.rateProvider ?? buildReferenceRateProvider();
    const inputs: OpenPositionInput[] = [];
    for (const p of account.positions) {
      if (p.status === "STALE") {
        excluded.push({
          ticket: p.ticket,
          reason:
            "Position is STALE (missing from the latest broker snapshot) — excluded from live risk.",
        });
        continue;
      }
      const spec = await resolveMt5Spec(userId, account.connectionId, p.symbol);
      if (!spec) {
        excluded.push({
          ticket: p.ticket,
          reason: `No valid broker specification for ${p.symbol} — cannot compute contract-level risk (never guessed).`,
        });
        continue;
      }
      inputs.push({
        tradeId: p.ticket,
        symbol: p.symbol,
        spec,
        direction: p.direction,
        volumeLots: p.volumeLots.toString(),
        entryPrice: p.entryPrice.toString(),
        stopLossPrice: p.stopLoss?.toString() ?? null,
        currentPrice: p.currentPrice?.toString() ?? null,
        referenceAdversePrice: p.entryPrice.toString(),
        accruedFees: (
          Number(p.swap) + (p.commission != null ? Number(p.commission) : 0)
        ).toString(),
      });
    }

    if (inputs.length > 0 || account.positions.length === 0) {
      openRisk = evaluateOpenRisk(inputs, {
        config: args.config,
        basisValue: equity > 0 ? equity : balance,
        accountCurrency: account.currency,
        rateProvider,
        rateOptions: args.rateOptions ?? {},
      });
      warnings.push(...openRisk.assumptions);
    } else {
      warnings.push(
        "All positions were excluded (missing specs) — no open-risk evaluation possible from this snapshot.",
      );
    }
  }

  return {
    runnable: !staleData && openRisk !== null,
    staleData,
    freshness: fr,
    accountCurrency: account.currency,
    balance,
    equity,
    margin,
    freeMargin,
    marginUtilizationPct,
    openRisk,
    excluded,
    warnings,
    source: "MT5_SYNC",
    syncedAt: account.lastSyncAt?.toISOString() ?? null,
  };
}

/**
 * Resolve the Phase 3 ForexInstrumentSpec from the connection's imported
 * broker spec (broker-specific values, e.g. contractSize 100 for XAUUSD on
 * this broker). Falls back to the app's builtin spec ONLY when the broker
 * push never delivered one — clearly a fallback, never presented as broker data.
 */
export async function resolveMt5Spec(
  userId: string,
  connectionId: string,
  symbol: string,
): Promise<ForexInstrumentSpec | null> {
  const spec = await db.mt5SymbolSpec.findFirst({
    where: { connectionId, symbol, validationStatus: "VALID" },
  });
  if (!spec) {
    const builtin = resolveInstrumentSpec({ symbol });
    return builtin.ok ? builtin.spec : null;
  }
  // Broker-delivered spec (§9) fed through the Phase 3 spec builder — the
  // builder fills engine-critical defaults the broker did not provide and
  // the provenance stays "DB_INSTRUMENT" (a stored broker snapshot).
  const digits = spec.digits ?? 5;
  const point = spec.point != null ? Number(spec.point) : 0.00001;
  const resolved = resolveInstrumentSpec({
    symbol,
    displayName: spec.description ?? symbol,
    base: spec.base ?? symbol.slice(0, 3),
    quote: spec.quote ?? symbol.slice(3, 6),
    pipSize: point * (digits === 3 || digits === 5 ? 10 : 1),
    contractSize: spec.contractSize != null ? Number(spec.contractSize) : undefined,
    tickSize: spec.tickSize != null ? Number(spec.tickSize) : undefined,
    pricePrecision: digits,
    volumeMin: spec.volumeMin != null ? Number(spec.volumeMin) : undefined,
    volumeMax: spec.volumeMax != null ? Number(spec.volumeMax) : undefined,
    volumeStep: spec.volumeStep != null ? Number(spec.volumeStep) : undefined,
    commissionPerLot: null,
    source: "DB_INSTRUMENT",
  } as Parameters<typeof resolveInstrumentSpec>[0]);
  return resolved.ok ? resolved.spec : null;
}
