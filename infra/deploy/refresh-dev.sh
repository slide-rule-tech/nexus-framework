#!/usr/bin/env bash
# Replace a DEVELOPMENT deployment's data with a snapshot of another
# deployment (normally last night's backup of live), then put the development
# deployment's own settings back.
#
#   infra/deploy/refresh-dev.sh -d <dev-deployment-dir> <snapshot-dir>
#
# Refuses unless <dev-deployment-dir>/.env has NEXUS_DEPLOYMENT_KIND=dev, so it
# can never be pointed at live. Everything in the dev deployment's data/ is
# deleted. Its .env decides its addresses and secrets; nothing of live's
# Convex environment (Nango, Anthropic, schedules) comes across, because a
# Convex export carries data, not environment variables.
#
# Optional in the dev .env:
#   SITE_URL              the dev app's address (app-env.sh)
#   MCP_DEV_TOKEN, MCP_DEV_USER_EMAIL   a dev-only MCP test token
#   NANGO_SECRET_KEY, ANTHROPIC_API_KEY  only if dev should reach those
#   SOURCE_DEPLOYMENT_DIR the deployment the snapshots come from (on this host).
#                         Its BETTER_AUTH_SECRET is copied into dev: the
#                         snapshot's sign-in keys are encrypted with it, and
#                         with any other secret every page says
#                         "Authentication required".
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[[ "${1:-}" == "-d" && $# -eq 3 ]] || { echo "usage: refresh-dev.sh -d <dev-deployment-dir> <snapshot-dir>" >&2; exit 1; }
dir="$(cd "$2" && pwd)"; snap="$(cd "$3" && pwd)"
env_get() { sed -n "s/^$1=//p" "$dir/.env" | tail -1 | tr -d "\"'"; }

[[ "$(env_get NEXUS_DEPLOYMENT_KIND)" == "dev" ]] || {
  echo "$dir/.env does not say NEXUS_DEPLOYMENT_KIND=dev; refusing to wipe it" >&2; exit 1; }
[[ "$snap" != "$dir"/* ]] || { echo "the snapshot is inside the deployment being wiped" >&2; exit 1; }
[[ -f "$snap/warehouse.dump" && -f "$snap/convex.zip" ]] || { echo "not a snapshot: $snap" >&2; exit 1; }
site_url="$(env_get SITE_URL)"
[[ -n "$site_url" ]] || { echo "set SITE_URL in $dir/.env (the dev app's address)" >&2; exit 1; }

src="$(env_get SOURCE_DEPLOYMENT_DIR)"
if [[ -n "$src" ]]; then
  [[ -f "$src/.env" ]] || { echo "SOURCE_DEPLOYMENT_DIR has no .env: $src" >&2; exit 1; }
  secret="$(sed -n 's/^BETTER_AUTH_SECRET=//p' "$src/.env" | tail -1 | tr -d "\"'")"
  [[ -n "$secret" ]] || { echo "no BETTER_AUTH_SECRET in $src/.env" >&2; exit 1; }
  if [[ "$(env_get BETTER_AUTH_SECRET)" != "$secret" ]]; then
    sed -i '/^BETTER_AUTH_SECRET=/d' "$dir/.env"
    echo "BETTER_AUTH_SECRET='$secret'" >> "$dir/.env"
    echo "[refresh-dev] BETTER_AUTH_SECRET copied from $src"
  fi
else
  echo "[refresh-dev] WARNING: SOURCE_DEPLOYMENT_DIR unset; unless dev's BETTER_AUTH_SECRET equals the snapshot source's, sign-in will fail" >&2
fi

echo "[refresh-dev] stopping $dir and deleting its data"
"$here/dc" -d "$dir" --profile '*' down --remove-orphans
# The data folders belong to container users; delete them from a container.
docker run --rm -v "$dir:/d" alpine:3 sh -c 'rm -rf /d/data/postgres /d/data/convex /d/data/storage'
# The admin key belongs to the old Convex instance data; restore makes a new one.
sed -i '/^CONVEX_SELF_HOSTED_ADMIN_KEY=/d' "$dir/.env"

"$here/restore.sh" -d "$dir" "$snap"
"$here/app-env.sh" -d "$dir" "$site_url" >/dev/null

app="$(env_get NEXUS_APP_DIR)"
C=("$here/convex" -d "$dir")
( cd "$app"
  "${C[@]}" env set NEXUS_DEPLOYMENT_KIND dev >/dev/null
  tok="$(env_get MCP_DEV_TOKEN)"; who="$(env_get MCP_DEV_USER_EMAIL)"
  if [[ -n "$tok" && -n "$who" ]]; then
    "${C[@]}" env set MCP_DEV_TOKEN "$tok" >/dev/null
    "${C[@]}" env set MCP_DEV_USER_EMAIL "$who" >/dev/null
  fi
  for k in TRUSTED_ORIGINS MCP_PUBLIC_URL; do
    v="$(env_get "$k")"; [[ -n "$v" ]] && "${C[@]}" env set "$k" "$v" >/dev/null
  done
  # Never on in dev: it would pull every source a second time.
  "${C[@]}" env remove ENABLE_SCHEDULED_JOBS >/dev/null 2>&1 || true
  echo "[refresh-dev] Convex env: $("${C[@]}" env list | cut -d= -f1 | tr '\n' ' ')"
)
"$here/dc" -d "$dir" up -d
echo "[refresh-dev] done from $(basename "$snap"); run verify.sh -d $dir"
