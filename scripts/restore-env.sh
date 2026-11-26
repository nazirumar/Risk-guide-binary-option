#!/usr/bin/env bash
# Restore the local environment after the sandbox cleaner wipes turn state:
# .env, pg-embed binaries, ICU symlinks, data-dir permissions + runtime dirs,
# then start PG and (re)create databases. Idempotent — safe to re-run.
set -euo pipefail
cd /home/z/my-project

# 1. .env (the cleaner resets it to a SQLite placeholder)
if grep -q "file:" .env 2>/dev/null; then
  printf 'DATABASE_URL="postgresql://postgres@127.0.0.1:5433/riskguard?schema=public"\nCRON_SECRET="riskguard-local-cron"\nAUTH_SECRET="local-preview-secret-do-not-use-in-prod"\n' > .env
  echo "env: restored"
fi

# 2. pg-embed binaries
cd pg-embed
if [ ! -x node_modules/@embedded-postgres/linux-x64/native/bin/pg_ctl ]; then
  bun install >/dev/null 2>&1
  echo "pgbins: reinstalled"
fi

# 3. ICU symlinks (bun install does not recreate them — ABSOLUTE targets only;
# relative ones silently resolve from the wrong directory)
LIBDIR_ABS=$PWD/node_modules/@embedded-postgres/linux-x64/native/lib
for f in libicui18n libicuuc libicudata; do
  ln -sf "$LIBDIR_ABS/$f.so.60.2" "$LIBDIR_ABS/$f.so.60"
done

# 4. data permissions + runtime dirs
chmod -R 700 data 2>/dev/null || true
for d in pg_notify pg_tblspc pg_replslot pg_twophase pg_commit_ts pg_snapshots pg_serial pg_stat pg_stat_tmp; do
  mkdir -p "data/$d" && chmod 700 "data/$d" 2>/dev/null || true
done
mkdir -p data/pg_wal/archive_status data/pg_logical/snapshots data/pg_logical/mappings
chmod -R 700 data/pg_logical 2>/dev/null || true

# 5. start PG if not running
if ! ss -tln 2>/dev/null | grep -q ":5433"; then
  export LD_LIBRARY_PATH=$PWD/node_modules/@embedded-postgres/linux-x64/native/lib
  PGBIN=$PWD/node_modules/@embedded-postgres/linux-x64/native/bin
  rm -f data/postmaster.pid
  "$PGBIN/pg_ctl" -D data -l /tmp/pgx.log -o "-p 5433 -c listen_addresses=127.0.0.1" start >/dev/null 2>&1
  sleep 2
  echo "pg: started"
fi

# 6. databases
node setup-dbs.mjs 2>&1 | tail -1
