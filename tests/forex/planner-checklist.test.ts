/**
 * Phase 7 — Checklist system tests (spec §7/§17).
 * The checklist is a discipline aid — scoring NEVER claims trade success.
 */
import { describe, it, expect } from "vitest";
import {
  DEFAULT_CHECKLIST_ITEMS,
  checklistCompletion,
  checklistCompletionByCategory,
  validateChecklistTemplate,
  buildChecklistSnapshot,
  CHECKLIST_CATEGORIES,
  type ChecklistResultSnapshot,
} from "@/lib/forex-planner";

describe("default checklist (§7)", () => {
  it("ships all four default categories with the spec items", () => {
    const categories = new Set(DEFAULT_CHECKLIST_ITEMS.map((i) => i.category));
    for (const c of ["MARKET_CONDITIONS", "SETUP_CONFIRMATION", "RISK_MANAGEMENT", "DISCIPLINE"]) {
      expect(categories.has(c as never)).toBe(true);
    }
    const labels = DEFAULT_CHECKLIST_ITEMS.map((i) => i.label);
    for (const expected of [
      "Higher-timeframe direction identified",
      "Entry is not impulsive",
      "Stop-loss defined",
      "Willing to accept the planned loss",
      "News risk checked",
    ]) {
      expect(labels).toContain(expected);
    }
  });

  it("has no duplicate default labels", () => {
    const labels = DEFAULT_CHECKLIST_ITEMS.map((i) => i.label.toLowerCase());
    expect(new Set(labels).size).toBe(labels.length);
  });
});

describe("completion scoring", () => {
  const results: ChecklistResultSnapshot[] = [
    { itemId: "1", category: "MARKET_CONDITIONS", label: "A", checked: true },
    { itemId: "2", category: "MARKET_CONDITIONS", label: "B", checked: false },
    { itemId: "3", category: "DISCIPLINE", label: "C", checked: true },
  ];

  it("scores checked/total as a percentage", () => {
    expect(checklistCompletion(results)).toEqual({
      total: 3,
      checked: 2,
      percent: 66.7,
      complete: false,
    });
  });

  it("is complete only when every item is checked", () => {
    const all = results.map((r) => ({ ...r, checked: true }));
    expect(checklistCompletion(all).complete).toBe(true);
    expect(checklistCompletion([]).complete).toBe(false); // empty is NOT complete
  });

  it("rolls up per category for the quality panel", () => {
    const byCat = checklistCompletionByCategory(results);
    expect(byCat).toHaveLength(2); // categories without items are dropped
    expect(byCat[0]).toMatchObject({ category: "MARKET_CONDITIONS", checked: 1, total: 2 });
    expect(byCat[1]).toMatchObject({ category: "DISCIPLINE", checked: 1, total: 1 });
  });
});

describe("template validation", () => {
  it("rejects empty templates and duplicate labels", () => {
    expect(validateChecklistTemplate([]).length).toBeGreaterThan(0);
    const dup = validateChecklistTemplate([
      { category: "DISCIPLINE", label: "Same", enabled: true, sortOrder: 0 },
      { category: "DISCIPLINE", label: "same", enabled: true, sortOrder: 1 },
    ]);
    expect(dup.some((i) => i.message.includes("Duplicate"))).toBe(true);
  });

  it("rejects empty and over-long labels", () => {
    expect(
      validateChecklistTemplate([{ category: "CUSTOM", label: "  ", enabled: true, sortOrder: 0 }])
        .length,
    ).toBeGreaterThan(0);
    expect(
      validateChecklistTemplate([
        { category: "CUSTOM", label: "x".repeat(201), enabled: true, sortOrder: 0 },
      ]).length,
    ).toBeGreaterThan(0);
  });

  it("accepts a valid custom template", () => {
    const issues = validateChecklistTemplate([
      { category: "CUSTOM", label: "My broker session times checked", enabled: true, sortOrder: 0 },
      { category: "RISK_MANAGEMENT", label: "Swap cost reviewed", enabled: false, sortOrder: 1 },
    ]);
    expect(issues).toHaveLength(0);
  });
});

describe("snapshot building", () => {
  const items = [
    { id: "a", category: "MARKET_CONDITIONS" as const, label: "HTF bias", enabled: true },
    { id: "b", category: "DISCIPLINE" as const, label: "Calm", enabled: false }, // disabled
    { id: "c", category: "RISK_MANAGEMENT" as const, label: "SL set", enabled: true },
  ];

  it("records only ENABLED items and the trader's answers (§11)", () => {
    const snap = buildChecklistSnapshot(items, ["a"]);
    expect(snap).toHaveLength(2);
    expect(snap.find((s) => s.itemId === "a")?.checked).toBe(true);
    expect(snap.find((s) => s.itemId === "c")?.checked).toBe(false);
    expect(snap.some((s) => s.itemId === "b")).toBe(false);
  });

  it("keeps every spec category reachable", () => {
    expect(CHECKLIST_CATEGORIES.length).toBe(5);
  });
});
