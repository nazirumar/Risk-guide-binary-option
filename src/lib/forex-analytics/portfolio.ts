/**
 * Phase 5 — Portfolio analytics across multiple forex accounts (spec §14).
 *
 * Currency rule: amounts are NEVER summed across currencies without an
 * explicit conversion. `combineForexAccounts` converts per-account figures
 * into ONE target currency through the explicit FxRateProvider; accounts
 * whose conversion is unavailable keep their NATIVE bucket and are flagged —
 * the combined total then explicitly EXCLUDES them rather than guessing.
 *
 * Market separation: this module only ever sees FOREX trades. Binary
 * Options metrics flow through their own provider (Phase 2) and are never
 * mixed — no forex pips are ever compared with binary payout percentages.
 */
import { convertCurrency, type FxRateProvider, type ConvertOptions } from "@/lib/forex";
import { computeForexMetrics, type AnalyticsTradeInput } from "./metrics";

export interface AccountPortfolioInput {
  accountId: string;
  accountName: string;
  currency: string;
  /** Closed+open trades of THIS account only (already ownership-scoped). */
  trades: readonly AnalyticsTradeInput[];
}

export interface AccountPortfolioRow {
  accountId: string;
  accountName: string;
  currency: string;
  sampleSize: number;
  openPositions: number;
  netPnl: number;
  grossProfit: number;
  grossLoss: number;
  totalLots: number | null;
  winRate: number | null;
  maxDrawdown: number | null;
  /** net P&L converted into the target currency (null when unavailable). */
  netPnlInTarget: number | null;
  conversionUnavailable?: string;
}

export interface CombinedForexPortfolio {
  targetCurrency: string;
  accounts: AccountPortfolioRow[];
  /** Σ over accounts WITH conversion only (excluded accounts listed in notes). */
  combined: {
    netPnl: number | null;
    grossProfit: number | null;
    grossLoss: number | null;
    tradeCount: number | null;
    totalLots: number | null;
  };
  /** Amounts kept in native currency (no conversion) — never summed blindly. */
  nativeBuckets: { currency: string; netPnl: number; accounts: string[] }[];
  notes: string[];
}

/** Per-account metrics + optional conversion into the target currency. */
export function combineForexAccounts(
  accounts: readonly AccountPortfolioInput[],
  args: {
    targetCurrency: string;
    rateProvider: FxRateProvider;
    rateOptions?: ConvertOptions;
  },
): CombinedForexPortfolio {
  const notes: string[] = [];
  const rows: AccountPortfolioRow[] = [];
  const nativeByCurrency = new Map<string, { netPnl: number; accounts: string[] }>();
  let convertedNet = 0;
  let convertedGrossProfit = 0;
  let convertedGrossLoss = 0;
  let convertedTrades = 0;
  let convertedLots = 0;
  let allConverted = accounts.length > 0;

  for (const a of accounts) {
    const m = computeForexMetrics(a.trades);
    let netPnlInTarget: number | null = null;
    let conversionUnavailable: string | undefined;
    if (a.currency.toUpperCase() === args.targetCurrency.toUpperCase()) {
      netPnlInTarget = m.netProfit; // identity
    } else {
      const conv = convertCurrency(
        m.netProfit,
        a.currency,
        args.targetCurrency,
        args.rateProvider,
        args.rateOptions ?? {},
      );
      if (conv.available) netPnlInTarget = conv.amount.toNumber();
      else {
        conversionUnavailable = conv.message;
        allConverted = false;
      }
    }
    if (netPnlInTarget === null) {
      const bucket = nativeByCurrency.get(a.currency) ?? { netPnl: 0, accounts: [] };
      bucket.netPnl += m.netProfit;
      bucket.accounts.push(a.accountName);
      nativeByCurrency.set(a.currency, bucket);
      notes.push(
        `${a.accountName} (${a.currency}) NOT converted: ${conversionUnavailable} — its figures stay in the native buckets and are excluded from the combined total.`,
      );
    } else {
      convertedNet += netPnlInTarget;
      convertedGrossProfit += m.grossProfit;
      convertedGrossLoss += m.grossLoss;
      convertedTrades += m.sampleSize;
      convertedLots += m.totalLots ?? 0;
    }

    rows.push({
      accountId: a.accountId,
      accountName: a.accountName,
      currency: a.currency,
      sampleSize: m.sampleSize,
      openPositions: m.openPositions,
      netPnl: m.netProfit,
      grossProfit: m.grossProfit,
      grossLoss: m.grossLoss,
      totalLots: m.totalLots,
      winRate: m.winRate,
      maxDrawdown: m.maxDrawdown,
      netPnlInTarget,
      conversionUnavailable,
    });
  }

  if (nativeByCurrency.size > 0) {
    notes.push(
      "Combined totals cover converted accounts ONLY — native-currency buckets are shown separately (no implicit 1:1).",
    );
  }

  return {
    targetCurrency: args.targetCurrency,
    accounts: rows,
    combined: {
      netPnl: convertedNet,
      grossProfit: convertedGrossProfit,
      grossLoss: convertedGrossLoss,
      tradeCount: convertedTrades,
      totalLots: convertedLots,
    },
    nativeBuckets: [...nativeByCurrency.entries()].map(([currency, v]) => ({ currency, ...v })),
    notes,
  };
}

export { computeForexMetrics };
export type { AnalyticsTradeInput };
