#!/usr/bin/env bash
# Fetch or renew the host's tailnet certificate for the `origin` service
# (profile "origin"). Tailscale certificates last 90 days; run this monthly.
#   infra/deploy/refresh-cert.sh [-d <deployment-dir>]
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dir="${NEXUS_DEPLOY_DIR:-}"
if [[ "${1:-}" == "-d" ]]; then dir="$2"; shift 2; fi
[[ -n "$dir" && -f "$dir/.env" ]] || { echo "usage: $(basename "$0") -d <deployment-dir> ... (or set NEXUS_DEPLOY_DIR); no .env in ${dir:-<unset>}" >&2; exit 1; }
host="$(grep '^ORIGIN_HOST=' "$dir/.env" | cut -d= -f2)"
mkdir -p "$dir/data/origin-certs"
sudo tailscale cert --cert-file "$dir/data/origin-certs/cert.pem" --key-file "$dir/data/origin-certs/key.pem" "$host" >/dev/null
sudo chown "$(id -u):$(id -g)" "$dir/data/origin-certs/"*.pem; chmod 644 "$dir/data/origin-certs/cert.pem"; chmod 640 "$dir/data/origin-certs/key.pem"
"$here/dc" -d "$dir" --profile origin up -d origin >/dev/null && "$here/dc" -d "$dir" --profile origin restart origin >/dev/null
echo "certificate for $host refreshed: $(openssl x509 -enddate -noout -in "$dir/data/origin-certs/cert.pem")"
