import { JournalCoachClient } from "@/components/journal/JournalCoachClient";

export const dynamic = "force-dynamic";

/** Phase 15 — evidence-based coaching (§13/§14): deterministic insights +
 *  AI narration over verified journal data (deterministic fallback). */
export default function JournalCoachPage() {
  return <JournalCoachClient />;
}
