#!/usr/bin/env bash
# Back up one deployment: the warehouse database and Convex (tables + files).
#   infra/deploy/backup.sh [-d <deployment-dir>]
# Writes <deployment-dir>/backups/<UTC timestamp>/{warehouse.dump,convex.zip,manifest.txt}
# then, when BQ_BACKUP_PROJECT is set in .env, copies the table data to BigQuery,
# and, when RESTIC_REPOSITORY and RESTIC_PASSWORD are set in .env, also sends
# the snapshot off-box with restic (encrypted). Keeps the newest KEEP_LOCAL (7)
# local snapshots. This plus restore.sh is also how a deployment moves hosts.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dir="${NEXUS_DEPLOY_DIR:-}"
if [[ "${1:-}" == "-d" ]]; then dir="$2"; shift 2; fi
[[ -n "$dir" && -f "$dir/.env" ]] || { echo "usage: $(basename "$0") -d <deployment-dir> ... (or set NEXUS_DEPLOY_DIR); no .env in ${dir:-<unset>}" >&2; exit 1; }
app="${NEXUS_APP_DIR:-$(sed -n "s/^NEXUS_APP_DIR=//p" "$dir/.env" | tr -d "\"'")}"
[[ -d "$app/convex" ]] || { echo "set NEXUS_APP_DIR in $dir/.env to the app folder (the one holding convex/)" >&2; exit 1; }
set -a; . "$dir/.env"; set +a
ts="$(date -u +%Y%m%dT%H%M%SZ)"; out="$dir/backups/$ts"; mkdir -p "$out"; chmod 700 "$dir/backups"

echo "[backup] warehouse -> $out/warehouse.dump"
"$here/dc" -d "$dir" exec -T -e PGPASSWORD="$POSTGRES_SUPERUSER_PASSWORD" postgres \
  pg_dump -U postgres -d warehouse -Fc > "$out/warehouse.dump"
"$here/dc" -d "$dir" exec -T -e PGPASSWORD="$POSTGRES_SUPERUSER_PASSWORD" postgres \
  pg_dumpall -U postgres --roles-only --no-role-passwords > "$out/roles.sql"

echo "[backup] convex -> $out/convex.zip"
( cd "$app" && "$here/convex" -d "$dir" export --include-file-storage --path "$out/convex.zip" >/dev/null )

{
  echo "taken_at=$ts"
  echo "project=$COMPOSE_PROJECT_NAME"
  echo "warehouse_bytes=$(stat -c %s "$out/warehouse.dump")"
  echo "convex_bytes=$(stat -c %s "$out/convex.zip")"
  "$here/dc" -d "$dir" exec -T -e PGPASSWORD="$POSTGRES_SUPERUSER_PASSWORD" postgres \
    psql -U postgres -d warehouse -Atc "select 'tables=' || count(*) from pg_tables where schemaname not in ('pg_catalog','information_schema')"
  grep -E '_IMAGE=' "$here/versions.env"
} > "$out/manifest.txt"

if [[ -n "${RESTIC_REPOSITORY:-}" && -n "${RESTIC_PASSWORD:-}" ]]; then
  echo "[backup] restic -> $RESTIC_REPOSITORY"
  restic backup --quiet --tag "$COMPOSE_PROJECT_NAME" "$out"
  restic forget --quiet --tag "$COMPOSE_PROJECT_NAME" --keep-daily 14 --keep-weekly 8 --keep-monthly 12 --prune
else
  echo "[backup] no RESTIC_REPOSITORY set: this snapshot exists ONLY on this machine"
fi

# Off-box copy of the table data into BigQuery (tools/pg_to_bq.py): one dataset
# per schema, named <BQ_BACKUP_PREFIX><schema>, each table replaced with the
# current rows and its row count checked. dbt output is left out (dbt rebuilds
# it). Restore with tools/bq_to_pg.py --strip-dataset-prefix.
if [[ -n "${BQ_BACKUP_PROJECT:-}" && -n "${BQ_BACKUP_SCHEMAS:-}" ]]; then
  echo "[backup] bigquery -> $BQ_BACKUP_PROJECT.${BQ_BACKUP_PREFIX:-selfhosted_backup_}<schema>"
  PGHOST=127.0.0.1 PGPORT="${HOST_POSTGRES_PORT:-15432}" PGDATABASE=warehouse PGUSER=postgres \
  PGPASSWORD="$POSTGRES_SUPERUSER_PASSWORD" \
    "${BQ_BACKUP_PYTHON:-$here/../../.venv/bin/python}" "$here/../../tools/pg_to_bq.py" \
      --project "$BQ_BACKUP_PROJECT" ${BQ_BACKUP_KEYFILE:+--keyfile "$BQ_BACKUP_KEYFILE"} \
      --schemas "$BQ_BACKUP_SCHEMAS" --dataset-prefix "${BQ_BACKUP_PREFIX:-selfhosted_backup_}" --jobs 6 \
    || bq_failed=1
else
  echo "[backup] no BQ_BACKUP_PROJECT set: table data is not copied to BigQuery"
fi

ls -1dt "$dir/backups"/*/ | tail -n +$(( ${KEEP_LOCAL:-7} + 1 )) | xargs -r rm -rf
if [[ -n "${bq_failed:-}" ]]; then echo "[backup] FAILED: the BigQuery copy did not complete; the local snapshot is at $out" >&2; exit 1; fi
echo "[backup] done: $out"
