import { RobustnessReportClient } from "@/components/portfolio/RobustnessReportClient";

export const dynamic = "force-dynamic";

/** Phase 14 — robustness report detail (§15: 18 sections). */
export default async function RobustnessReportPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <RobustnessReportClient reportId={id} />;
}
