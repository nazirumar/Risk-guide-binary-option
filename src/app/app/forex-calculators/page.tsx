import { requireUser } from "@/server/lib/require-user";
import { getActiveAccount } from "@/server/actions/active-account";
import { db } from "@/lib/db";
import { listBuiltInForexInstruments } from "@/server/lib/forex-calculators";
import { ForexCalculatorsClient } from "@/components/forex/ForexCalculatorsClient";

export const dynamic = "force-dynamic";

/**
 * Phase 3 — Forex calculators (pip, pip value, position size, SL/TP,
 * risk-to-reward via the SL/TP engine's R:R fields, margin estimator).
 *
 * Pure UI + orchestration: every number is computed server-side by the
 * forex calculation engines (src/lib/forex/*) behind the validated API
 * route. No market prices are fetched or fabricated — where a value would
 * need live data the UI says so.
 */
export default async function ForexCalculatorsPage() {
  const { userId } = await requireUser();
  const activeAccount = await getActiveAccount();
  const accounts = await db.tradingAccount.findMany({
    where: { userId, isArchived: false },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      name: true,
      currency: true,
      marginCurrency: true,
      market: true,
      currentBalance: true,
      equity: true,
    },
  });
  const instruments = listBuiltInForexInstruments();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Forex Calculators</h1>
        <p className="text-sm text-muted-foreground">
          Pip distances, pip value, position sizing, stop-loss / take-profit and margin — computed
          with broker-accurate instrument specs and decimal-safe arithmetic.
        </p>
      </div>
      <ForexCalculatorsClient
        instruments={instruments}
        accounts={accounts.map((a) => ({
          id: a.id,
          name: a.name,
          currency: a.marginCurrency ?? a.currency ?? "USD",
          market: a.market ?? null,
          balance: Number(a.currentBalance),
          equity: a.equity != null ? Number(a.equity) : null,
        }))}
        activeAccountId={activeAccount?.id ?? null}
      />
    </div>
  );
}
