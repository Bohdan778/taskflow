#!/bin/sh
# Checks backup.sh and restore.sh (#238) against a running production stack.
# CI runs it in the prod-compose job; locally, with that stack up:
#
#   COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml COMPOSE_ENV_FILES=.env.prod \
#     sh scripts/backup/check.sh
#
# 1. A backup run makes a dump and removes old dumps by the rule.
# 2. The dump restores into a fresh PostgreSQL whose TimeZone is
#    Europe/Kyiv, not UTC, and every table there matches the original,
#    timestamps compared as moments (created_at, due_at, start_time, ...).
# 3. restore.sh refuses while something else is connected to the database.
#
# Uses a temporary BACKUP_DIR and a throwaway container (tf-restore-check);
# the stack's own database and ./backups are only read. The comparison needs
# a database nobody writes to while the dump runs, so stop the worker first
# (docker compose stop worker bot); the check fails if the database changed. Exits non-zero on
# the first failed check and says which one.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
target=tf-restore-check
image=postgres:16

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

cleanup() {
  docker rm --force "$target" > /dev/null 2>&1 || true
  # The dumps belong to the container's root: remove them from a container.
  docker run --rm --volume "$tmp:/d" "$image" sh -c 'rm -rf /d/* /d/.[!.]*' > /dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT

backup() {
  BACKUP_DIR=$tmp docker compose run --rm --no-deps "$@" backup
}

# Lists the dump files in the temporary folder, as root can see them.
dumps() {
  docker run --rm --volume "$tmp:/d" "$image" sh -c 'cd /d && ls -1 taskflow-*.dump 2> /dev/null || true'
}

# Per table of the public schema: its row count and an md5 of its rows, read
# with TimeZone UTC, so a timestamptz that moved shows as a changed row.
fingerprint() {
  cat << 'SQL'
SET TimeZone = 'UTC';
SELECT format(
  'SELECT %L || '' '' || count(*) || '' '' || coalesce(md5(string_agg(t::text, E''\n'' ORDER BY t::text)), ''-'') FROM public.%I t',
  tablename, tablename)
FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename
\gexec
SQL
}

echo "== 1. Backup and retention"
# Old dumps (30 days) and two recent ones (1 and 2 days), all named older
# than any new one.
docker run --rm --volume "$tmp:/d" "$image" sh -c '
  for day in 01 02 03 04 05 06 07 08 09; do
    : > /d/taskflow-202601${day}T000000Z.dump
    touch -d "30 days ago" /d/taskflow-202601${day}T000000Z.dump
  done
  : > /d/taskflow-20260202T000000Z.dump
  touch -d "1 day ago" /d/taskflow-20260202T000000Z.dump
  : > /d/taskflow-20260201T000000Z.dump
  touch -d "2 days ago" /d/taskflow-20260201T000000Z.dump'
fingerprint | docker compose exec -T postgres psql -U taskflow -d taskflow -X -q -t -A -v ON_ERROR_STOP=1 > "$tmp/original.txt"
backup -e BACKUP_KEEP_DAYS=14 -e BACKUP_KEEP_MIN=2
fingerprint | docker compose exec -T postgres psql -U taskflow -d taskflow -X -q -t -A -v ON_ERROR_STOP=1 > "$tmp/after.txt"
cmp -s "$tmp/original.txt" "$tmp/after.txt" ||
  fail "the database changed while the dump ran; stop the worker (docker compose stop worker bot) and run again"
left=$(dumps | tr '\n' ' ')
echo "left: $left"
# BACKUP_KEEP_MIN=2 keeps the new dump and the 1-day one whatever their age.
# The 2-day one is past that and stays by age alone (younger than 14 days);
# the 9 old ones are gone.
expected=3
[ "$(dumps | wc -l)" -eq "$expected" ] || fail "expected $expected dumps after retention, got: $left"
case $left in *taskflow-20260201T000000Z.dump*) ;; *) fail "a dump younger than BACKUP_KEEP_DAYS was removed" ;; esac
case $left in *taskflow-20260202T000000Z.dump*) ;; *) fail "the 1-day dump was removed" ;; esac
new=$(dumps | sort -r | head -n 1)
case $new in taskflow-202601* | taskflow-202602*) fail "no new dump was made" ;; esac
mode=$(docker run --rm --volume "$tmp:/d" "$image" stat -c %a "/d/$new")
[ "$mode" = 600 ] || fail "the dump is readable by others (mode $mode)"
echo "ok: $new made, old dumps removed, mode $mode"

echo "== 2. Restore into a server in Europe/Kyiv"
docker run --detach --name "$target" \
  --env POSTGRES_USER=taskflow --env POSTGRES_PASSWORD=restore-check --env POSTGRES_DB=taskflow \
  --volume "$tmp:/backups:ro" --volume "$here:/scripts:ro" \
  "$image" -c timezone=Europe/Kyiv > /dev/null
for i in $(seq 1 30); do
  # The image's first start restarts the server once: wait for the second.
  docker exec "$target" pg_isready -U taskflow -d taskflow -h 127.0.0.1 > /dev/null 2>&1 && break
  [ "$i" -lt 30 ] || fail "the restore target did not start"
  sleep 2
done
zone=$(docker exec "$target" psql -U taskflow -d taskflow -tAc 'SHOW TimeZone')
[ "$zone" = Europe/Kyiv ] || fail "the restore target runs in $zone, not Europe/Kyiv"

# 3 first: a connection to the target's database makes restore.sh refuse.
docker exec --detach "$target" psql -U taskflow -d taskflow -c 'SELECT pg_sleep(60)'
sessions() {
  docker exec "$target" psql -U taskflow -d postgres -tAc \
    "SELECT count(*) FROM pg_stat_activity WHERE datname = 'taskflow' AND backend_type = 'client backend'"
}
for i in $(seq 1 30); do
  [ "$(sessions)" = 1 ] && break
  [ "$i" -lt 30 ] || fail "the test connection did not open"
  sleep 1
done
if out=$(docker exec -e PGUSER=taskflow -e PGDATABASE=taskflow "$target" sh /scripts/restore.sh "$new" 2>&1); then
  fail "restore.sh ran while another connection was open"
fi
echo "$out" | grep -q 'stop api, worker and bot first' || fail "unexpected refusal: $out"
echo "ok: refused while connected"
docker exec "$target" psql -U taskflow -d postgres -tAc \
  "SELECT pg_terminate_backend(pid, 5000) FROM pg_stat_activity WHERE datname = 'taskflow' AND backend_type = 'client backend'" > /dev/null
[ "$(sessions)" = 0 ] || fail "the test connection did not close"

docker exec -e PGUSER=taskflow -e PGDATABASE=taskflow "$target" sh /scripts/restore.sh "$new"
before=$(docker exec "$target" psql -U taskflow -d postgres -tAc \
  "SELECT count(*) FROM pg_database WHERE datname LIKE 'taskflow_before_restore_%'")
[ "$before" = 1 ] || fail "the database before the restore was not kept"

fingerprint | docker exec -i "$target" psql -U taskflow -d taskflow -X -q -t -A -v ON_ERROR_STOP=1 > "$tmp/restored.txt"
cat "$tmp/restored.txt"
[ -s "$tmp/original.txt" ] || fail "no tables in the original database"
diff -u "$tmp/original.txt" "$tmp/restored.txt" || fail "the restored database differs from the original"

# The same moments, read in each server's own zone: what the app gets.
moments='SELECT string_agg(x, E'"'"'\n'"'"' ORDER BY x) FROM (
  SELECT '"'"'users '"'"' || id || '"'"' '"'"' || extract(epoch FROM created_at) FROM users
  UNION ALL SELECT '"'"'tasks '"'"' || id || '"'"' '"'"' || extract(epoch FROM created_at) || '"'"' '"'"' || coalesce(extract(epoch FROM due_at)::text, '"'"'-'"'"') FROM tasks
  UNION ALL SELECT '"'"'events '"'"' || id || '"'"' '"'"' || extract(epoch FROM start_time) FROM schedule_events) s(x)'
a=$(docker compose exec -T postgres psql -U taskflow -d taskflow -X -tAc "$moments")
b=$(docker exec "$target" psql -U taskflow -d taskflow -X -tAc "$moments")
echo "$b"
# The columns #238 names must have something to compare.
echo "$a" | grep -q '^tasks [0-9]* [0-9.]* [0-9.]*$' || fail "no task with due_at in the database to compare"
echo "$a" | grep -q '^events ' || fail "no schedule event in the database to compare"
[ "$a" = "$b" ] || fail "created_at, due_at or start_time moved: original $a, restored $b"
# No column would survive another zone unchanged as plain timestamp.
naive=$(docker exec "$target" psql -U taskflow -d taskflow -X -tAc \
  "SELECT string_agg(table_name || '.' || column_name, ', ') FROM information_schema.columns
   WHERE table_schema = 'public' AND data_type = 'timestamp without time zone'")
[ -z "$naive" ] || fail "timestamp without time zone columns: $naive"
echo "ok: restored in Europe/Kyiv, every table matches, moments unchanged"
