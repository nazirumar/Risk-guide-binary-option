import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default function ScannerShortUrlPage() {
  redirect("/app/forex/scanner");
}
