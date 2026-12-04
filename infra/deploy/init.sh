#!/usr/bin/env bash
# Create a deployment directory with freshly generated secrets.
#   infra/deploy/init.sh <deployment-dir> <project-name> <cloud-origin> <site-origin>
# Secrets are generated here and never leave the host (they are in backups,
# which are encrypted). Refuses to overwrite an existing .env.
set -euo pipefail
dir="$1"; name="$2"; cloud="$3"; site="$4"
mkdir -p "$dir/data"; chmod 700 "$dir"
[[ -e "$dir/.env" ]] && { echo "$dir/.env exists; not overwriting" >&2; exit 1; }
r() { openssl rand -hex "${1:-24}"; }
umask 077
cat > "$dir/.env" <<ENV
COMPOSE_PROJECT_NAME=$name
# Where browsers and Claude reach Convex. Changing these changes every URL
# the app hands out (OAuth metadata, upload URLs).
CONVEX_CLOUD_ORIGIN=$cloud
CONVEX_SITE_ORIGIN=$site
INSTANCE_NAME=convex-self-hosted
INSTANCE_SECRET=$(r 32)
POSTGRES_SUPERUSER_PASSWORD=$(r)
CONVEX_DB_PASSWORD=$(r)
WAREHOUSE_OWNER_PASSWORD=$(r)
WAREHOUSE_WRITER_PASSWORD=$(r)
WAREHOUSE_READER_PASSWORD=$(r)
# Host ports (localhost only). Change if they collide on this machine.
HOST_POSTGRES_PORT=15432
HOST_CONVEX_API_PORT=13210
HOST_CONVEX_SITE_PORT=13211
HOST_DASHBOARD_PORT=16791
HOST_WEB_PORT=13000
# The app this deployment runs: the folder holding convex/ (scripts cd there
# for the Convex CLI), and the images built from it and from the dbt project.
NEXUS_APP_DIR=
WEB_IMAGE=$name-web:local
DBT_IMAGE=$name-dbt:local
# search_path for app queries: the dbt output schema first.
WAREHOUSE_SEARCH_PATH='public'
# Off-box copy of the table data to BigQuery (backup.sh -> tools/pg_to_bq.py).
# Datasets are named <BQ_BACKUP_PREFIX><schema>; only those are ever written.
# BQ_BACKUP_PROJECT=my-gcp-project
# BQ_BACKUP_KEYFILE=/home/me/keys/backup-sa.json
# BQ_BACKUP_SCHEMAS=finances,tiller,notion
# BQ_BACKUP_PREFIX=selfhosted_backup_
ENV
echo "wrote $dir/.env"
