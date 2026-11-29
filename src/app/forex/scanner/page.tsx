/**
 * Phase 17 — canonical short URL. The authenticated app-shell implementation
 * is the single source of truth; this route re-exports it so both
 * `/forex/scanner` and `/app/forex/scanner` resolve to identical behavior.
 */
export { default } from "@/app/app/forex/scanner/page";
export const dynamic = "force-dynamic";
