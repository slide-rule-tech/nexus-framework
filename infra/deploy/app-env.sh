#!/usr/bin/env bash
# Set the app's Convex environment variables on a deployment from its .env,
# deploy the functions, and install the static JWKS. Idempotent.
#   infra/deploy/app-env.sh [-d <deployment-dir>] <site-url>
# Secrets it generates once (BETTER_AUTH_SECRET) are appended to the .env.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dir="${NEXUS_DEPLOY_DIR:-}"
if [[ "${1:-}" == "-d" ]]; then dir="$2"; shift 2; fi
[[ -n "$dir" && -f "$dir/.env" ]] || { echo "usage: $(basename "$0") -d <deployment-dir> ... (or set NEXUS_DEPLOY_DIR); no .env in ${dir:-<unset>}" >&2; exit 1; }
site_url="${1:?usage: app-env.sh [-d dir] <site-url>}"
app="${NEXUS_APP_DIR:-$(sed -n "s/^NEXUS_APP_DIR=//p" "$dir/.env" | tr -d "\"'")}"
[[ -d "$app/convex" ]] || { echo "set NEXUS_APP_DIR in $dir/.env to the app folder (the one holding convex/)" >&2; exit 1; }
grep -q '^BETTER_AUTH_SECRET=' "$dir/.env" || echo "BETTER_AUTH_SECRET='$(openssl rand -base64 32)'" >> "$dir/.env"
# Only the deployment's own .env counts: a key in the caller's shell (another
# project's Nango or Anthropic key) must never be copied onto this deployment.
unset NANGO_SECRET_KEY ANTHROPIC_API_KEY WAREHOUSE_SEARCH_PATH
set -a; . "$dir/.env"; set +a
C=("$here/convex" -d "$dir"); cd "$app"
pg() { echo "postgresql://$1:$2@postgres:5432/warehouse"; }
"${C[@]}" env set SITE_URL "$site_url" >/dev/null
"${C[@]}" env set BETTER_AUTH_SECRET "$BETTER_AUTH_SECRET" >/dev/null
"${C[@]}" env set WAREHOUSE_READER_URL "$(pg warehouse_reader "$WAREHOUSE_READER_PASSWORD")" >/dev/null
"${C[@]}" env set WAREHOUSE_WRITER_URL "$(pg warehouse_writer "$WAREHOUSE_WRITER_PASSWORD")" >/dev/null
"${C[@]}" env set WAREHOUSE_OWNER_URL "$(pg warehouse_owner "$WAREHOUSE_OWNER_PASSWORD")" >/dev/null
"${C[@]}" env set WAREHOUSE_SEARCH_PATH "${WAREHOUSE_SEARCH_PATH:-public}" >/dev/null
[[ -n "${NANGO_SECRET_KEY:-}" ]] && "${C[@]}" env set NANGO_SECRET_KEY "$NANGO_SECRET_KEY" >/dev/null
[[ -n "${ANTHROPIC_API_KEY:-}" ]] && "${C[@]}" env set ANTHROPIC_API_KEY "$ANTHROPIC_API_KEY" >/dev/null
[[ -e node_modules/typescript ]] || { mkdir -p node_modules; ln -sfn ../../../node_modules/typescript node_modules/typescript; }
"${C[@]}" env get JWKS 2>/dev/null | grep -q . || "${C[@]}" env set JWKS '[]' >/dev/null
"${C[@]}" deploy -y >/dev/null
if "${C[@]}" env get JWKS 2>/dev/null | grep -qx '\[\]' ||  ! "${C[@]}" env get JWKS 2>/dev/null | grep -q keys; then
  "${C[@]}" env set JWKS "$("${C[@]}" run auth:getLatestJwks 2>/dev/null)" >/dev/null
  "${C[@]}" deploy -y >/dev/null
fi
"${C[@]}" env list | cut -d= -f1 | tr '\n' ' '; echo
