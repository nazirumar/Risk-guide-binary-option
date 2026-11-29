import { notFound } from "next/navigation";

import { requireUser } from "@/server/lib/require-user";
import { getScannerWatchlist } from "@/server/lib/scanner";
import { ScannerWatchlistDetailClient } from "@/components/forex/scanner/ScannerWatchlistDetailClient";

/** Phase 17 — single watchlist detail. Next.js 16 params are awaited. */
export default async function ScannerWatchlistDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { userId } = await requireUser();
  const { id } = await params;
  const watchlist = await getScannerWatchlist(userId, id);
  if (!watchlist) notFound();
  return <ScannerWatchlistDetailClient watchlist={watchlist} />;
}
