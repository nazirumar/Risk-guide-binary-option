# Checklist System

**Phase 7 — spec §7/§8**

## What it is

A customizable pre-trade checklist that runs before a plan can be considered ready.
It is a **discipline aid**: checking every box never guarantees a profitable trade,
and neither the UI nor any document claims it does.

## Default template

On first use, every user gets a default template ("My pre-trade checklist") built from
`DEFAULT_CHECKLIST_ITEMS` (`src/lib/forex-planner/checklist.ts`) — 22 items in four
categories exactly as specified:

- **Market conditions** — HTF direction, market structure, liquidity, key levels,
  session appropriateness, news risk
- **Setup confirmation** — strategy identified, entry criteria, confirmation,
  invalidation level, not impulsive
- **Risk management** — stop-loss defined, risk % within limit, lot size calculated,
  RR checked, margin checked, existing open risk reviewed
- **Discipline** — not revenge trading, not overtrading, not chasing price, emotionally
  ready, willing to accept the planned loss

New app versions never rewrite a customized template — the defaults are seeded once.

## Customization (Checklists tab)

- Create additional templates, optionally **bound to a strategy** (`ChecklistTemplate.strategyId`)
- Add items to any category (the four defaults + `CUSTOM`)
- Enable/disable items — disabled items stay in the template and don't appear on plans
- Delete items and non-default templates (a template referenced by plans cannot be
  deleted, so historical snapshots always resolve)

Validation rules (pure function `validateChecklistTemplate`): non-empty, ≤100 items,
no empty/over-long labels, no duplicate labels (case-insensitive).

## Plans snapshot their answers (§11)

A plan stores WHICH items were presented (the enabled set at save time) and how the
trader answered — `TradePlan.checklistResults` =
`[{itemId, category, label, checked}]`. Editing the template later does NOT change
historical plans: the snapshot is self-contained. The template link
(`checklistTemplateId`, SetNull) is provenance only.

Scoring is pure (`checklistCompletion`): `{total, checked, percent, complete}` with a
per-category rollup for the plan-quality panel. Plans in READY/ACTIVE with incomplete
checklists surface in the dashboard's "Incomplete checklists" quality list.

## Setup labels (spec §8)

`SETUP_LABEL_SUGGESTIONS` (`src/lib/forex-planner/setup-labels.ts`) ships the optional
ICT/SMC vocabulary — HTF bias, liquidity sweep, PDH/PDL, PWH/PWL, Asia/London high-low,
premium/discount, order block, fair value gap, breaker block, MSS/CHOCH, BOS,
displacement, entry confirmation, invalidation — as clickable suggestion chips.

These are **planning labels, not automated chart signals**. The label field is free
text (≤80 chars) — one strategy is never hardcoded as mandatory, and traders document
their own rules in the plan notes.
