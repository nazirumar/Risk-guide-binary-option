import { describe, expect, it } from "vitest";

import { parseSetupProposal } from "@/lib/ai-copilot/setup-proposal";

describe("Copilot setup proposal parser", () => {
  it("parses explicitly typed user notes", () => {
    expect(parseSetupProposal("LONG EURUSD entry 1.0842 SL 1.0820 0.10 lots")).toEqual({
      direction: "LONG",
      entryPrice: "1.0842",
      stopLossPrice: "1.0820",
      volumeLots: "0.10",
    });
  });

  it("supports shorthand and short proposals", () => {
    const parsed = parseSetupProposal("short @ 1.2650 stop 1.2680 volume 0.05");
    expect(parsed?.direction).toBe("SHORT");
    expect(parsed?.entryPrice).toBe("1.2650");
    expect(parsed?.volumeLots).toBe("0.05");
  });

  it("returns null when a required value is missing", () => {
    expect(parseSetupProposal("long entry 1.0842")).toBeNull();
    expect(parseSetupProposal("just explain equal highs")).toBeNull();
    expect(parseSetupProposal(null)).toBeNull();
  });
});
