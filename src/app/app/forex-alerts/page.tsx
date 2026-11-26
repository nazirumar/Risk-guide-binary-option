import { AlertHistoryClient } from "@/components/forex/AlertHistoryClient";

export const dynamic = "force-dynamic";

/**
 * Phase 10 — Alert history & investigation (§11): search, filters, detail with
 * escalation history and delivery records, acknowledge/resolve actions.
 */
export default function ForexAlertsPage() {
  return <AlertHistoryClient />;
}
