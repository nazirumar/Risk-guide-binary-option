import { notFound } from "next/navigation";

import { requireUser } from "@/server/lib/require-user";
import { getScannerCandidate } from "@/server/lib/scanner";
import { ScannerCandidateDetailClient } from "@/components/forex/scanner/ScannerCandidateDetailClient";

/** Phase 17 — fully disclosed candidate detail. Next.js 16 params are awaited. */
export default async function ScannerCandidateDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { userId } = await requireUser();
  const { id } = await params;
  const candidate = await getScannerCandidate(userId, id);
  if (!candidate) notFound();
  return <ScannerCandidateDetailClient candidate={candidate} />;
}
