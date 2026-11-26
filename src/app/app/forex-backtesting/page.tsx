import { requireUser } from "@/server/lib/require-user";
import { listRuns as runSummaries } from "@/server/lib/backtesting/runner";
import { BacktestingDataClient } from "@/components/forex/BacktestingDataClient";

export const dynamic = "force-dynamic";

/**
 * Phase 11 — Backtesting Lab hub: ownership-verified entry that loads the data
 * center (datasets) with links to builder/results/replay/compare/history.
 */
export default async function BacktestingLabPage() {
  const { userId } = await requireUser();
  await runSummaries(userId);
  return <BacktestingDataClient />;
}
