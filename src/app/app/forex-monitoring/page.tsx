import { MonitoringCenterClient } from "@/components/forex/MonitoringCenterClient";

export const dynamic = "force-dynamic";

/**
 * Phase 10 — Forex Monitoring Center (§8). The page itself loads nothing —
 * the client polls the ownership-scoped overview API (documented polling
 * transport; no WebSocket server exists in this deployment) and renders
 * freshness badges so stale data is never shown as live (§8E/§12).
 */
export default function ForexMonitoringPage() {
  return <MonitoringCenterClient />;
}
