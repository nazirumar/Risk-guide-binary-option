#!/bin/bash
# Phase 4 — provision a real PostgreSQL 16 (embedded binaries) and apply the
# full migration chain (Phase 2 core + Phase 4 forex risk).
set -euo pipefail

PG_HOME=/tmp/pgx
BIN="$PG_HOME/node_modules/@embedded-postgres/linux-x64/native/bin"
DATA="$PG_HOME/data"
SOCK="$PG_HOME/sock"
PORT=5437
export LD_LIBRARY_PATH="$BIN/../lib:${LD_LIBRARY_PATH:-}"

mkdir -p "$SOCK"

if [ ! -d "$DATA" ]; then
  "$BIN/initdb" -D "$DATA" -U postgres -E UTF8 --auth=trust >/dev/null
  echo "initdb done"
fi

"$BIN/pg_ctl" -D "$DATA" -l "$PG_HOME/pg.log" \
  -o "-p $PORT -k $SOCK -c listen_addresses=127.0.0.1 -c fsync=off" start \
  >/dev/null 2>&1 || true
sleep 1
"$BIN/pg_ctl" -D "$DATA" status | head -1

export DATABASE_URL="postgresql://postgres@127.0.0.1:$PORT/riskguard_test?schema=public"
cd /home/z/my-project/repo-work
"$BIN/psql" -h 127.0.0.1 -p $PORT -U postgres -c "SELECT version();" | head -3 || true
"$BIN/psql" -h 127.0.0.1 -p $PORT -U postgres -tc "SELECT 1 FROM pg_database WHERE datname='riskguard_test'" | grep -q 1 || \
  "$BIN/psql" -h 127.0.0.1 -p $PORT -U postgres -c "CREATE DATABASE riskguard_test" >/dev/null
"$BIN/psql" -h 127.0.0.1 -p $PORT -U postgres -d riskguard_test -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;" >/dev/null

echo "--- prisma migrate deploy (full chain) ---"
npx prisma migrate deploy 2>&1 | tail -5
echo "--- tables after migration ---"
"$BIN/psql" -h 127.0.0.1 -p $PORT -U postgres -d riskguard_test -tc \
  "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename" | head -40
echo "PG_READY=$DATABASE_URL"
