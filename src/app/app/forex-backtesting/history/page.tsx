import { BacktestHistoryClient } from "@/components/forex/BacktestHistoryClient";

export const dynamic = "force-dynamic";

/** Phase 11 — Backtest history (§17). */
export default function BacktestHistoryPage() {
  return <BacktestHistoryClient mode="history" />;
}
