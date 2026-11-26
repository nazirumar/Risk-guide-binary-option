# Historical Market Replay

**Phase 12 — spec §4 — interactive candle-by-candle replay**

## Sessions (`ResearchSession`)

A session preserves: user, dataset reference + symbol/timeframe snapshot,
mode (`CHART | REPLAY | BLIND | REVEALED`), `startIndex`, `currentIndex`,
`totalCandles`, replay speed, optional strategy + params, window dates, and
all owned drawings/notes/simulated trades. Datasets are referenced WITHOUT a
FK: if the dataset is deleted the session survives and the UI explains that
replay cannot be reproduced (§17) — drawings/notes/trades stay visible.

## Controls

Play / pause / resume (interval timer at the selected speed), step forward ±1
(backward clamps to `startIndex`), reset (re-restore at `startIndex`), speeds
**0.25x / 0.5x / 1x / 2x / 5x / 10x** (4000…100 ms per candle), jump via
stepping, save progress (`currentIndex` persisted), session start = the
session's `startIndex`.

## Blind-safe data path

- Restore: candles `[max(0, cursor−window+1)..cursor]` — server-enforced.
- Step: advances the cursor, returns ONLY the newly revealed candles
  (`(previous cursor, new cursor]`), resolves simulated trades against them.
- The frontend accumulates revealed candles into its chart window; it never
  holds data beyond the cursor until the server sends it.

## Deterministic restoration (§17)

State = dataset content + cursor + mode + speed + strategy params. Restore
re-fetches the window at the cursor; drawings/notes/trades come from rows.
Because the analysis engine is pure, the same cursor reproduces the same
overlays byte-for-byte.

## Session management (§17)

Save · resume (restore) · rename · duplicate (copies drawings + notes) ·
archive · delete (cascades owned drawings/notes/trades) — all ownership-checked
(integration-tested).
