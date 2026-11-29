import { requireUser } from "@/server/lib/require-user";
import { getMt5Overview } from "@/server/lib/mt5/queries";
import { Mt5ConnectionCenter } from "@/components/mt5/Mt5ConnectionCenter";

export const dynamic = "force-dynamic";

/**
 * Phase 6 — MT5 Connection Center (§15): connection status, account info,
 * live positions with risk, history import summary, sync controls and
 * diagnostics — with LIVE/RECENT/STALE freshness on every data section.
 */
export default async function Mt5Page() {
  const { userId } = await requireUser();
  const overview = await getMt5Overview(userId);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">MT5 Connection Center</h1>
        <p className="text-sm text-muted-foreground">
          Read-only MetaTrader 5 synchronization via a local connector — the integration can never
          place, modify or close orders.
        </p>
      </div>
      <Mt5ConnectionCenter overview={JSON.parse(JSON.stringify(overview))} />
    </div>
  );
}
