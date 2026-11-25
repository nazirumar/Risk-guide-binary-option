/**
 * Phase 7 — Pre-trade checklist system (spec §7).
 *
 * Pure rules + the default template vocabulary. The DEFAULT categories and
 * items are shipped with the app; users can add categories/items, toggle
 * items and bind templates to strategies. Checklist completion is a
 * DISCIPLINE aid — it NEVER guarantees a profitable trade and this module
 * never claims it does.
 */

export const CHECKLIST_CATEGORIES = [
  "MARKET_CONDITIONS",
  "SETUP_CONFIRMATION",
  "RISK_MANAGEMENT",
  "DISCIPLINE",
  "CUSTOM",
] as const;

export type ChecklistCategory = (typeof CHECKLIST_CATEGORIES)[number];

export const CHECKLIST_CATEGORY_LABELS: Record<ChecklistCategory, string> = {
  MARKET_CONDITIONS: "Market conditions",
  SETUP_CONFIRMATION: "Setup confirmation",
  RISK_MANAGEMENT: "Risk management",
  DISCIPLINE: "Discipline",
  CUSTOM: "Custom",
};

export interface DefaultChecklistItem {
  category: ChecklistCategory;
  label: string;
}

/**
 * The default pre-trade checklist (spec §7) — seeded into the user's default
 * template on first use. The wording is editable afterwards; new app versions
 * never rewrite a user's customized template.
 */
export const DEFAULT_CHECKLIST_ITEMS: readonly DefaultChecklistItem[] = [
  // Market conditions
  { category: "MARKET_CONDITIONS", label: "Higher-timeframe direction identified" },
  { category: "MARKET_CONDITIONS", label: "Market structure understood" },
  { category: "MARKET_CONDITIONS", label: "Liquidity identified" },
  { category: "MARKET_CONDITIONS", label: "Key levels marked" },
  { category: "MARKET_CONDITIONS", label: "Trading session appropriate" },
  { category: "MARKET_CONDITIONS", label: "News risk checked" },
  // Setup confirmation
  { category: "SETUP_CONFIRMATION", label: "Strategy identified" },
  { category: "SETUP_CONFIRMATION", label: "Entry criteria satisfied" },
  { category: "SETUP_CONFIRMATION", label: "Confirmation present" },
  { category: "SETUP_CONFIRMATION", label: "Invalidation level defined" },
  { category: "SETUP_CONFIRMATION", label: "Entry is not impulsive" },
  // Risk management
  { category: "RISK_MANAGEMENT", label: "Stop-loss defined" },
  { category: "RISK_MANAGEMENT", label: "Risk percentage within limit" },
  { category: "RISK_MANAGEMENT", label: "Lot size calculated" },
  { category: "RISK_MANAGEMENT", label: "RR checked" },
  { category: "RISK_MANAGEMENT", label: "Margin checked" },
  { category: "RISK_MANAGEMENT", label: "Existing open risk reviewed" },
  // Discipline
  { category: "DISCIPLINE", label: "Not revenge trading" },
  { category: "DISCIPLINE", label: "Not overtrading" },
  { category: "DISCIPLINE", label: "Not chasing price" },
  { category: "DISCIPLINE", label: "Emotionally ready" },
  { category: "DISCIPLINE", label: "Willing to accept the planned loss" },
];

// ─── Snapshot scoring ────────────────────────────────────────────────────────

/** Shape stored on TradePlan.checklistResults (§11 "checklist results"). */
export interface ChecklistResultSnapshot {
  itemId: string | null;
  category: ChecklistCategory;
  label: string;
  checked: boolean;
}

export interface ChecklistCompletion {
  total: number;
  checked: number;
  /** 0–100, rounded to 1 decimal; 0 when there are no items. */
  percent: number;
  complete: boolean;
}

/**
 * Score a checklist snapshot. Only ENABLED items were presented to the user,
 * so the snapshot itself is the population; unchecked items lower the score.
 */
export function checklistCompletion(
  results: readonly ChecklistResultSnapshot[],
): ChecklistCompletion {
  const total = results.length;
  const checked = results.filter((r) => r.checked).length;
  const percent = total === 0 ? 0 : Math.round((checked / total) * 1000) / 10;
  return { total, checked, percent, complete: total > 0 && checked === total };
}

/** Per-category rollup for the plan-quality panel (§14). */
export function checklistCompletionByCategory(
  results: readonly ChecklistResultSnapshot[],
): { category: ChecklistCategory; label: string; checked: number; total: number }[] {
  return CHECKLIST_CATEGORIES.map((category) => {
    const rows = results.filter((r) => r.category === category);
    return {
      category,
      label: CHECKLIST_CATEGORY_LABELS[category],
      checked: rows.filter((r) => r.checked).length,
      total: rows.length,
    };
  }).filter((g) => g.total > 0);
}

// ─── Validation of user-edited templates ─────────────────────────────────────

export interface ChecklistItemInput {
  category: ChecklistCategory;
  label: string;
  enabled: boolean;
  sortOrder: number;
}

export interface ChecklistValidationIssue {
  index: number;
  message: string;
}

/**
 * Validate a template's items before persisting. A template must be non-empty
 * (otherwise the checklist is a silent no-op), labels must stay non-trivial
 * and within one template no label may repeat (duplication makes the score
 * meaningless).
 */
export function validateChecklistTemplate(
  items: readonly ChecklistItemInput[],
): ChecklistValidationIssue[] {
  const issues: ChecklistValidationIssue[] = [];
  if (items.length === 0) {
    issues.push({ index: -1, message: "A checklist template needs at least one item." });
  }
  if (items.length > 100) {
    issues.push({ index: -1, message: "A checklist template is limited to 100 items." });
  }
  const seen = new Set<string>();
  items.forEach((item, index) => {
    const label = item.label.trim();
    if (label.length === 0) {
      issues.push({ index, message: "Checklist item label cannot be empty." });
    }
    if (label.length > 200) {
      issues.push({ index, message: "Checklist item label is limited to 200 characters." });
    }
    const key = label.toLowerCase();
    if (seen.has(key)) {
      issues.push({ index, message: `Duplicate checklist item: "${label}".` });
    }
    seen.add(key);
  });
  return issues;
}

/** The snapshot of a plan's checklist at save time (§11) — order-stable. */
export function buildChecklistSnapshot(
  items: readonly { id: string; category: ChecklistCategory; label: string; enabled: boolean }[],
  checkedItemIds: readonly string[],
): ChecklistResultSnapshot[] {
  const checked = new Set(checkedItemIds);
  return items
    .filter((i) => i.enabled)
    .map((i) => ({
      itemId: i.id,
      category: i.category,
      label: i.label,
      checked: checked.has(i.id),
    }));
}
