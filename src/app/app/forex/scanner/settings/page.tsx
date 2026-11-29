import { requireUser } from "@/server/lib/require-user";
import { getScannerConfig } from "@/server/lib/scanner";
import { ScannerSettingsClient } from "@/components/forex/scanner/ScannerSettingsClient";

/** Phase 17 — master scanner configuration. */
export default async function ScannerSettingsPage() {
  const { userId } = await requireUser();
  const config = await getScannerConfig(userId);
  return <ScannerSettingsClient config={config} />;
}
