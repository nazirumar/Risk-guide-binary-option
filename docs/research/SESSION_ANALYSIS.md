# Session Analysis

**Phase 12 — spec §12 — session windows, shading and analytics**

## Configurable sessions (defaults)

| Session           | Timezone         | Local window |
| ----------------- | ---------------- | ------------ |
| Asia              | Asia/Tokyo       | 09:00–15:00  |
| London            | Europe/London    | 08:00–16:30  |
| New York          | America/New_York | 08:00–17:00  |
| London/NY overlap | Europe/London    | 13:00–16:30  |

Users can change timezone, start/end (HH:MM local), colors, visibility (§12).

## DST handling (§12 — hard requirement)

Session boundaries are computed per calendar day by measuring the IANA zone
offset AT the target instant (`Intl.DateTimeFormat` two-pass technique in
`zonedTimeToUtcMs`). **No fixed UTC offsets** — London 08:00 resolves to 08:00Z
in winter and 07:00Z during BST; New York 08:00 to 13:00Z / 12:00Z. Tests
assert both transitions. Sessions ending at/before their start roll past
midnight into the next local day.

## Analytics (from actual candles, §12)

Per session window: open/high/low/close, range (points, pip-size inferred from
price magnitude), direction (UP/DOWN/FLAT), post-session breakout
(HIGH/LOW — evidence AFTER the window, labeled as such), swept session high/low,
and an ATR-relative volatility ratio when an ATR value is supplied.

## Rendering

Session windows shade the chart background (`ChartBand`, configurable colors,
~7% opacity) with names; the workspace toggle enables/disables shading; session
level pairs also feed the liquidity module.
