import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default async function ScannerCandidateShortUrlPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  redirect(`/app/forex/scanner/candidate/${encodeURIComponent(id)}`);
}
