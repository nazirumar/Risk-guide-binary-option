import { requireUser } from "@/server/lib/require-user";
import { getScannerWatchlists } from "@/server/lib/scanner";
import { ScannerWatchlistsClient } from "@/components/forex/scanner/ScannerWatchlistsClient";

/** Phase 17 — watchlist list/create/delete. */
export default async function ScannerWatchlistsPage() {
  const { userId } = await requireUser();
  const watchlists = await getScannerWatchlists(userId);
  return <ScannerWatchlistsClient watchlists={watchlists} />;
}
