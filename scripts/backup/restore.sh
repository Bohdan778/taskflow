#!/bin/sh
# Restores a backup made by backup.sh (#238) into PGDATABASE, in the `backup`
# service of docker-compose.prod.yml. First stop everything that uses the
# database (README, "Бекапи"):
#
#   docker compose -f docker-compose.yml -f docker-compose.prod.yml stop api worker bot
#   docker compose -f docker-compose.yml -f docker-compose.prod.yml run --rm backup \
#     sh /scripts/restore.sh taskflow-20261217T030000Z.dump
#   docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
#
# FILE is a name in BACKUP_DIR (default /backups) or a path in the container.
# The dump goes into a new database first; only when all of it is in, the
# two swap names. The current database is not dropped but kept as
# PGDATABASE_before_restore_<UTC time>: a failed restore changes nothing, and
# after a good one the old database is removed by hand (the script says how).
#
# Moments survive another server TimeZone: every timestamp column is
# timestamptz, which the dump writes with its offset (CI restores into a
# server in Europe/Kyiv and compares).
set -eu

file=${1:?usage: restore.sh FILE (a name in BACKUP_DIR or a path)}
dir=${BACKUP_DIR:-/backups}
db=${PGDATABASE:?set PGDATABASE}
case $file in */*) ;; *) file=$dir/$file ;; esac
[ -f "$file" ] || { echo "restore: no file $file" >&2; exit 1; }

# The database name goes into SQL below as an identifier.
case $db in *[!a-z0-9_]*) echo "restore: PGDATABASE must be lowercase letters, digits and _" >&2; exit 2 ;; esac
new=${db}_restore
# Lowercase: PostgreSQL folds unquoted names, and this one is printed below.
old=${db}_before_restore_$(date -u +%Y%m%d_%H%M%S)

# Every statement runs from the maintenance database, never from $db.
psql_admin() {
  PGOPTIONS='-c client_min_messages=warning' psql --no-psqlrc --quiet --dbname=postgres --set=ON_ERROR_STOP=1 "$@"
}

pg_restore --list "$file" > /dev/null || { echo "restore: $file is not a pg_dump custom-format file" >&2; exit 1; }

# PostgreSQL would refuse the rename at the end anyway while a session is
# open; say so now, before a long pg_restore. Clients only: autovacuum
# workers carry the database's name too, and they do not block the rename.
busy=$(psql_admin --tuples-only --no-align --command="
  SELECT count(*) FROM pg_stat_activity
  WHERE datname = '$db' AND backend_type = 'client backend' AND pid <> pg_backend_pid()")
if [ "$busy" != 0 ]; then
  echo "restore: $busy connection(s) to $db; stop api, worker and bot first (README, \"Бекапи\")" >&2
  exit 1
fi

echo "restore: $file into a new database $new"
psql_admin --command="DROP DATABASE IF EXISTS $new" --command="CREATE DATABASE $new"
# One transaction: on any error the new database stays empty and $db as it was.
# --no-owner: the objects belong to PGUSER, whatever the old server called it.
if ! pg_restore --dbname="$new" --no-owner --no-privileges --exit-on-error --single-transaction "$file"; then
  psql_admin --command="DROP DATABASE IF EXISTS $new" || true
  echo "restore: failed, $db is unchanged" >&2
  exit 1
fi

# One query string, so one transaction: both names change or neither.
psql_admin --command="ALTER DATABASE $db RENAME TO $old; ALTER DATABASE $new RENAME TO $db"
echo "restore: done. $db is the backup now; the database before it is $old."
echo "restore: start the services, check the site, then remove $old:"
echo "  docker compose ... exec postgres psql -U ${PGUSER:-taskflow} -d postgres -c 'DROP DATABASE $old'"
