#!/usr/bin/env bash
# Phase 1 audit — baseline quality check (STEP 2)
# Replicates CI env exactly (no DATABASE_URL for lint/typecheck/test;
# CI's build-step env for build). Records every exit code.
set -u
cd /home/z/my-project/repo-work || exit 99
unset DATABASE_URL CRON_SECRET NEXTAUTH_SECRET NEXTAUTH_URL GROQ_API_KEY || true

LOG=/home/z/my-project/phase1-audit-logs/baseline.log
SUM=/home/z/my-project/phase1-audit-logs/baseline-summary.txt
mkdir -p /home/z/my-project/phase1-audit-logs
: > "$LOG"

step() { # name, then command...
  local name="$1"; shift
  echo "" | tee -a "$LOG"
  echo "===== STEP: $name =====" | tee -a "$LOG"
  echo "\$ $*" | tee -a "$LOG"
  start=$(date +%s)
  "$@" >> "$LOG" 2>&1
  local rc=$?
  end=$(date +%s)
  echo "----- EXIT CODE: $rc  (duration $((end-start))s) -----" | tee -a "$LOG"
  echo "$name: exit=$rc duration=$((end-start))s" >> "$SUM"
  return $rc
}

echo "baseline started $(date -Is)" | tee -a "$LOG"
echo "node: $(node --version 2>/dev/null || echo none)  bun: $(bun --version 2>/dev/null || echo none)" | tee -a "$LOG"

step "bun-install" bun install || true
step "lint" bun run lint || true
step "typecheck" bun run typecheck || true
step "test-full-ci-env" bun run test || true
# Pure-unit baseline: exclude the 12 DB integration files
step "test-pure-only" bunx vitest run --exclude "tests/**/*-integration.test.ts" || true
step "build-ci-env" env DATABASE_URL="file::memory:" NEXTAUTH_SECRET="ci-secret-not-for-production" NEXTAUTH_URL="http://localhost:3000" bun run build || true

echo "" | tee -a "$LOG"
echo "baseline finished $(date -Is)" | tee -a "$LOG"
echo "" | tee "$SUM"
cat "$SUM"
