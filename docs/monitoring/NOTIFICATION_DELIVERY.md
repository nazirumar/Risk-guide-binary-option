# Notification Delivery

**Phase 10 — spec §10 — honest delivery bookkeeping**

## Channels

- **In-app** (always available): rows in the existing `Notification` table with
  `type = MONITORING_<RULE_KEY>` and a `[SEVERITY]` title prefix. Per-rule
  `channels.inApp` governs dispatch.
- **Email** (per-rule opt-in): the existing `sendEmail` provider; requires the
  user's account address. A provider response WITHOUT a message id is recorded
  as **FAILED** ("provider returned no confirmation") — never as sent.
- **Telegram** (per-rule opt-in): the existing `sendTelegramAlertAction`; the
  result must be `ok` AND `delivered !== false` to count as SENT.

Browser notifications are not wired (no service-worker push infra in this
deployment) — documented as a limitation, not pretended.

## Quiet hours (§10)

`MonitoringConfiguration.quietHours = { start, end, timezone }` suppresses
non-critical notifications during the window (Intl-based timezone math with a
UTC fallback). CRITICAL alerts bypass quiet hours unless
`criticalBypassQuietHours = false`. Suppressed attempts are recorded as
SKIPPED with the reason.

## Delivery records (`NotificationDelivery`)

EVERY attempt is recorded: `SENT` (with the in-app notification id when
applicable) / `FAILED` (with the provider error) / `SKIPPED` (with the reason,
e.g. "quiet hours active", "no email address on file"). The alert's detail view
lists its deliveries — the UI never claims a delivery the provider did not
confirm (§10).

## Secrets

SMTP and Telegram credentials stay server-side (existing providers). The
frontend never sees tokens, and per-rule channel flags are the only exposure
control the client has.
