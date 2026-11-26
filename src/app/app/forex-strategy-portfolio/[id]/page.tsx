import { PortfolioDashboardClient } from "@/components/portfolio/PortfolioDashboardClient";

export const dynamic = "force-dynamic";

/** Phase 14 — portfolio dashboard (§18): overview/allocation/equity/drawdown/
 *  correlation/risk/attribution/experiments/robustness status. */
export default async function PortfolioDashboardPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <PortfolioDashboardClient portfolioId={id} />;
}
