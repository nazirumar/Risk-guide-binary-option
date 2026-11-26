# Realtime Updates

**Phase 10 — spec §9 — transport decision: documented polling fallback**

## Why polling

The repository has NO WebSocket/socket.io infrastructure (verified at the
pre-implementation gate: no socket server, no client transport, no custom Node
server — the Next.js standalone build serves HTTP only). Spec §9 requires
authenticated connections, user-channel isolation, reconnection handling and
zero cross-user leakage; building a NEW WebSocket server would duplicate
infrastructure and add a deployment surface the platform does not currently
operate. Per spec ("If WebSockets are unavailable or unreliable, provide a
documented polling fallback"), Phase 10 ships **server-authoritative polling**.

## How it works

- `MonitoringCenterClient` polls `GET /api/forex/monitoring/overview` every
  **15 s** while the tab is visible (`document.visibilityState` gate); polling
  pauses when hidden.
- `AlertHistoryClient` re-fetches on filter changes; acknowledge/resolve
  re-queries immediately.
- The endpoint is fully ownership-scoped (session user only) — there is no
  channel to leak: every response contains ONLY the caller's data.
- `cache: "no-store"` — no stale caching layer between the DB and the screen.

## Stale-state handling (§9/§12)

- Every overview response carries `freshness` (LIVE/RECENT/STALE/UNKNOWN),
  `ageSeconds`, `isStale` per account and the last cron cycle status.
- A failed poll keeps the LAST GOOD state on screen and shows an explicit
  "poll failed — showing last known state" badge; it never fakes liveness.
- Stale MT5 data renders a red "STALE — not live" badge next to the account
  (§8E: never display cached data as live data).

## Event ordering

Ordering within a poll response is DB-ordered (alerts by `updatedAt desc`,
positions by `openTime asc`); the UI replaces state wholesale, so no client-side
ordering bugs can appear. New alerts appear on the next poll (≤15 s latency).

## Migration path to WebSockets

If a socket layer is added later, the same overview/alert endpoints become the
payload builders for user-room events (`user:{id}`); the client hook is the only
file to change. The polling fallback stays as the reconnect-safe default.
