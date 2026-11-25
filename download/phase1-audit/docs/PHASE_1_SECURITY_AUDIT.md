# Phase 1 — Security Audit

**Commit audited:** `18a5889` · **Date:** 2026-11-24 · **Method:** every API route handler (`src/app/api/**/route.ts`, 25 files), every server-action module (`src/server/actions/`, 37 files), auth configuration (`src/lib/auth.ts`), middleware (`src/proxy.ts`), webhook/telegram/billing providers, upload/storage paths, cron routes, and next.config headers were inspected. **The three highest-severity findings were independently re-verified by reading the cited code directly.** No vulnerability is claimed without quoted evidence. No exploitation was performed against any live system; "reproduction scenario" describes the request shape only.

---

## 1. Verified security posture (what is demonstrably right)

| Control                                                                                                                                                                                                                                                                                                                                         | Evidence                                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Password hashing argon2id + timing equalizer (dummy-hash verify when user not found)                                                                                                                                                                                                                                                            | `src/lib/auth.ts:148-193` (quote verified: `const hashToVerify = user?.passwordHash ?? dummyHash`, :172-174)                                                                                                                                                                         |
| Login blocked until email verified; generic errors                                                                                                                                                                                                                                                                                              | `auth.ts:176-185`                                                                                                                                                                                                                                                                    |
| Google OAuth: `email_verified` enforced, `allowDangerousEmailAccountLinking: false`, manual pre-link to existing verified email                                                                                                                                                                                                                 | `auth.ts:200-212`, `auth.ts:225-239`                                                                                                                                                                                                                                                 |
| JWT sessions, 30-day maxAge; Phase-25 `sessionVersion` re-checked every 60 s → token stripped on mismatch or deleted user                                                                                                                                                                                                                       | `auth.ts:127-132`, `auth.ts:371-392`                                                                                                                                                                                                                                                 |
| Per-request DB re-validation in `requireUser()` (emailVerified + isOnboarded gates)                                                                                                                                                                                                                                                             | `src/server/lib/require-user.ts:48-86`                                                                                                                                                                                                                                               |
| Route gating via Next.js 16 `proxy.ts` (formerly middleware.ts): `/app/*` requires token; onboarding redirect logic                                                                                                                                                                                                                             | `src/proxy.ts:23-82` — note: contrary to SECURITY.md's "Future Hardening" note, this already exists                                                                                                                                                                                  |
| **Cross-user isolation: consistently excellent.** All 37 server-action modules scoped with `findFirst({id, userId})` / `where: {userId}` / ownership helpers; bulk delete verifies id-count equality; export/backup every query userId-scoped; restore writes only to caller's rows. Zero missing-ownership findings on user-facing record ids. | Representative quotes: trades.ts:60-62 (`verifyTradeOwnership`), transactions.ts:38 (`verifyOwnership` helper), accounts.ts:192, coach.ts:198, statement-import.ts:402-410, strategies.ts:96, withdrawals.ts:122/136, lockout.ts:109, notifications.ts:50, market-favorites.ts:33-38 |
| Security headers on all routes (nosniff, DENY frames, strict referrer, permissions lock-down, HSTS 1y subdomains)                                                                                                                                                                                                                               | `next.config.ts:23-30`                                                                                                                                                                                                                                                               |
| Server-action CSRF: framework origin checks + explicit allowlist                                                                                                                                                                                                                                                                                | `next.config.ts:4-11`                                                                                                                                                                                                                                                                |
| Server-side Zod validation on every action; payout constrained to 0..1                                                                                                                                                                                                                                                                          | `src/lib/validation.ts` (193-237 verified)                                                                                                                                                                                                                                           |
| Rate limits on auth-sensitive flows (login/register/forgot/reset/verify, Google sign-in) via Upstash-backed limiter                                                                                                                                                                                                                             | `src/lib/rate-limit.ts`, `auth.ts:232-239`                                                                                                                                                                                                                                           |
| Webhook idempotency (ProcessedEvent unique per provider+eventId)                                                                                                                                                                                                                                                                                | `schema.prisma:1248-1258`                                                                                                                                                                                                                                                            |
| Paystack signature: HMAC-SHA512 + `timingSafeEqual`                                                                                                                                                                                                                                                                                             | `src/lib/billing/provider.ts:213-217`                                                                                                                                                                                                                                                |
| Telegram webhook route compares secret header timing-safely **before** parsing body                                                                                                                                                                                                                                                             | `src/app/api/telegram/webhook/route.ts:26-29`                                                                                                                                                                                                                                        |
| Statement upload validation (type allowlist CSV/PDF/PNG/JPEG/WebP + size cap)                                                                                                                                                                                                                                                                   | `src/lib/import/statement.ts:54-66`                                                                                                                                                                                                                                                  |

## 2. Findings

Severity scale: CRITICAL / HIGH / MEDIUM / LOW / INFORMATIONAL. Status: all findings below are **verified in code** at the stated commit.

### F1 — HIGH — All 14 cron endpoints are unauthenticated when `CRON_SECRET` is unset

- **Where:** every route in `src/app/api/cron/*/route.ts` (14 routes). Representative verified quote, `src/app/api/cron/expire-lockouts/route.ts:39-47`:
  ```ts
  const expected = process.env.CRON_SECRET;
  // If CRON_SECRET isn't set in env, allow without auth (dev convenience —
  // prod MUST set CRON_SECRET).
  if (expected) {
    const provided = authHeader === `Bearer ${expected}` || token === expected;
  ```
  There is no `else` — when the env var is absent the handler proceeds.
- **Why it's live:** `docker-compose.yml:53` ships `CRON_SECRET: ${CRON_SECRET:-}` — i.e. empty by default in the documented self-host path; `.env.example:53` also ships `CRON_SECRET=""`.
- **Impact:** anonymous GETs can trigger AI weekly-review generation for all users (Groq spend), billing-grace expiry, withdrawal-reminder emails, Telegram daily summaries, market-provider hammering (cost amplification), lockout expiry, news refresh. Not a data-integrity or isolation breach (no user data is returned), hence HIGH not CRITICAL.
- **Repro (shape only):** `GET /api/cron/withdrawal-reminders` with no auth header against a deployment lacking `CRON_SECRET` → 200 + reminders sent.
- **Secondary (LOW):** secret accepted via `?token=` query param (leaks into access logs) and compared with `===` (not timing-safe).
- **Fix:** fail closed — `if (!expected) return 503;` — drop the query-param path or keep it behind the same secret; use `timingSafeEqual`. Backward-compatible: deployments that already set the secret see no change.

### F2 — HIGH — `POST /api/upload` has no authentication and no validation

- **Where:** `src/app/api/upload/route.ts` — the entire handler (verified, 12 lines):
  ```ts
  export async function POST(req: Request) {
    const form = await req.formData();
    const file = form.get("file") as File | null;
    if (!file) return NextResponse.json({ error: "No file" }, { status: 400 });
    const buf = Buffer.from(await file.arrayBuffer());
    const dataUrl = `data:${file.type || "application/octet-stream"};base64,${buf.toString("base64")}`;
    return NextResponse.json({ url: dataUrl });
  }
  ```
- **Impact:** anonymous memory/CPU DoS (request body fully buffered + base64-encoded, no size cap — in contrast the _statement_ upload path enforces 5 MB + MIME allowlist via `importFileSchema`). No cross-user overwrite (nothing is written to disk on this path; the data URL is stored per-trade as `Trade.screenshotUrl`).
- **Repro (shape only):** anonymous `POST /api/upload` with a multi-GB form field.
- **Fix:** `requireUser()` + reuse the 5 MB/MIME allowlist + size guard before buffering.

### F3 — HIGH — Stripe webhook signature verification is effectively a no-op

- **Where:** `src/app/api/webhooks/stripe/route.ts:13` calls `provider.verifyWebhookSignature(rawBody, signature)`, but `getBillingProvider()` (`src/lib/billing/provider.ts:269-282`, verified) returns `ConsoleBillingProvider` whenever `PAYSTACK_SECRET_KEY` is unset — **including when `STRIPE_SECRET_KEY` is set**, because `StripeProvider` is unimplemented (`provider.ts:276-277`: `// TODO Phase 24+: implement StripeProvider. For now, fall back to Console.`). `ConsoleBillingProvider.verifyWebhookSignature` (`provider.ts:142-144`, verified) is `return true; // dev/test — always pass`.
- **Impact:** on a deployment configured for Stripe, a forged POST with `{eventId, eventType:"charge.success", userId:"<victim>"}` reaches `handleWebhookEventAction` (`billing.ts:189`), which resolves the subscription by raw userId (:215-219) and grants `plan=PRO, status=ACTIVE` (:234-243). Idempotency (ProcessedEvent) does not protect against _first-time_ forged ids.
- **Mitigating condition:** deployments following the documented path use Paystack (verified HMAC path is solid). Severity HIGH because the Stripe config option exists and fails silently into the always-pass provider.
- **Fix:** if `STRIPE_SECRET_KEY` is set, hard-fail the route (501) until `StripeProvider` implements real signature verification; never fall back to Console for production webhooks.

### F4 — MEDIUM — Telegram webhook verification skips when `TELEGRAM_WEBHOOK_SECRET` is unset

- **Where:** `src/lib/telegram/provider.ts:126-128` (verified quote): `if (!this.webhookSecret) return true;` — the route-level header check (`telegram/webhook/route.ts:26-29`) only protects when a secret is configured. Console dev provider additionally falls back to a hard-coded secret `"dev-telegram-webhook-secret"` (provider.ts:72).
- **Impact:** bounded — linking requires a valid one-time code (`telegram.ts:360`), and chat-id gating prevents reading other users' state; the exposure is forged updates against _linked_ users (e.g. `/stop` to pause alerts, alert spam) when the secret env is unset. Paystack-style severity logic: MEDIUM.
- **Fix:** refuse webhook registration/processing when `TELEGRAM_WEBHOOK_SECRET` is unset in production.

### F5 — HIGH — `manualOverrideAction` plan grant fails open when `ADMIN_OVERRIDE_KEY` is unset

- **Where:** `src/server/actions/billing.ts:318-325` (verified quote):
  ```ts
  export async function manualOverrideAction(input: { userId: string; plan: PlanKey; overrideKey: string; ... }) {
    if (input.overrideKey !== process.env.ADMIN_OVERRIDE_KEY) {
      return { ok: false, message: "Invalid override key." };
    }
    await db.subscription.update({ where: { userId: input.userId }, data: { plan: input.plan, status: "ACTIVE", ... } });
  ```
  No `requireUser()`; the only gate is the key comparison. If `ADMIN_OVERRIDE_KEY` is unset and the caller omits `overrideKey`, `undefined !== undefined` is `false` → the guard passes.
- **Exploitability caveat (honesty):** this is an exported `"use server"` function — a POST-able endpoint whose action ID is only public if the module is imported by a client component (this one appears not to be). Attackers must know/guess the action ID hash, which is not trivially enumerable. Conditional fail-open + non-timing-safe compare → HIGH, not CRITICAL.
- **Impact:** arbitrary user's subscription set to PRO/ACTIVE (also writes an audit log naming the _victim_ as the actor).
- **Fix:** `if (!process.env.ADMIN_OVERRIDE_KEY) throw` (fail closed); add `requireUser()` + an admin-role check; timing-safe compare.

### F6 — MEDIUM — Unauthenticated public market endpoints amplify provider cost

- **Where:** `/api/market/live` and `/api/market/heatmap-live` have no auth (global market data only — no user data exposed, so not a privacy issue). `heatmap-live` scans up to 90 days of M5 candles per pair on cache miss (300 s TTL); `live` calls `provider.getCandles()` for every active instrument when its 30 s cache is stale.
- **Impact:** anonymous traffic converts directly into outbound provider calls/compute (TwelveData has an 8 req/min budget — `rate-limiter.ts` exists for the worker but these routes bypass per-user limiter logic).
- **Fix:** optional — `requireUser()` or a per-IP limiter on these two routes.

### F7 — MEDIUM — System-level functions exported from `"use server"` modules lack auth

- **Where (verified examples):** `refreshNewsEventsAction` (news.ts:117-126, comment says "No requireUser", and it IS client-imported → its action ID ships in the public bundle via `RefreshNewsButton.tsx:10`); `sendTelegramAlertAction(userId, ...)` (telegram.ts:174); `buildStatusMessageAction(userId)` (telegram.ts:426 — returns another user's balance/summary string _if the action id were known_); `generateAllWeeklyReviewsAction` (ai-review.ts:284); `handleWebhookEventAction` (billing.ts:189); `sendDailyScoresSweepAction` (discipline.ts:583); `expireOldLockouts` (lockout.ts:364); `autoCreateLockoutAfterClose` (lockout.ts:162); `checkTiltForAccount` (tilt.ts:25); `sendWithdrawalRemindersAction` (withdrawals.ts:812); `expireGracePeriodsAction` (billing.ts:348).
- **Impact:** all exports of a `"use server"` file are POST-able endpoints. Non-client-imported ones have non-public action IDs (mitigation), but the pattern is fragile: any future client import publishes the ID. `buildStatusMessageAction` is the worst-shaped one (takes an arbitrary `userId`).
- **Fix:** move system/cron helpers into non-`"use server"` modules under `src/server/lib/` (the codebase already does this correctly for `news-briefing.ts`); keep only user-facing actions in `"use server"` files.

### F8 — LOW — `x-forwarded-for` trust in `getRequestIp`

- **Where:** `src/lib/rate-limit.ts:165-171`. Per-IP rate limits (login/register/etc.) are spoofable when not behind a proxy that overwrites the header. Upstash-keyed limits that key on email/userId are unaffected.

### F9 — LOW — CSV export does not neutralize spreadsheet formula injection

- **Where:** `escapeCSV` in `export.ts:15-19` and `transactions.ts:339-345` quote fields but do not prefix-neutralize `=`/`+`/`-`/`@`. Asset names/notes are user-controlled and flow into exports opened in Excel/Sheets.

### F10 — LOW — Hardening gaps in build/type configuration

- `next.config.ts`: `typescript.ignoreBuildErrors: true` (type errors cannot fail a build — currently masked because `tsc --noEmit` is clean, but the guard is off); `reactStrictMode: false`; no CSP header. `tsconfig.json`: `strict: true` but `noImplicitAny: false` (strictness weakened). `tsconfig.tsbuildinfo` (360 KB build artifact) is committed.

### F11 — INFORMATIONAL

- `/api/health` 503 body discloses npm version + raw DB error text (introspection aid only).
- `/api` root returns `{message:"Hello, world!"}` (debug leftover).
- PWA: manifest + `/offline` page exist, but **no service worker is registered anywhere** (zero `serviceWorker` references in src) — the offline claim in the manifest is declarative only.
- `next.config.ts` origin allowlist includes wildcard subdomains (`*.space-z.ai`, `**.space-z.ai`, `*.fcapp.run`) — fine for this platform; tighten if those zones ever host user content.
- Local storage provider URL prefix `/api/upload` (storage.ts:114-117) has no GET route and no Caddyfile match → statement-import `fileUrl` values are dead links (no security impact; cosmetic).
- `deleteAccountAction` requires the confirm phrase but no password re-auth (profile.ts:183-211) — consider re-auth before destructive action.

## 3. Cross-user access — explicit statement

**No unauthorized cross-user read/write path was found.** Every user-facing server action that accepts a record id verifies ownership before reading or mutating (full per-file evidence table in the audit workspace; representative quotes in §1). The only actions operating on an arbitrary `userId` are system helpers (F7) gated by nothing — they are flagged above with their honest exploitability conditions. Integration tests dedicated to isolation (accounts-integration.test.ts "cross-user isolation" suite: 7 cases) exist and pass when a database is present (they fail in CI for the environmental reason documented in `PHASE_1_TEST_BASELINE.md`, not because the isolation logic is broken — the same PrismaClientInitializationError affects every DB-touching test equally).

## 4. Priority order for fixes (feeds `PHASE_1_PRIORITIZED_BACKLOG.md`)

1. F1 cron fail-open (one-line × 14 routes; live in the default compose path) — P0
2. F3 Stripe provider fallback to always-pass verifier — P0 (config-conditional)
3. F5 `manualOverrideAction` fail-open key check — P0 (config-conditional)
4. F2 `/api/upload` auth+limits — P1
5. F4 Telegram fail-open — P1
6. F7 relocate system exports out of `"use server"` — P1
7. F6/F8/F9/F10/F11 — P2/P3 hardening
