import { PeriodReportClient } from "@/components/journal/PeriodReportClient";

export const dynamic = "force-dynamic";

/** Phase 15 — weekly performance report (§15). */
export default function WeeklyReportPage() {
  return <PeriodReportClient kind="WEEKLY" />;
}
