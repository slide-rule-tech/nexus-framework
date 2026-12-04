#!/usr/bin/env bash
# Install systemd user timers for one deployment (needs `loginctl enable-linger`):
#   <project>-backup        nightly 08:15 UTC   backup.sh
#   <project>-dbt           nightly 10:30 UTC   dbt-run.sh (full build)
#   <project>-dbt-poll      every 10 minutes    dbt-run.sh --poll (build requests from the app)
#   <project>-cert          monthly             refresh-cert.sh (only when ORIGIN_HOST is set)
#   infra/deploy/install-timers.sh [-d <deployment-dir>]
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dir="${NEXUS_DEPLOY_DIR:-}"
if [[ "${1:-}" == "-d" ]]; then dir="$2"; shift 2; fi
[[ -n "$dir" && -f "$dir/.env" ]] || { echo "usage: $(basename "$0") -d <deployment-dir> ... (or set NEXUS_DEPLOY_DIR); no .env in ${dir:-<unset>}" >&2; exit 1; }
project="$(grep '^COMPOSE_PROJECT_NAME=' "$dir/.env" | cut -d= -f2)"
u="$HOME/.config/systemd/user"; mkdir -p "$u" "$dir/logs"
unit() { # name, calendar, command
  cat > "$u/$project-$1.service" <<U
[Unit]
Description=$project $1
[Service]
Type=oneshot
# sg: the user manager may predate membership of the docker group
ExecStart=/usr/bin/sg docker -c "$3 -d $dir ${4:-}"
StandardOutput=append:$dir/logs/$1.log
StandardError=append:$dir/logs/$1.log
U
  cat > "$u/$project-$1.timer" <<U
[Unit]
Description=$project $1
[Timer]
OnCalendar=$2
Persistent=true
RandomizedDelaySec=300
[Install]
WantedBy=timers.target
U
  systemctl --user daemon-reload; systemctl --user enable --now "$project-$1.timer" >/dev/null
}
unit backup "*-*-* 08:15:00 UTC" "$here/backup.sh"
unit dbt "*-*-* 10:30:00 UTC" "$here/dbt-run.sh"
unit dbt-poll "*:0/10" "$here/dbt-run.sh" "--poll"
grep -q '^ORIGIN_HOST=' "$dir/.env" && unit cert "*-*-01 07:00:00 UTC" "$here/refresh-cert.sh"
systemctl --user list-timers --no-pager | grep "$project" || true
