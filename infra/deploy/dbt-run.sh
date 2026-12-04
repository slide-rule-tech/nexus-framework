#!/usr/bin/env bash
# Run dbt for one deployment, in the dbt container.
#   infra/deploy/dbt-run.sh [-d <deployment-dir>] [--poll] [dbt args…]
# Default command: dbt build --target prod.
# --poll: run only when the app has a pending build request (ingestion writes
# one after a nightly run); claims it, builds, and reports the outcome back.
# A lock keeps two runs from overlapping.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dir="${NEXUS_DEPLOY_DIR:-}"
if [[ "${1:-}" == "-d" ]]; then dir="$2"; shift 2; fi
[[ -n "$dir" && -f "$dir/.env" ]] || { echo "usage: $(basename "$0") -d <deployment-dir> ... (or set NEXUS_DEPLOY_DIR); no .env in ${dir:-<unset>}" >&2; exit 1; }
poll=0; if [[ "${1:-}" == "--poll" ]]; then poll=1; shift; fi
app="${NEXUS_APP_DIR:-$(sed -n "s/^NEXUS_APP_DIR=//p" "$dir/.env" | tr -d "\"'")}"
[[ -d "$app/convex" ]] || { echo "set NEXUS_APP_DIR in $dir/.env to the app folder (the one holding convex/)" >&2; exit 1; }
exec 9>"$dir/.dbt.lock"; flock -n 9 || { echo "[dbt] another run holds the lock"; exit 0; }
cx() { ( cd "$app" && "$here/convex" -d "$dir" "$@" ); }
id=""
if (( poll )); then
  claim="$(cx run ingestion/buildRequests:claim '{"runner":"host"}' 2>/dev/null || true)"
  id="$(printf '%s' "$claim" | python3 -c 'import sys,json
try: print((json.load(sys.stdin) or {}).get("id",""))
except Exception: print("")')"
  [[ -n "$id" ]] || exit 0
  echo "[dbt] $(date -u +%FT%TZ) claimed build request $id"
fi
args=("$@"); (( ${#args[@]} )) || args=(dbt build --target prod)
set +e
"$here/dc" -d "$dir" --profile dbt run --rm -T dbt "${args[@]}" > "$dir/logs/dbt-last.log" 2>&1; rc=$?
set -e
summary="$(grep -E 'Done\. PASS=' "$dir/logs/dbt-last.log" | tail -1 | sed 's/\x1b\[[0-9;]*m//g' || true)"
echo "[dbt] $(date -u +%FT%TZ) exit $rc ${summary}"
if [[ -n "$id" ]]; then
  ok=false; (( rc == 0 )) && ok=true
  cx run ingestion/buildRequests:complete "$(python3 -c 'import json,sys;print(json.dumps({"id":sys.argv[1],"ok":sys.argv[2]=="true","message":sys.argv[3][:500]}))' "$id" "$ok" "$summary")" >/dev/null
fi
exit $rc
