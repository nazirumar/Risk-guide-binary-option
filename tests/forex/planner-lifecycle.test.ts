/**
 * Phase 7 — Lifecycle state machine tests (spec §6/§17).
 */
import { describe, it, expect } from "vitest";
import {
  canTransition,
  assertTransition,
  allowedNextStatuses,
  isTerminalStatus,
  EXPIRABLE_STATUSES,
  TradePlanLifecycleError,
  TRADE_PLAN_STATUSES,
  type TradePlanStatus,
} from "@/lib/forex-planner";

describe("trade plan lifecycle (§6)", () => {
  it("allows the main workflow DRAFT → READY → ACTIVE → EXECUTED → REVIEWED", () => {
    expect(canTransition("DRAFT", "READY")).toBe(true);
    expect(canTransition("READY", "ACTIVE")).toBe(true);
    expect(canTransition("ACTIVE", "EXECUTED")).toBe(true);
    expect(canTransition("EXECUTED", "REVIEWED")).toBe(true);
  });

  it("allows the alternative outcomes from ACTIVE", () => {
    expect(canTransition("ACTIVE", "MISSED")).toBe(true);
    expect(canTransition("ACTIVE", "CANCELLED")).toBe(true);
    expect(canTransition("ACTIVE", "EXPIRED")).toBe(true);
  });

  it("lets a BLOCKED plan return to DRAFT but never jump to ACTIVE", () => {
    expect(canTransition("BLOCKED", "DRAFT")).toBe(true);
    expect(canTransition("BLOCKED", "READY")).toBe(true); // via re-validation only
    expect(canTransition("BLOCKED", "ACTIVE")).toBe(false);
  });

  it("forbids every invalid transition (§17 matrix)", () => {
    expect(canTransition("DRAFT", "ACTIVE")).toBe(false);
    expect(canTransition("DRAFT", "EXECUTED")).toBe(false);
    expect(canTransition("READY", "EXECUTED")).toBe(false);
    expect(canTransition("MISSED", "ACTIVE")).toBe(false);
    expect(canTransition("CANCELLED", "READY")).toBe(false);
    expect(canTransition("EXPIRED", "READY")).toBe(false);
    expect(canTransition("REVIEWED", "DRAFT")).toBe(false);
    expect(canTransition("EXECUTED", "ACTIVE")).toBe(false);
  });

  it("assertTransition throws a lifecycle error with the allowed moves", () => {
    try {
      assertTransition("DRAFT", "EXECUTED");
      expect.unreachable("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(TradePlanLifecycleError);
      expect((e as TradePlanLifecycleError).code).toBe("INVALID_TRANSITION");
      expect((e as Error).message).toContain("DRAFT to EXECUTED");
    }
  });

  it("terminal statuses allow no further moves", () => {
    for (const s of ["MISSED", "CANCELLED", "EXPIRED", "REVIEWED"] as TradePlanStatus[]) {
      expect(isTerminalStatus(s)).toBe(true);
      expect(allowedNextStatuses(s).length).toBe(0);
    }
    expect(isTerminalStatus("ACTIVE")).toBe(false);
  });

  it("every declared status has transition rules (no holes)", () => {
    for (const s of TRADE_PLAN_STATUSES) {
      expect(Array.isArray(allowedNextStatuses(s))).toBe(true);
    }
  });

  it("expiration sweeps only live statuses", () => {
    expect(EXPIRABLE_STATUSES).toContain("ACTIVE");
    expect(EXPIRABLE_STATUSES).not.toContain("EXECUTED");
    expect(EXPIRABLE_STATUSES).not.toContain("EXPIRED");
  });
});
