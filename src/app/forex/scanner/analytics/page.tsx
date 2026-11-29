import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default function ScannerAnalyticsShortUrlPage() {
  redirect("/app/forex/scanner/analytics");
}
