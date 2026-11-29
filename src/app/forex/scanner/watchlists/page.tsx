import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default function ScannerWatchlistsShortUrlPage() {
  redirect("/app/forex/scanner/watchlists");
}
