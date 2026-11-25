import { requireUser } from "@/server/lib/require-user";
import { getActiveAccount } from "@/server/actions/active-account";
import { db } from "@/lib/db";
import {
  getPlanDashboard,
  listChecklistTemplates,
  listForexInstruments,
} from "@/server/lib/forex-planner";
import { ForexPlannerClient } from "@/components/forex/ForexPlannerClient";

export const dynamic = "force-dynamic";

/**
 * Phase 7 — Forex Trade Planner (§3/§14).
 * Server-loaded, ownership-scoped workspace: every number comes from the
 * account rows and the Phase 3/4 engines; the client recalculates ONLY by
 * calling server actions (never with its own formulas).
 */
export default async function ForexPlannerPage() {
  const { userId } = await requireUser();
  const active = await getActiveAccount();
  const forexAccounts = await db.tradingAccount.findMany({
    where: { userId, market: "FOREX", isArchived: false },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      name: true,
      broker: true,
      currency: true,
      marginCurrency: true,
      currentBalance: true,
      equity: true,
      leverage: true,
    },
  });
  const accounts = forexAccounts.map((a) => ({
    id: a.id,
    name: a.name,
    broker: a.broker,
    currency: (a.marginCurrency ?? a.currency).toUpperCase(),
    balance: Number(a.currentBalance),
    equity: a.equity != null ? Number(a.equity) : Number(a.currentBalance),
    leverage: a.leverage,
  }));
  const selectedId =
    active && accounts.some((a) => a.id === active.id) ? active.id : (accounts[0]?.id ?? null);

  const [dashboard, templates, instruments, strategies] = await Promise.all([
    getPlanDashboard(userId, selectedId),
    listChecklistTemplates(userId),
    listForexInstruments(userId),
    db.forexStrategy.findMany({
      where: { userId, isActive: true },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    }),
  ]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Forex Trade Planner</h1>
        <p className="text-sm text-muted-foreground">
          Prepare, validate and review trade plans before entering a position. RiskGuard never
          places orders — plans are saved, server-side validated against your risk profile, and
          tracked through execution to review.
        </p>
      </div>
      <ForexPlannerClient
        accounts={accounts}
        initialAccountId={selectedId}
        instruments={instruments}
        strategies={strategies}
        initialDashboard={JSON.parse(JSON.stringify(dashboard))}
        templates={JSON.parse(JSON.stringify(templates))}
      />
    </div>
  );
}
