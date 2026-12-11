#!/usr/bin/env bash
# Release the app at one commit to one deployment: build, deploy, check.
#
#   infra/deploy/release.sh -d <deployment-dir> [--repo <dir>] [--tag <tag>]
#       [--after-convex <function>]... [--dbt auto|always|never]
#
# --repo          The app's repository checkout (default: the folder above
#                 NEXUS_APP_DIR). The app is <repo>/app, dbt is <repo>/dbt.
# --tag           Image tag (default: <COMPOSE_PROJECT_NAME>-<short commit>).
#                 Per deployment: the web image bakes in the deployment's URLs,
#                 and two deployments on one host may share image names.
# --after-convex  A Convex function to run after the functions deploy, e.g. one
#                 that adds missing app-table columns. Repeatable.
# --dbt           auto (default): rebuild dbt's tables when dbt/ changed since
#                 the last release (or there is no record of one).
#
# In order, so that a failure changes as little as possible:
#   1. Build the web image (and the dbt image, when <repo>/dbt has a
#      Dockerfile). A build failure stops here: nothing live has changed.
#   2. Deploy the Convex functions, then each --after-convex function.
#   3. Switch WEB_IMAGE in .env, restart web, wait for it to answer. If it
#      does not, switch back to the previous image and fail.
#   4. Switch DBT_IMAGE; when dbt changed, run a build. If the build fails,
#      switch DBT_IMAGE back (the nightly build then runs the old project).
#   5. verify.sh, reported. A failing check fails the release but rolls
#      nothing back: most checks (backup age, disk) are not about the release.
#   6. Keep this deployment's newest five images of each, plus the ones in use.
#
# The release is recorded in <dir>/release.state (commit, images) and
# appended to <dir>/logs/release.log. A lock keeps two releases apart.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dir="${NEXUS_DEPLOY_DIR:-}"
if [[ "${1:-}" == "-d" ]]; then dir="$2"; shift 2; fi
[[ -n "$dir" && -f "$dir/.env" ]] || { echo "usage: $(basename "$0") -d <deployment-dir> ... (or set NEXUS_DEPLOY_DIR); no .env in ${dir:-<unset>}" >&2; exit 1; }

envget() { sed -n "s/^$1=//p" "$dir/.env" | tail -1 | tr -d "\"'"; }
repo=""; tag=""; dbt_mode=auto; after=()
while (( $# )); do
  case "$1" in
    --repo) repo="$2"; shift 2 ;;
    --tag) tag="$2"; shift 2 ;;
    --after-convex) after+=("$2"); shift 2 ;;
    --dbt) dbt_mode="$2"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 1 ;;
  esac
done
[[ -n "$repo" ]] || repo="$(cd "$(envget NEXUS_APP_DIR)/.." && pwd)"
app="$repo/app"
[[ -d "$app/convex" ]] || { echo "no app at $app (convex/ missing)" >&2; exit 1; }
sha="$(git -C "$repo" rev-parse HEAD)"
project="$(envget COMPOSE_PROJECT_NAME)"
[[ -n "$tag" ]] || tag="$project-$(git -C "$repo" rev-parse --short=12 HEAD)"

mkdir -p "$dir/logs"
exec 9>"$dir/.release.lock"; flock -n 9 || { echo "[release] another release holds the lock" >&2; exit 1; }
log() { echo "[release] $(date -u +%FT%TZ) $*" | tee -a "$dir/logs/release.log"; }

setenv() { # key value: replace the line in .env, keeping the file's mode
  local tmp; tmp="$(mktemp "$dir/.env.XXXXXX")"
  awk -v k="$1" -v v="$2" 'BEGIN{d=0} $0 ~ "^"k"=" {print k"="v; d=1; next} {print} END{if(!d) print k"="v}' "$dir/.env" > "$tmp"
  chmod --reference="$dir/.env" "$tmp"; mv "$tmp" "$dir/.env"
}
cx() { ( cd "$app" && "$here/convex" -d "$dir" "$@" ); }

web_prev="$(envget WEB_IMAGE)"; dbt_prev="$(envget DBT_IMAGE)"
web_new="${web_prev%%:*}:$tag"; dbt_new="${dbt_prev%%:*}:$tag"
last_sha="$(sed -n 's/^sha=//p' "$dir/release.state" 2>/dev/null || true)"
has_dbt=0; [[ -f "$repo/dbt/Dockerfile" && -n "$dbt_prev" ]] && has_dbt=1
run_dbt=0
case "$dbt_mode" in
  always) run_dbt=$has_dbt ;;
  never) run_dbt=0 ;;
  auto)
    if (( has_dbt )); then
      if [[ -z "$last_sha" ]] || ! git -C "$repo" cat-file -e "$last_sha^{commit}" 2>/dev/null \
        || ! git -C "$repo" diff --quiet "$last_sha" "$sha" -- dbt; then run_dbt=1; fi
    fi ;;
  *) echo "--dbt must be auto, always or never" >&2; exit 1 ;;
esac
log "start $sha (last ${last_sha:-none}) web $web_prev -> $web_new; dbt build: $run_dbt"

# 1. Images.
docker build -q -f "$app/Dockerfile" -t "$web_new" \
  --build-arg VITE_CONVEX_URL="$(envget CONVEX_CLOUD_ORIGIN)" \
  --build-arg VITE_CONVEX_SITE_URL="$(envget CONVEX_SITE_ORIGIN)" "$repo" >/dev/null
log "built $web_new"
if (( has_dbt )); then docker build -q -t "$dbt_new" "$repo/dbt" >/dev/null; log "built $dbt_new"; fi

# 2. Convex.
cx deploy -y >/dev/null
log "convex functions deployed"
for fn in "${after[@]}"; do cx run "$fn" >/dev/null; log "ran $fn"; done

# 3. Web.
answers() {
  local port; port="$(envget HOST_WEB_PORT)"
  for _ in $(seq 1 45); do
    curl -s -o /dev/null --max-time 5 "http://127.0.0.1:$port/" && return 0
    sleep 2
  done
  return 1
}
setenv WEB_IMAGE "$web_new"
"$here/dc" -d "$dir" up -d web >/dev/null 2>&1
if ! answers; then
  log "web did not answer on $web_new; back to $web_prev"
  setenv WEB_IMAGE "$web_prev"; "$here/dc" -d "$dir" up -d web >/dev/null 2>&1
  exit 1
fi
log "web on $web_new"

# 4. dbt.
if (( has_dbt )); then
  setenv DBT_IMAGE "$dbt_new"
  if (( run_dbt )); then
    if "$here/dbt-run.sh" -d "$dir"; then log "dbt build ok on $dbt_new"
    else
      log "dbt build failed on $dbt_new; DBT_IMAGE back to $dbt_prev (log: $dir/logs/dbt-last.log)"
      setenv DBT_IMAGE "$dbt_prev"; exit 1
    fi
  fi
fi

# 6. Prune (before the report, so a failing check still prunes).
for name in "${web_new%%:*}" "${dbt_new%%:*}"; do
  docker image ls "$name" --format '{{.Tag}}' | grep "^$project-[0-9a-f]\\{12\\}\$" | tail -n +6 | while read -r old; do
    [[ "$name:$old" == "$(envget WEB_IMAGE)" || "$name:$old" == "$(envget DBT_IMAGE)" ]] && continue
    docker image rm "$name:$old" >/dev/null 2>&1 || true
  done
done

printf 'sha=%s\nweb=%s\ndbt=%s\nat=%s\n' "$sha" "$(envget WEB_IMAGE)" "$(envget DBT_IMAGE)" "$(date -u +%FT%TZ)" > "$dir/release.state"

# 5. Report.
if "$here/verify.sh" -d "$dir"; then log "released $sha; verify ok"
else log "released $sha; verify reported a failure (see above)"; exit 1; fi
