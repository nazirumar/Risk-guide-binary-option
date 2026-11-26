# Chart Drawing Tools

**Phase 12 — spec §15 — persisted, validated drawings**

## Toolbar

HLINE · VLINE · TRENDLINE · RAY · RECT · ZONE · TEXT · ARROW · FIB_RETRACE ·
FIB_EXTEND · RR_BOX (risk/reward box with configurable RR — risk leg red,
reward leg green). Two-point tools complete on the second click; HLINE/VLINE/
TEXT on the first; Esc/Cancel aborts.

## Editing & management

Saved drawings render on every matching chart; the drawing strip lists them
(kind + label + color) with a delete button; `updateDrawingAction` supports
shape/color/label/visibility edits; undo/redo is NOT implemented (listed
limitation) — deletion + re-creation covers correction.

## Persistence & scoping (§15)

Each drawing stores user, optional replay session, dataset, symbol, timeframe,
kind, shape, color, label, visibility. Drawings persist across sessions for the
same dataset+timeframe and are duplicated with a replay session copy.

## Safety (§22)

`shapeSchema` is a discriminated Zod union per kind (bounded point counts,
numeric ranges, text ≤ 200 chars) — drawings are NEVER arbitrary executable
content. Colors must match `#rrggbb`. Ownership is enforced on create (dataset

- optional session), update and delete (cross-user denial tested).
