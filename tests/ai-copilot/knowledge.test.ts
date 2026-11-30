import { describe, expect, it } from "vitest";

import { COPILOT_KNOWLEDGE, searchCopilotKnowledge } from "@/lib/ai-copilot/knowledge";

describe("Copilot first-party knowledge index", () => {
  it("returns a bounded fixed index without embeddings or external text", () => {
    expect(COPILOT_KNOWLEDGE.length).toBeGreaterThan(0);
    expect(searchCopilotKnowledge("risk block", 2)).toHaveLength(2);
    expect(searchCopilotKnowledge("risk block", 2)[0].id).toBe("risk-authority");
  });

  it("handles empty and unrelated queries deterministically", () => {
    expect(searchCopilotKnowledge("", 3)).toEqual(COPILOT_KNOWLEDGE.slice(0, 3));
    expect(searchCopilotKnowledge("zzzznotfound", 3)).toEqual([]);
  });
});
