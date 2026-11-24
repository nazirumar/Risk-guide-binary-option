import { requireUser } from "@/server/lib/require-user";
import { getActiveAccount } from "@/server/actions/active-account";
import { db } from "@/lib/db";
import { getForexAnalytics, getForexPortfolio } from "@/server/lib/forex-journal-queries";
import { ForexAnalyticsClient } from "@/components/forex/ForexAnalyticsClient";

export const dynamic = "force-dynamic";

/**
 * Phase 5 — Forex analytics dashboard (§13/§14).
 * Server-computed bundle (metrics/breakdowns/equity/sessions/quality/
 * insights/portfolio); the client renders charts + tables with sample sizes.
 */
export default async function ForexAnalyticsPage({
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

  const bundle = accountId ? await getForexAnalytics(userId, accountId) : null;
  const portfolio = await getForexPortfolio(userId, one("target"));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Forex Analytics</h1>
        <p className="text-sm text-muted-foreground">
          Performance, risk-adjusted metrics and process quality — computed from your closed forex
          trades only.
        </p>
      </div>
      <ForexAnalyticsClient
        accounts={accounts}
        selectedAccountId={accountId}
        bundle={bundle ? JSON.parse(JSON.stringify(bundle)) : null}
        portfolio={portfolio ? JSON.parse(JSON.stringify(portfolio)) : null}
      />
    </div>
  );
}
