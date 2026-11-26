/**
 * Phase 10 — Alert engine unit tests (spec §16: creation, deduplication,
 * cooldown, escalation, acknowledgement, resolution, re-triggering).
 * Pure — no DB.
 */
import { describe, it, expect } from "vitest";
import { planAlertActions, effectiveSeverity, ruleKeyOf } from "@/lib/monitoring/alert-engine";
import type { Detection, ExistingAlertRow, RuleEngineConfig } from "@/lib/monitoring/types";

const NOW = new Date("2026-12-01T12:00:00.000Z");

function detection(overrides: Partial<Detection> = {}): Detection {
  return {
    ruleKey: "MARGIN_LEVEL",
    severity: "MEDIUM",
    category: "MARGIN_RISK",
    title: "Margin level low",
    description: "Margin level 150% is below the configured 200%.",
    accountId: "acct-1",
    observedValue: { value: "150%", label: "margin level" },
    thresholdValue: { value: "200%", label: "configured floor" },
    dataSource: "MT5_SYNC",
    eventAt: "2026-12-01T11:59:00.000Z",
    dedupeKey: "MARGIN_LEVEL:acct-1",
    ...overrides,
  };
}

function rule(overrides: Partial<RuleEngineConfig> = {}): RuleEngineConfig {
  return {
    ruleKey: "MARGIN_LEVEL",
    enabled: true,
    severity: "MEDIUM",
    cooldownMinutes: 15,
    ...overrides,
  };
}

function existing(overrides: Partial<ExistingAlertRow> = {}): ExistingAlertRow {
  return {
    id: "alert-1",
    dedupeKey: "MARGIN_LEVEL:acct-1",
    status: "OPEN",
    severity: "MEDIUM",
    escalationLevel: 0,
    createdAt: "2026-12-01T11:30:00.000Z",
    updatedAt: "2026-12-01T11:30:00.000Z",
    ...overrides,
  };
}

describe("alert engine — creation & rules (§7)", () => {
  it("creates a new alert for a condition with no unresolved episode", () => {
    const plan = planAlertActions({
      detections: [detection()],
      existing: [],
      rules: new Map([["MARGIN_LEVEL", rule()]]),
      now: NOW,
    });
    expect(plan.creates).toHaveLength(1);
    expect(plan.creates[0].dedupeKey).toBe("MARGIN_LEVEL:acct-1");
  });

  it("effective severity is max(rule severity, detection severity)", () => {
    expect(effectiveSeverity("LOW", detection({ severity: "CRITICAL" }))).toBe("CRITICAL");
    expect(effectiveSeverity("CRITICAL", detection({ severity: "LOW" }))).toBe("CRITICAL");
    expect(effectiveSeverity("HIGH", detection({ severity: "MEDIUM" }))).toBe("HIGH");
  });

  it("DISABLED rules never alert (§5)", () => {
    const plan = planAlertActions({
      detections: [detection()],
      existing: [],
      rules: new Map([["MARGIN_LEVEL", rule({ enabled: false })]]),
      now: NOW,
    });
    expect(plan.creates).toHaveLength(0);
  });

  it("rules missing from the map never alert (fail-closed)", () => {
    const plan = planAlertActions({
      detections: [detection()],
      existing: [],
      rules: new Map(),
      now: NOW,
    });
    expect(plan.creates).toHaveLength(0);
  });

  it("ruleKeyOf extracts the rule from a dedupe key", () => {
    expect(ruleKeyOf("STOP_PROXIMITY:acct:12345")).toBe("STOP_PROXIMITY");
    expect(ruleKeyOf("garbage")).toBe("");
  });
});

describe("alert engine — deduplication & cooldown (§7)", () => {
  it("same unresolved condition inside cooldown → SUPPRESS (touch only)", () => {
    const plan = planAlertActions({
      detections: [detection()],
      existing: [existing({ updatedAt: "2026-12-01T11:50:00.000Z" })], // 10 min ago < 15 min cooldown
      rules: new Map([["MARGIN_LEVEL", rule()]]),
      now: NOW,
    });
    expect(plan.creates).toHaveLength(0);
    expect(plan.touches).toHaveLength(1);
    expect(plan.touches[0].kind).toBe("STILL_PRESENT");
    expect(plan.retriggers).toHaveLength(0);
  });

  it("same unresolved condition beyond cooldown → RETRIGGER (re-notify)", () => {
    const plan = planAlertActions({
      detections: [detection()],
      existing: [existing({ updatedAt: "2026-12-01T11:00:00.000Z" })], // 60 min ago > cooldown
      rules: new Map([["MARGIN_LEVEL", rule()]]),
      now: NOW,
    });
    expect(plan.touches).toHaveLength(0);
    expect(plan.retriggers).toHaveLength(1);
    expect(plan.retriggers[0].alertId).toBe("alert-1");
  });

  it("ACKNOWLEDGED alerts stay silent on retrigger EXCEPT critical severity (§7)", () => {
    const acked = existing({ status: "ACKNOWLEDGED", updatedAt: "2026-12-01T11:00:00.000Z" });
    const quiet = planAlertActions({
      detections: [detection({ severity: "MEDIUM" })],
      existing: [acked],
      rules: new Map([["MARGIN_LEVEL", rule({ severity: "MEDIUM" })]]),
      now: NOW,
    });
    expect(quiet.retriggers).toHaveLength(0);
    expect(quiet.touches).toHaveLength(1);

    const loud = planAlertActions({
      detections: [detection({ severity: "CRITICAL" })],
      existing: [
        existing({
          status: "ACKNOWLEDGED",
          severity: "CRITICAL",
          updatedAt: "2026-12-01T11:00:00.000Z",
        }),
      ],
      rules: new Map([["MARGIN_LEVEL", rule({ severity: "CRITICAL" })]]),
      now: NOW,
    });
    expect(loud.retriggers).toHaveLength(1);
  });
});

describe("alert engine — escalation (§7 step 4)", () => {
  it("more severe condition escalates (and notifies) even inside cooldown", () => {
    const plan = planAlertActions({
      detections: [detection({ severity: "CRITICAL", title: "Margin level critical" })],
      existing: [existing({ severity: "MEDIUM", updatedAt: "2026-12-01T11:59:00.000Z" })], // 1 min ago
      rules: new Map([["MARGIN_LEVEL", rule({ severity: "MEDIUM" })]]),
      now: NOW,
    });
    expect(plan.escalations).toHaveLength(1);
    expect(plan.escalations[0].from).toBe("MEDIUM");
    expect(plan.escalations[0].to).toBe("CRITICAL");
    expect(plan.touches).toHaveLength(0);
  });

  it("less severe detections of the same condition never downgrade", () => {
    const plan = planAlertActions({
      detections: [detection({ severity: "LOW" })],
      existing: [existing({ severity: "HIGH" })],
      rules: new Map([["MARGIN_LEVEL", rule({ severity: "LOW" })]]),
      now: NOW,
    });
    expect(plan.escalations).toHaveLength(0);
    expect(plan.creates).toHaveLength(0);
  });
});

describe("alert engine — resolution & re-trigger (§7 steps 5–6)", () => {
  it("conditions absent from the cycle are resolved", () => {
    const plan = planAlertActions({
      detections: [],
      existing: [existing()],
      rules: new Map([["MARGIN_LEVEL", rule()]]),
      now: NOW,
    });
    expect(plan.resolutions).toHaveLength(1);
    expect(plan.resolutions[0].alertId).toBe("alert-1");
  });

  it("resolved episodes do NOT suppress a new episode — a fresh CREATE starts (§7)", () => {
    // The engine only receives UNRESOLVED alerts; resolved ones are not passed in.
    const plan = planAlertActions({
      detections: [detection()],
      existing: [],
      rules: new Map([["MARGIN_LEVEL", rule()]]),
      now: NOW,
    });
    expect(plan.creates).toHaveLength(1);
  });

  it("mixed cycle: escalate one condition, resolve another, touch a third", () => {
    const plan = planAlertActions({
      detections: [
        detection({
          ruleKey: "MARGIN_LEVEL",
          dedupeKey: "MARGIN_LEVEL:acct-1",
          severity: "CRITICAL",
        }),
        detection({
          ruleKey: "FLOATING_LOSS",
          severity: "MEDIUM",
          category: "POSITION_RISK",
          title: "Floating loss",
          description: "loss",
          accountId: "acct-1",
          positionTicket: "t-9",
          dataSource: "MT5_SYNC",
          eventAt: "2026-12-01T12:00:00.000Z",
          dedupeKey: "FLOATING_LOSS:acct-1:t-9",
        }),
      ],
      existing: [
        existing({
          id: "a1",
          dedupeKey: "MARGIN_LEVEL:acct-1",
          severity: "MEDIUM",
          updatedAt: "2026-12-01T11:59:30.000Z",
        }),
        existing({ id: "a2", dedupeKey: "DAILY_LOSS:acct-1:2026-12-01", severity: "HIGH" }),
        existing({
          id: "a3",
          dedupeKey: "FLOATING_LOSS:acct-1:t-9",
          severity: "MEDIUM",
          updatedAt: "2026-12-01T11:58:00.000Z",
        }),
      ],
      rules: new Map([
        ["MARGIN_LEVEL", rule()],
        [
          "FLOATING_LOSS",
          { ruleKey: "FLOATING_LOSS", enabled: true, severity: "MEDIUM", cooldownMinutes: 30 },
        ],
        [
          "DAILY_LOSS",
          { ruleKey: "DAILY_LOSS", enabled: true, severity: "HIGH", cooldownMinutes: 30 },
        ],
      ]),
      now: NOW,
    });
    expect(plan.escalations.map((e) => e.alertId)).toEqual(["a1"]);
    expect(plan.touches.map((t) => t.alertId)).toEqual(["a3"]);
    expect(plan.resolutions.map((r) => r.alertId)).toEqual(["a2"]);
  });

  it("zero cooldown → every cycle re-triggers (user choice)", () => {
    const plan = planAlertActions({
      detections: [detection()],
      existing: [existing({ updatedAt: "2026-12-01T11:59:59.000Z" })],
      rules: new Map([["MARGIN_LEVEL", rule({ cooldownMinutes: 0 })]]),
      now: NOW,
    });
    expect(plan.retriggers).toHaveLength(1);
    expect(plan.touches).toHaveLength(0);
  });
});
