import { JournalRulebookClient } from "@/components/journal/JournalRulebookClient";

export const dynamic = "force-dynamic";

/** Phase 15 — personal trading rulebook (§12). Behavioral reminders; hard
 *  risk limits remain the authoritative RiskProfile engine. */
export default function JournalRulebookPage() {
  return <JournalRulebookClient />;
}
