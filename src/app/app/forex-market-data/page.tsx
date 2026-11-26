import { MarketDataClient } from "@/components/market-data/MarketDataClient";

export const dynamic = "force-dynamic";

/** Phase 16 — Market Data Health Center (§16): providers, instruments,
 *  historical coverage, alerts, CSV import + provider settings (§17). */
export default function MarketDataPage() {
  return <MarketDataClient />;
}
