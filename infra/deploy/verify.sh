#!/usr/bin/env bash
# Health check for one deployment. Exit code 0 = all checks passed.
#   infra/deploy/verify.sh [-d <deployment-dir>]
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dir="${NEXUS_DEPLOY_DIR:-}"
if [[ "${1:-}" == "-d" ]]; then dir="$2"; shift 2; fi
[[ -n "$dir" && -f "$dir/.env" ]] || { echo "usage: $(basename "$0") -d <deployment-dir> ... (or set NEXUS_DEPLOY_DIR); no .env in ${dir:-<unset>}" >&2; exit 1; }
set -a; . "$dir/.env"; set +a
fail=0
check() { # name, command, expected substring
  local out; out="$(bash -c "$2" 2>&1)"
  if [[ "$out" == *"$3"* ]]; then printf '  ok    %s\n' "$1"; else printf '  FAIL  %s: %s\n' "$1" "$(echo "$out" | tail -1 | cut -c1-160)"; fail=1; fi
}
psql_() { "$here/dc" -d "$dir" exec -T -e PGPASSWORD="$2" postgres psql -U "$1" -d warehouse -Atc "$3"; }
export -f psql_; export here dir

check "postgres healthy"      "'$here/dc' -d '$dir' ps --format '{{.Health}}' postgres" "healthy"
check "convex backend healthy" "'$here/dc' -d '$dir' ps --format '{{.Health}}' backend" "healthy"
check "convex api answers"    "curl -s -m 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:${HOST_CONVEX_API_PORT}/version" "200"
check "http actions answer"   "curl -s -m 5 http://127.0.0.1:${HOST_CONVEX_SITE_PORT}/healthz" "ok"
check "reader can read"       "psql_ warehouse_reader '$WAREHOUSE_READER_PASSWORD' 'select 1'" "1"
check "reader cannot write"   "psql_ warehouse_reader '$WAREHOUSE_READER_PASSWORD' 'create table public._verify_w(i int)'" "ERROR"
if "$here/dc" -d "$dir" ps --format '{{.Service}}' | grep -qx web; then
  check "web answers"         "curl -s -m 8 -o /dev/null -w '%{http_code}' http://127.0.0.1:${HOST_WEB_PORT}/auth" "200"
fi
check "host ports are localhost-only" "ss -tlnH | awk '{print \$4}' | grep -E ':(${HOST_POSTGRES_PORT}|${HOST_CONVEX_API_PORT}|${HOST_CONVEX_SITE_PORT}|${HOST_WEB_PORT})\$' | grep -v '^127.0.0.1' | wc -l" "0"
newest="$(ls -1dt "$dir"/backups/*/ 2>/dev/null | head -1)"
if [[ -n "$newest" ]]; then
  age=$(( ( $(date +%s) - $(stat -c %Y "$newest") ) / 3600 ))
  check "last backup under 26 h old" "echo $(( age < 26 ? 1 : 0 ))" "1"
else printf '  FAIL  no backup has been taken\n'; fail=1; fi
if [[ -n "${BQ_BACKUP_PROJECT:-}" ]]; then
  # Newest run in <prefix>meta.backup_log (tools/pg_to_bq.py): prints "<hours old> <failed tables>".
  bq_age() {
    "${BQ_BACKUP_PYTHON:-$here/../../.venv/bin/python}" - <<'PY'
import os
from google.cloud import bigquery
from google.oauth2 import service_account
kf = os.environ.get("BQ_BACKUP_KEYFILE")
creds = service_account.Credentials.from_service_account_file(kf) if kf else None
c = bigquery.Client(project=os.environ["BQ_BACKUP_PROJECT"], credentials=creds)
t = f"`{os.environ['BQ_BACKUP_PROJECT']}.{os.environ.get('BQ_BACKUP_PREFIX') or 'selfhosted_backup_'}meta.backup_log`"
r = list(c.query(f"select timestamp_diff(current_timestamp(), max(run_at), hour) as h, "
                 f"countif(not ok) as bad from {t} where run_at = (select max(run_at) from {t})").result())[0]
print(r.h, r.bad)
PY
  }
  export -f bq_age; export BQ_BACKUP_PROJECT BQ_BACKUP_KEYFILE BQ_BACKUP_PREFIX BQ_BACKUP_PYTHON
  check "bigquery copy under 26 h old, all tables ok" \
    "bq_age | awk '{print (\$1 < 26 && \$2 == 0) ? \"yes\" : \"no: \" \$1 \" h old, \" \$2 \" tables failed\"}'" "yes"
fi
check "disk under 80%"        "df --output=pcent '$dir' | tail -1 | tr -dc 0-9 | awk '{print (\$1<80)?\"yes\":\"no\"}'" "yes"
printf '  info  memory: %s\n' "$(docker stats --no-stream --format '{{.Name}} {{.MemUsage}}' 2>/dev/null | grep "^${COMPOSE_PROJECT_NAME}-" | sed 's/ \/.*//' | tr '\n' ';')"
exit $fail
