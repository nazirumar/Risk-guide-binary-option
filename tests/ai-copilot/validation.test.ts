import { describe, expect, it } from "vitest";

import {
  copilotAttachmentSchema,
  copilotContextSchema,
  copilotSendMessageSchema,
  copilotSettingsSchema,
  parseEvidenceStatus,
  parseMode,
  parseSetupAssessment,
  parseTask,
  parseToolArgs,
} from "@/lib/ai-copilot/validation";
import { DEFAULT_COPILOT_SETTINGS } from "@/lib/ai-copilot/constants";

describe("Copilot validation", () => {
  it("accepts a bounded message request", () => {
    const parsed = copilotSendMessageSchema.safeParse({
      content: "What does the stored H4 structure show?",
      mode: "STANDARD",
      task: "MARKET_ANALYSIS",
      context: { instrument: "EURUSD", timeframes: ["D1", "H4"] },
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects empty content, unknown tasks, and invalid symbols", () => {
    expect(
      copilotSendMessageSchema.safeParse({ content: "", mode: "QUICK", task: "GENERAL" }).success,
    ).toBe(false);
    expect(
      copilotSendMessageSchema.safeParse({ content: "hi", mode: "QUICK", task: "TRADE_EXECUTION" })
        .success,
    ).toBe(false);
    expect(copilotContextSchema.safeParse({ instrument: "EUR USD; DROP TABLE" }).success).toBe(
      false,
    );
  });

  it("validates tool arguments by tool name", () => {
    expect(
      parseToolArgs("market.candles", { symbol: "EURUSD", timeframe: "H4", limit: 12 }).success,
    ).toBe(true);
    expect(
      parseToolArgs("market.candles", { symbol: "EURUSD", timeframe: "H4", limit: 999 }).success,
    ).toBe(false);
    expect(
      parseToolArgs("risk.evaluate", {
        accountId: "acc_1",
        symbol: "EURUSD",
        direction: "LONG",
        entryPrice: "1.0842",
        volumeLots: "0.10",
      }).success,
    ).toBe(true);
  });

  it("validates settings, images, and controlled parser fallbacks", () => {
    expect(copilotSettingsSchema.safeParse(DEFAULT_COPILOT_SETTINGS).success).toBe(true);
    expect(
      copilotAttachmentSchema.safeParse({
        fileName: "chart.png",
        mimeType: "image/png",
        size: 1000,
        base64: "a".repeat(1000),
      }).success,
    ).toBe(true);
    expect(parseMode("UNKNOWN")).toBe("STANDARD");
    expect(parseTask("UNKNOWN")).toBe("GENERAL");
    expect(parseEvidenceStatus("UNKNOWN_STATUS")).toBe("UNKNOWN");
    expect(parseSetupAssessment("GUARANTEED WIN")).toBe("INSUFFICIENT DATA");
  });
});
