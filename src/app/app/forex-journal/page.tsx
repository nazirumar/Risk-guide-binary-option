import { requireUser } from "@/server/lib/require-user";
import { getActiveAccount } from "@/server/actions/active-account";
import { db } from "@/lib/db";
import { listForexTrades, type ForexTradeListFilters } from "@/server/lib/forex-journal-queries";
import { ForexJournalClient, type JournalRow } from "@/components/forex/ForexJournalClient";

export const dynamic = "force-dynamic";

/**
 * Phase 5 — Forex Trade Journal (§7).
 * Server-loaded, ownership-scoped list + filters; the client renders the
 * table, detail drawer (executions/attachments/review/close), guided
 * create form and the strategy library manager.
 */
export default async function ForexJournalPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { userId } = await requireUser();
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);

  const accounts = await db.tradingAccount.findMany({
    where: { userId, isArchived: false, market: "FOREX" },
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true, currency: true },
  });
  const active = await getActiveAccount();
  const accountId = one("account") ?? active?.id ?? accounts[0]?.id ?? null;

  const strategies = await db.forexStrategy.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      name: true,
      isActive: true,
      preferredInstruments: true,
      preferredTimeframe: true,
    },
  });

  const filters: ForexTradeListFilters = {
    accountId: accountId ?? undefined,
    from: one("from") ? new Date(one("from") as string) : undefined,
    to: one("to") ? new Date(one("to") as string) : undefined,
    symbol: one("symbol"),
    direction:
      one("direction") === "LONG"
        ? ("LONG" as const)
        : one("direction") === "SHORT"
          ? ("SHORT" as const)
          : undefined,
    strategyId: one("strategy"),
    setupType: one("setupType"),
    session: one("session"),
    outcome:
      one("outcome") === "WIN"
        ? ("WIN" as const)
        : one("outcome") === "LOSS"
          ? ("LOSS" as const)
          : one("outcome") === "TIE"
            ? ("TIE" as const)
            : undefined,
    status: one("status"),
    tag: one("tag"),
  };
  const trades = accountId ? await listForexTrades(userId, filters) : [];

  const rows: JournalRow[] = trades.map((t) => ({
    id: t.id,
    accountId: t.tradingAccount.id,
    accountName: t.tradingAccount.name,
    currency: t.tradingAccount.currency,
    openedAt: t.openedAt.toISOString(),
    closedAt: t.closedAt?.toISOString() ?? null,
    symbol: t.asset,
    direction: t.forexDetail?.direction ?? "LONG",
    volumeLots: t.forexDetail ? Number(t.forexDetail.volumeLots) : 0,
    entryPrice: t.forexDetail ? Number(t.forexDetail.entryPrice) : null,
    stopLoss: t.forexDetail?.stopLoss != null ? Number(t.forexDetail.stopLoss) : null,
    takeProfit: t.forexDetail?.takeProfit != null ? Number(t.forexDetail.takeProfit) : null,
    status: t.forexDetail?.status ?? "OPEN",
    realizedPnl: t.forexDetail?.realizedPnl != null ? Number(t.forexDetail.realizedPnl) : null,
    realizedPips: t.forexDetail?.realizedPips ?? null,
    rMultiple: t.forexDetail?.rMultiple ?? null,
    strategyName: t.forexDetail?.strategy?.name ?? null,
    setupType: t.forexDetail?.setupType ?? null,
    session: t.forexDetail?.session ?? null,
    tags: t.forexDetail?.tags ?? [],
    setupNotes: t.setupNotes,
    setupQuality: t.forexDetail?.setupQuality ?? null,
    executionQuality: t.forexDetail?.executionQuality ?? null,
    disciplineScore: t.forexDetail?.disciplineScore ?? null,
    followedPlan: t.followedPlan,
    entryScreenshotUrl: t.forexDetail?.entryScreenshotUrl ?? null,
    exitScreenshotUrl: t.forexDetail?.exitScreenshotUrl ?? null,
  }));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Forex Trade Journal</h1>
        <p className="text-sm text-muted-foreground">
          Record trades, manage partial closes, review execution quality — performance and process
          quality stay separate.
        </p>
      </div>
      {/* Phase 15 — advanced journal hub (§19). */}
      <nav
        aria-label="Advanced journal"
        className="flex flex-wrap items-center gap-x-2 gap-y-2 rounded-lg border border-border bg-muted/30 px-4 py-3 text-sm"
      >
        <span className="font-semibold text-muted-foreground">Advanced tools:</span>
        <a
          className="rounded-md px-2 py-1 font-medium text-primary hover:bg-primary/10"
          href="/app/forex-journal/analytics"
        >
          Analytics
        </a>
        <a
          className="rounded-md px-2 py-1 font-medium text-primary hover:bg-primary/10"
          href="/app/forex-journal/behavior"
        >
          Behavior
        </a>
        <a
          className="rounded-md px-2 py-1 font-medium text-primary hover:bg-primary/10"
          href="/app/forex-journal/daily-review"
        >
          Daily/Weekly/Monthly review
        </a>
        <a
          className="rounded-md px-2 py-1 font-medium text-primary hover:bg-primary/10"
          href="/app/forex-journal/weekly-report"
        >
          Weekly report
        </a>
        <a
          className="rounded-md px-2 py-1 font-medium text-primary hover:bg-primary/10"
          href="/app/forex-journal/monthly-report"
        >
          Monthly report
        </a>
        <a
          className="rounded-md px-2 py-1 font-medium text-primary hover:bg-primary/10"
          href="/app/forex-journal/rulebook"
        >
          Rulebook
        </a>
        <a
          className="rounded-md px-2 py-1 font-medium text-primary hover:bg-primary/10"
          href="/app/forex-journal/coach"
        >
          Coach
        </a>
        <a
          className="rounded-md px-2 py-1 font-medium text-primary hover:bg-primary/10"
          href="/app/mt5"
        >
          MT5 sync &amp; reconciliation
        </a>
      </nav>
      <ForexJournalClient
        accounts={accounts}
        strategies={strategies}
        rows={rows}
        selectedAccountId={accountId}
        filters={
          Object.fromEntries(Object.entries(sp).filter(([, v]) => typeof v === "string")) as Record<
            string,
            string
          >
        }
      />
    </div>
  );
}
