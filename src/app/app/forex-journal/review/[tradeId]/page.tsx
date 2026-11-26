import { TradeReviewClient } from "@/components/journal/TradeReviewClient";

export const dynamic = "force-dynamic";

/** Phase 15 — trade review workspace (§3): structured 10-question workflow,
 *  plan-vs-actual, execution quality, mistakes, behavioral log, attachments. */
export default async function TradeReviewPage({
  params,
}: {
  params: Promise<{ tradeId: string }>;
}) {
  const { tradeId } = await params;
  return <TradeReviewClient tradeId={tradeId} />;
}
