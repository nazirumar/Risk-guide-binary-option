# Research Notes

**Phase 12 — spec §16 — structured, private, user-owned annotations**

## Anchors

A note can attach to a candle/timestamp (time + optional price), a price level,
a chart region (time range), a session, a simulated trade (`replaySessionId`),
or a backtest trade (`tradeRunId` + `tradeSeq` — the review workflow, §18).

## Content

Free text (≤5000 chars) + up to 12 tags from the suggested set (Good setup, Bad
setup, Mistake, Missed entry, Liquidity, MSS, FVG, Order Block, News,
Psychology, Risk, Review — the same `RESEARCH_TAGS` const drives the UI and
validation). Markdown is rendered as PLAIN TEXT (no HTML injection surface).

## Operations

Create · edit (body/tags) · delete · search (`listNotesAction` with substring
search, tag filter, dataset/session/trade scoping — take ≤ 200). All notes are
PRIVATE and user-owned: every action filters by `userId` and cross-user
edits/deletes are denied (integration-tested).

## Workflow integration

- Workspace: notes panel per dataset (create with tag chips, delete).
- Trade review: the checklist (§18) saves as a note anchored to the trade;
  recorded notes never change trade outcomes (§18).
- Dashboard: recent notes surface with symbol + tags.
