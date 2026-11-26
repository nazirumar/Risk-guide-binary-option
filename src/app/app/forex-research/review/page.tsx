import { Suspense } from "react";
import { TradeReviewClient } from "@/components/research/TradeReviewClient";

export const dynamic = "force-dynamic";

/** Phase 12 — Visual trade review (§18) — reads runId/seq from the query. */
export default function TradeReviewPage() {
  return (
    <Suspense fallback={<div className="p-6 text-sm">Loading trade…</div>}>
      <TradeReviewClient />
    </Suspense>
  );
}
