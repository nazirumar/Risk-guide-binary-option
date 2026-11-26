import { ReplayClient } from "@/components/forex/ReplayClient";

export const dynamic = "force-dynamic";

/** Phase 11 — Historical replay (§14). */
export default async function ReplayPage({ params }: { params: Promise<{ datasetId: string }> }) {
  await params; // Next.js 16 async params — the client reads them via useParams
  return <ReplayClient />;
}
