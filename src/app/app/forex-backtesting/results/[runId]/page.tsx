import { BacktestResultsClient } from "@/components/forex/BacktestResultsClient";

export const dynamic = "force-dynamic";

/** Phase 11 — Backtest results dashboard (§13). */
export default async function BacktestResultsPage({
  params,
}: {
  params: Promise<{ runId: string }>;
}) {
  await params; // Next.js 16 async params — the client reads them via useParams
  return <BacktestResultsClient />;
}
