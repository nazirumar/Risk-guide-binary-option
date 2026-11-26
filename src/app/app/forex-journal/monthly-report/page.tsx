import { PeriodReportClient } from "@/components/journal/PeriodReportClient";

export const dynamic = "force-dynamic";

/** Phase 15 — monthly performance report (§15). */
export default function MonthlyReportPage() {
  return <PeriodReportClient kind="MONTHLY" />;
}
