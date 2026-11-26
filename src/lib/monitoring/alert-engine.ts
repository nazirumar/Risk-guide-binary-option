/**
 * Phase 10 — Alert engine core (spec §6/§7).
 *
 * PURE + DETERMINISTIC: given this cycle's detections, the existing unresolved
 * alerts and the user's rule configs, plans the exact persistence actions:
 *
 *   1. New condition → CREATE (with its dedupeKey).
 *   2. Same unresolved condition, higher severity → ESCALATE (notify).
 *   3. Same unresolved condition within cooldown → TOUCH (suppress notify).
 *   4. Same unresolved condition beyond cooldown → RETRIGGER (re-notify).
 *   5. Condition absent from this cycle → RESOLVE (with note).
 *   6. After resolution, the condition re-appears → CREATE again (new episode).
 *
 * Critical events are never silently discarded: escalation always notifies,
 * and acknowledged alerts still escalate/retrigger-notify when CRITICAL.
 */
import type { AlertPlan, Detection, ExistingAlertRow, RuleEngineConfig, Severity } from "./types";
import { SEVERITY_RANK } from "./types";

/** Effective severity = max(user's rule severity, detection's proposed). */
export function effectiveSeverity(ruleSeverity: Severity, detection: Detection): Severity {
  return SEVERITY_RANK[ruleSeverity] >= SEVERITY_RANK[detection.severity]
    ? ruleSeverity
    : detection.severity;
}

const RULE_KEY_RE = /^[A-Z_]+:/;
export function ruleKeyOf(dedupeKey: string): string {
  return dedupeKey.match(RULE_KEY_RE)?.[0].replace(":", "") ?? "";
}

export function planAlertActions(args: {
  detections: Detection[];
  /** Unresolved (OPEN/ACKNOWLEDGED) alerts for this user. */
  existing: ExistingAlertRow[];
  rules: Map<string, RuleEngineConfig>;
  now: Date;
}): AlertPlan {
  const { detections, existing, rules, now } = args;
  const nowMs = now.getTime();
  const plan: AlertPlan = {
    creates: [],
    escalations: [],
    touches: [],
    retriggers: [],
    resolutions: [],
  };

  const byKey = new Map(existing.map((a) => [a.dedupeKey, a]));
  const seenKeys = new Set<string>();

  // Same-cycle dedupe: several monitors may report the SAME condition key
  // (e.g. account + position staleness). Keep the most severe observation.
  const byDedupe = new Map<string, Detection>();
  for (const d of detections) {
    const prev = byDedupe.get(d.dedupeKey);
    if (!prev || SEVERITY_RANK[d.severity] > SEVERITY_RANK[prev.severity])
      byDedupe.set(d.dedupeKey, d);
  }

  for (const d of byDedupe.values()) {
    const rule = rules.get(d.ruleKey);
    if (!rule || !rule.enabled) continue; // disabled rules never alert
    seenKeys.add(d.dedupeKey);

    const severity = effectiveSeverity(rule.severity, d);
    const existingAlert = byKey.get(d.dedupeKey);

    if (!existingAlert) {
      // No unresolved episode — resolved episodes stay resolved and a new
      // detection starts a fresh episode (§7 step 6, re-trigger after resolve).
      plan.creates.push({ ...d, severity });
      continue;
    }

    const isEscalation = SEVERITY_RANK[severity] > SEVERITY_RANK[existingAlert.severity];
    const cooldownMs = rule.cooldownMinutes * 60_000;
    const sinceUpdateMs = nowMs - new Date(existingAlert.updatedAt).getTime();

    if (isEscalation) {
      // §7 step 4 — escalate (always notifies, even when acknowledged).
      plan.escalations.push({
        alertId: existingAlert.id,
        from: existingAlert.severity,
        to: severity,
        detection: { ...d, severity },
      });
      continue;
    }

    const notifiedAlready = sinceUpdateMs < cooldownMs;
    if (notifiedAlready) {
      // §7 step 3 — suppress during cooldown; keep the audit trail (§7).
      plan.touches.push({
        alertId: existingAlert.id,
        detection: { ...d, severity },
        kind: "STILL_PRESENT",
      });
      continue;
    }

    // §7 step 6 — beyond cooldown, re-notify the SAME condition. Acknowledged
    // alerts stay silent EXCEPT for CRITICAL severity (never discarded silently).
    if (existingAlert.status === "ACKNOWLEDGED" && severity !== "CRITICAL") {
      plan.touches.push({
        alertId: existingAlert.id,
        detection: { ...d, severity },
        kind: "STILL_PRESENT",
      });
      continue;
    }
    plan.retriggers.push({ alertId: existingAlert.id, detection: { ...d, severity } });
  }

  // §7 step 5 — resolve unresolved alerts whose condition is absent this cycle.
  for (const alert of existing) {
    if (!seenKeys.has(alert.dedupeKey)) {
      plan.resolutions.push({
        alertId: alert.id,
        note: "Condition no longer present in the monitoring cycle — auto-resolved.",
      });
    }
  }

  return plan;
}
