# Trading Session Analytics

**Phase 5 · Modules: `src/lib/forex-analytics/sessions.ts` over the verified Phase 22 classifier (`src/lib/news/sessions.ts`)**

---

## 1. Why the Phase 22 classifier (and not new code)

The original app's Phase 22 shipped a unit-tested, DST-aware session engine using `Intl.DateTimeFormat` — London and New York windows follow LOCAL time (08:00–17:00), so UTC boundaries shift with BST/EDT transitions; Tokyo (09:00–18:00 JST) has no DST. Phase 5 reuses it verbatim (`classifyTradeBySession`, `SESSION_DEFINITIONS`) instead of duplicating the logic.

Sessions: `ASIAN`, `LONDON`, `NEW_YORK`, `ASIAN_LONDON_OVERLAP` (specificity wins first), `LONDON_NY_OVERLAP`, `OFF_HOURS`.

## 2. DST proof points (tested)

| Instant (UTC) | Winter                                          | Summer                                                           |
| ------------- | ----------------------------------------------- | ---------------------------------------------------------------- |
| 08:00         | ASIAN_LONDON_OVERLAP (London 08:00 GMT + Asian) | Asian only… (London opens 07:00 UTC)                             |
| 10:00         | LONDON                                          | LONDON                                                           |
| 12:30         | LONDON                                          | LONDON_NY_OVERLAP (NY opens 12:00 UTC in July, 13:00 in January) |
| 18:00         | NEW_YORK (London closed)                        | LONDON_NY_OVERLAP                                                |

No fixed UTC table anywhere — the boundary moves because the classifier formats the instant in the session's city timezone.

## 3. Custom session definitions (§11)

`CustomSessionDef { key, label, startMin, endMin }` — minutes from LOCAL midnight in the USER's timezone (from the account owner's profile; never the server's clock). Custom windows take precedence over the standard majors; wraps past midnight supported. Priority: standard overlaps → custom → standard majors → off-hours.

Example: "My morning" 08:00–12:00 for a Tokyo user classifies a 00:30 UTC trade (09:30 JST) as `MY_MORNING` even though the standard engine calls it ASIAN — both facts are preserved (custom when configured, standard otherwise).

## 4. Aggregates (with sample sizes)

`sessionBreakdown` groups closed trades by their session (the stored `session` column when journaled, otherwise resolved from `openedAt`) and reports per session: n, wins, losses, win rate, net P&L, avg R, expectancy, avg holding minutes — every row carries `lowSample` (n < 5) so the UI can never declare "the London session is profitable" off two trades. Sessions with zero trades are omitted; small samples are flagged, not hidden.

## 5. Limitations

- Classification uses the ENTRY time; a trade spanning sessions is attributed to its entry session (disclosed).
- Custom windows do not implement half-day/holiday market calendars.
- Weekends classify into the nearest window (crypto-style 24/5 forex covers them; Saturday trades land in the wrapping window when defined).
