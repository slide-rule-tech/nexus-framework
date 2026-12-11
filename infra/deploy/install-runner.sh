#!/usr/bin/env bash
# Install a GitHub Actions runner on this host for ONE repository, so a
# workflow there can run release.sh against a deployment on this host.
#
#   infra/deploy/install-runner.sh <owner/repo> [<label>]
#
# - Register it only to a PRIVATE repository whose every writer you trust: a
#   runner executes whatever its workflows say, as this user, next to the
#   deployments' secrets. Never to a public repository (a pull request from
#   anyone could run code here); the script refuses one.
# - Needs `gh` signed in as an admin of the repository (it asks GitHub for a
#   registration token) and `loginctl enable-linger` for this user.
# - The runner lives in ~/actions-runners/<owner>-<repo>/ and runs as a
#   systemd user service, actions-runner-<owner>-<repo>, through `sg docker`
#   (the user manager may predate membership of the docker group).
# - Labels: self-hosted, linux, x64 and <label> (default: this host's name).
#   A workflow selects it with `runs-on: [self-hosted, <label>]`.
set -euo pipefail
repo="${1:?usage: install-runner.sh <owner/repo> [<label>]}"
label="${2:-$(hostname -s)}"
gh="$(command -v gh)"
[[ "$("$gh" api "repos/$repo" --jq .private)" == "true" ]] || { echo "refusing: $repo is not private" >&2; exit 1; }

name="${repo/\//-}"
home="$HOME/actions-runners/$name"
unit="actions-runner-$name"
mkdir -p "$home"; cd "$home"

if [[ ! -x ./run.sh ]]; then
  version="$("$gh" api repos/actions/runner/releases/latest --jq .tag_name | sed 's/^v//')"
  curl -fsSL -o runner.tgz "https://github.com/actions/runner/releases/download/v$version/actions-runner-linux-x64-$version.tar.gz"
  tar -xzf runner.tgz && rm runner.tgz
fi
if [[ ! -f .runner ]]; then
  token="$("$gh" api -X POST "repos/$repo/actions/runners/registration-token" --jq .token)"
  ./config.sh --unattended --url "https://github.com/$repo" --token "$token" \
    --name "$(hostname -s)" --labels "$label" --work _work --replace
fi

u="$HOME/.config/systemd/user"; mkdir -p "$u"
cat > "$u/$unit.service" <<U
[Unit]
Description=GitHub Actions runner for $repo
After=network-online.target
[Service]
WorkingDirectory=$home
ExecStart=/usr/bin/sg docker -c "$home/run.sh"
Restart=always
RestartSec=10
KillSignal=SIGINT
[Install]
WantedBy=default.target
U
systemctl --user daemon-reload
systemctl --user enable --now "$unit.service"
systemctl --user --no-pager status "$unit.service" | head -5
