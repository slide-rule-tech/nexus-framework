#!/usr/bin/env bash
# Expose a deployment on the HOST's tailnet name with `tailscale serve`
# (tailnet only; never Funnel). Use this when the deployment has no Tailscale
# container of its own (no TS_AUTHKEY). Idempotent; touches only its own ports.
#   infra/deploy/serve-host.sh [-d <deployment-dir>] [on|off|status]
# Ports (HTTPS on the host's ts.net name -> localhost):
#   SERVE_WEB_PORT (4443) -> web, SERVE_API_PORT (4210) -> Convex API,
#   SERVE_SITE_PORT (4211) -> Convex HTTP actions, SERVE_DASH_PORT (4791) -> dashboard
set -euo pipefail
dir="${NEXUS_DEPLOY_DIR:-}"
if [[ "${1:-}" == "-d" ]]; then dir="$2"; shift 2; fi
[[ -n "$dir" && -f "$dir/.env" ]] || { echo "usage: $(basename "$0") -d <deployment-dir> ... (or set NEXUS_DEPLOY_DIR); no .env in ${dir:-<unset>}" >&2; exit 1; }
set -a; . "$dir/.env"; set +a
ts=(tailscale); tailscale serve status >/dev/null 2>&1 || ts=(sudo tailscale)
map=(
  "${SERVE_WEB_PORT:-4443}:${HOST_WEB_PORT}"
  "${SERVE_API_PORT:-4210}:${HOST_CONVEX_API_PORT}"
  "${SERVE_SITE_PORT:-4211}:${HOST_CONVEX_SITE_PORT}"
  "${SERVE_DASH_PORT:-4791}:${HOST_DASHBOARD_PORT}"
)
case "${1:-on}" in
  on)  for m in "${map[@]}"; do "${ts[@]}" serve --bg --https="${m%%:*}" "http://127.0.0.1:${m##*:}" >/dev/null; echo "serve :${m%%:*} -> 127.0.0.1:${m##*:}"; done ;;
  off) for m in "${map[@]}"; do "${ts[@]}" serve --https="${m%%:*}" off >/dev/null 2>&1 || true; echo "serve :${m%%:*} off"; done ;;
  status) "${ts[@]}" serve status | grep -E ":(${SERVE_WEB_PORT:-4443}|${SERVE_API_PORT:-4210}|${SERVE_SITE_PORT:-4211}|${SERVE_DASH_PORT:-4791}) " -A1 || echo "no mappings" ;;
esac
