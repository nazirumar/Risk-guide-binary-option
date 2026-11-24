import { requireUser } from "@/server/lib/require-user";
import { getActiveAccount } from "@/server/actions/active-account";
import { db } from "@/lib/db";
import { getForexRiskOverview } from "@/server/lib/risk/forex-engine";
import { ForexRiskCenterClient } from "@/components/forex/ForexRiskCenterClient";

export const dynamic = "force-dynamic";

/**
 * Phase 4 — Forex Risk Center (§14).
 * Server-loaded, ownership-scoped overview + config editor. Every number
 * comes from the risk engines; live-vs-estimated distinctions are carried
 * in `assumptions` and shown verbatim.
 */
export default async function ForexRiskPage() {
  const { userId } = await requireUser();
  const active = await getActiveAccount();
  const accounts = await db.tradingAccount.findMany({
    where: { userId, isArchived: false },
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true, currency: true, marginCurrency: true, market: true },
  });
  const forexAccounts = accounts.filter((a) => a.market === "FOREX");
  const selectedId = active?.id ?? forexAccounts[0]?.id ?? null;

  const overview = selectedId ? await getForexRiskOverview(userId, selectedId) : null;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Forex Risk Center</h1>
        <p className="text-sm text-muted-foreground">
          Per-trade, daily, portfolio and drawdown risk — computed by the Phase 4 risk engine over
          your open positions.
        </p>
      </div>
      <ForexRiskCenterClient
        accounts={accounts.map((a) => ({
          id: a.id,
          name: a.name,
          market: a.market ?? null,
          currency: a.marginCurrency ?? a.currency ?? "USD",
        }))}
        selectedAccountId={selectedId}
        overview={overview ? JSON.parse(JSON.stringify(overview)) : null}
      />
    </div>
  );
}
