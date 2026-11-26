import { BacktestHistoryClient } from "@/components/forex/BacktestHistoryClient";

export const dynamic = "force-dynamic";

/** Phase 11 — Strategy comparison lab (§15). */
export default function BacktestComparePage() {
  return <BacktestHistoryClient mode="compare" />;
}
