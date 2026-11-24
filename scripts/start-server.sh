#!/usr/bin/env bash
# RiskGuard local server launcher (Phase 6 sandbox preview).
# Serves the standalone production build on port 3000 against the local
# embedded PostgreSQL (riskguard DB, seeded demo data).
set -euo pipefail
cd /home/z/my-project

if ! ss -tln 2>/dev/null | grep -q ":5433 "; then
  PGBIN=/home/z/my-project/pg-embed/node_modules/@embedded-postgres/linux-x64/native/bin
  $PGBIN/pg_ctl -D /tmp/pgx/data -l /tmp/pgx/pg.log -o "-p 5433 -c listen_addresses=127.0.0.1" start >/dev/null 2>&1 || true
  sleep 1
fi

export DATABASE_URL="postgresql://postgres@127.0.0.1:5433/riskguard?schema=public"
export NODE_ENV=production
export PORT=3000
export HOSTNAME=0.0.0.0
# Auth.js session secret for this preview instance (generated locally).
export AUTH_SECRET="${AUTH_SECRET:-$(openssl rand -base64 32 2>/dev/null || head -c 32 /dev/urandom | base64)}"

exec node .next/standalone/server.js
