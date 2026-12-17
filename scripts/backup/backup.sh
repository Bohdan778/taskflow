#!/bin/sh
# A backup of the production database (#238): one pg_dump file in
# BACKUP_DIR, then the old ones are removed. It runs in the `backup` service
# of docker-compose.prod.yml, on the same postgres image as the database, so
# pg_dump is never older than the server:
#
#   docker compose -f docker-compose.yml -f docker-compose.prod.yml run --rm backup
#
# Connection: the usual PGHOST, PGPORT, PGUSER, PGPASSWORD and PGDATABASE.
# Settings (README, "Бекапи"):
#   BACKUP_DIR        where the files go (default /backups)
#   BACKUP_KEEP_DAYS  files older than this many days are removed (default 14)
#   BACKUP_KEEP_MIN   the newest this many are kept whatever their age
#                     (default 7), so a run after weeks of failed or stopped
#                     backups never removes the last good ones
#
# The file is pg_dump's custom format (taskflow-YYYYMMDDTHHMMSSZ.dump, UTC):
# compressed, read back with pg_restore (restore.sh). It holds the whole
# database, task attachments included (they live in it), but not .env:
# without the same CREDENTIALS_ENCRYPTION_KEY the restored Google tokens
# cannot be read and users connect Google again.
set -eu

dir=${BACKUP_DIR:-/backups}
keep_days=${BACKUP_KEEP_DAYS:-14}
keep_min=${BACKUP_KEEP_MIN:-7}
db=${PGDATABASE:?set PGDATABASE}

case $keep_days in '' | *[!0-9]*) echo "BACKUP_KEEP_DAYS must be a whole number of days, not '$keep_days'" >&2; exit 2 ;; esac
case $keep_min in '' | *[!0-9]*) echo "BACKUP_KEEP_MIN must be a whole number, not '$keep_min'" >&2; exit 2 ;; esac
if [ "$keep_days" -lt 1 ] || [ "$keep_min" -lt 1 ]; then
  echo "BACKUP_KEEP_DAYS and BACKUP_KEEP_MIN must be at least 1" >&2
  exit 2
fi

# The dump holds every user's data: readable by this user alone.
umask 077
mkdir -p "$dir"

name=taskflow-$(date -u +%Y%m%dT%H%M%SZ).dump
partial=$dir/.$name.partial
trap 'rm -f "$partial"' EXIT

# One consistent snapshot of the database while the site keeps running.
pg_dump --format=custom --dbname="$db" --file="$partial"
# A file pg_restore cannot read is not a backup: check before it counts.
pg_restore --list "$partial" > /dev/null
mv "$partial" "$dir/$name"
trap - EXIT
echo "backup: $dir/$name ($(du -h "$dir/$name" | cut -f1))"

# Leftovers of runs that were killed mid-dump.
find "$dir" -maxdepth 1 -name '.taskflow-*.dump.partial' -mmin +1440 -exec rm -f {} +

# Retention: the names sort by time, newest first; the first keep_min stay.
find "$dir" -maxdepth 1 -type f -name 'taskflow-*.dump' -printf '%f\n' | grep -E '^taskflow-[0-9]{8}T[0-9]{6}Z\.dump$' | sort -r | tail -n +"$((keep_min + 1))" |
  while read -r old; do
    if [ -n "$(find "$dir/$old" -mmin +"$((keep_days * 1440))")" ]; then
      rm -f "$dir/$old"
      echo "backup: removed $old (older than $keep_days days)"
    fi
  done
