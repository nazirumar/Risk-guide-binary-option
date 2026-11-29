import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default function ScannerHistoryShortUrlPage() {
  redirect("/app/forex/scanner/history");
}
