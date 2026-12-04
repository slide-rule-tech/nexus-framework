#!/usr/bin/env bash
# Restore a backup snapshot into a deployment directory (new host, or a
# rehearsal beside the live one).
#   infra/deploy/restore.sh -d <deployment-dir> <snapshot-dir>
# The deployment directory must already have a .env (init.sh, or the old
# host's .env copied over) and an EMPTY data/. Starts Postgres and the Convex
# backend, loads the warehouse, deploys the app's functions, imports Convex.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[[ "${1:-}" == "-d" ]] || { echo "usage: restore.sh -d <deployment-dir> <snapshot-dir>" >&2; exit 1; }
dir="$2"; snap="$3"
app="${NEXUS_APP_DIR:-$(sed -n "s/^NEXUS_APP_DIR=//p" "$dir/.env" | tr -d "\"'")}"
[[ -d "$app/convex" ]] || { echo "set NEXUS_APP_DIR in $dir/.env to the app folder (the one holding convex/)" >&2; exit 1; }
[[ -f "$snap/warehouse.dump" && -f "$snap/convex.zip" ]] || { echo "not a snapshot: $snap" >&2; exit 1; }
if [[ -d "$dir/data/postgres" && -n "$(ls -A "$dir/data/postgres" 2>/dev/null)" ]]; then
  echo "$dir/data/postgres is not empty; refusing to restore over it" >&2; exit 1
fi
"$here/dc" -d "$dir" up -d postgres backend
for _ in $(seq 60); do
  [[ "$("$here/dc" -d "$dir" ps --format '{{.Health}}' backend)" == "healthy" ]] && break; sleep 2
done
set -a; . "$dir/.env"; set +a
if ! grep -q '^CONVEX_SELF_HOSTED_ADMIN_KEY=' "$dir/.env"; then
  key="$("$here/dc" -d "$dir" exec -T backend ./generate_admin_key.sh | tail -1)"
  printf "CONVEX_SELF_HOSTED_ADMIN_KEY='%s'\n" "$key" >> "$dir/.env"
fi
echo "[restore] warehouse"
"$here/dc" -d "$dir" exec -T -e PGPASSWORD="$POSTGRES_SUPERUSER_PASSWORD" postgres \
  pg_restore -U postgres -d warehouse --no-owner --role=warehouse_owner --exit-on-error < "$snap/warehouse.dump"
echo "[restore] convex functions + data"
# A fresh backend has no env yet, and the auth config refuses to deploy without
# JWKS. A placeholder lets the functions go up; app-env.sh installs the real
# set after the import brings back the signing keys.
( cd "$app"
  "$here/convex" -d "$dir" env get JWKS 2>/dev/null | grep -q . || "$here/convex" -d "$dir" env set JWKS '[]' >/dev/null
  "$here/convex" -d "$dir" deploy -y >/dev/null && "$here/convex" -d "$dir" import --replace-all -y "$snap/convex.zip" >/dev/null )
echo "[restore] done. Set the app's Convex env vars (infra/deploy/app-env.sh) and run verify.sh -d $dir"
