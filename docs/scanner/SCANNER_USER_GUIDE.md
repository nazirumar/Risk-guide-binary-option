# Forex Scanner User Guide

## Where to find it

Open **Forex Scanner** in the app sidebar. The app-shell implementation lives under `/app/forex/scanner`; the same authenticated pages are also available at the short URLs `/forex/scanner`, `/forex/scanner/watchlists`, `/forex/scanner/watchlists/[id]`, `/forex/scanner/settings`, `/forex/scanner/candidate/[id]`, `/forex/scanner/history`, and `/forex/scanner/analytics`. Both paths share identical server readers and `requireUser()` gates.

## 1. Enable and configure

Go to **Settings**. The scanner is **disabled by default** and alerts are **disabled by default**. Set:

- scan interval (5–1440 minutes);
- minimum candidate score;
- timeframes (at most 6);
- strategy profiles and optional saved strategies;
- session filters;
- news blackout filters and mandatory-calendar behavior;
- risk filters;
- score and ranking weights;
- alert preferences.

Saving is validated on the server. Invalid weights, intervals, symbols, or timeframes are rejected with field-level messages.

## 2. Build a watchlist

Go to **Watchlists**, create a named list, then open it and add instruments. Each instrument can be pinned, temporarily disabled, and assigned its own strategies/timeframes. Duplicate instruments are rejected. The scanner only reads instruments for which precomputed unified candles exist.

## 3. Run a scan

Use **Run scan** on the dashboard or watchlist detail. The request is deduplicated into a `ScannerJob`. The queue can also be driven by the CRON endpoint (`/api/cron/forex-scanner`, `CRON_SECRET`-gated). A manual run processes a small number of queued jobs immediately so the UI does not depend on external cron being configured.

Programmatic access uses the authenticated `POST /api/forex/scanner/scan`, `GET /api/forex/scanner/candidates` (`limit`/`pageSize` and `page`), and `GET`/`PUT` `/api/forex/scanner/config` endpoints. The worker endpoint is `POST /api/cron/forex-scanner?limit=5` and requires `CRON_SECRET` as a Bearer token, `x-cron-secret` header, `?secret=`, or `?token=`.

## 4. Read candidates

The dashboard shows ranked candidates and queue state. Open a candidate to see:

- score and each component’s raw/weighted contribution;
- evidence rows with source, timeframe, observed time, and status;
- timeframe alignment;
- plan assumptions and any documented levels;
- news and risk decisions;
- lifecycle timeline;
- immutable evaluation snapshots.

A `BLOCKED` candidate is never presented as approved. A `WATCH` candidate is not a trade instruction. If data is stale or missing, the scanner says so explicitly.

## 5. History and analytics

**History** lists prior candidates with filters. **Analytics** aggregates decisions, quality bands, symbols, directions, daily activity, alerts, data-integrity warnings, and lookahead checks.

## What the scanner will not do

- It will not place, edit, or close a trade.
- It will not treat stale candles as live.
- It will not override the forex risk engine.
- It will not claim a probability of profit.
- It will not invent news events or market levels.

**Risk disclaimer:** decision-support research only. Trading involves substantial risk. Verify every decision independently and apply your own risk rules.
