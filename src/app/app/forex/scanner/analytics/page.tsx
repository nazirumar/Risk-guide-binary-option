import { requireUser } from "@/server/lib/require-user";
import { getScannerAnalytics } from "@/server/lib/scanner";
import { ScannerAnalyticsClient } from "@/components/forex/scanner/ScannerAnalyticsClient";

/** Phase 17 — precomputed analytics, integrity warnings and lookahead checks. */
export default async function ScannerAnalyticsPage() {
  const { userId } = await requireUser();
  const analytics = await getScannerAnalytics(userId);
  return <ScannerAnalyticsClient analytics={analytics} />;
}
