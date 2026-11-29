import { requireUser } from "@/server/lib/require-user";
import { getScannerHistory } from "@/server/lib/scanner";
import { ScannerHistoryClient } from "@/components/forex/scanner/ScannerHistoryClient";

/** Phase 17 — candidate history with client-side status/decision/symbol/score filters. */
export default async function ScannerHistoryPage() {
  const { userId } = await requireUser();
  const candidates = await getScannerHistory(userId);
  return <ScannerHistoryClient candidates={candidates} />;
}
