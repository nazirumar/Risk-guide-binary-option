import { requireUser } from "@/server/lib/require-user";
import { getScannerDashboard } from "@/server/lib/scanner";
import { ScannerDashboardClient } from "@/components/forex/scanner/ScannerDashboardClient";

/** Phase 17 — scanner dashboard. All rows are read through the user-scoped server reader. */
export default async function ScannerPage() {
  const { userId } = await requireUser();
  const data = await getScannerDashboard(userId);
  return <ScannerDashboardClient data={data} />;
}
