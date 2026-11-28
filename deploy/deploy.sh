#!/usr/bin/env bash
# Deploys this folder to your server and (re)starts it, from a Mac or Linux computer.
#   ./deploy/deploy.sh root@203.0.113.10 --setup waivers.example.com America/Denver "Mountain Escapes"
#        first time: installs Docker, firewall and nightly backups, creates the server's .env, starts the app
#   ./deploy/deploy.sh root@203.0.113.10
#        later: uploads the current code and restarts
# Uses your normal SSH key (ssh-agent / ~/.ssh). Never uploads your local .env or data.
set -euo pipefail
TARGET="${1:?usage: deploy.sh root@SERVER-IP [--setup [domain] [time zone] [business name]]}"
shift
SETUP=0
if [ "${1:-}" = "--setup" ]; then SETUP=1; shift; fi
DOMAIN="${1:-}"; ZONE="${2:-America/New_York}"; NAME="${3:-My Escape Room}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BUNDLE="$(mktemp -t waiver-deploy.XXXXXX)"
SSH_OPTS=(-o StrictHostKeyChecking=accept-new)

echo "Packing app..."
tar -C "$ROOT" -czf "$BUNDLE" --exclude=node_modules --exclude=./data --exclude=./.env --exclude=./.git --exclude=./.claude --exclude=./test \
  --exclude=./deploy/server.env --exclude=./deploy/deploy.config.ps1 --exclude=./loadtest/local.env --exclude='*.ppk' --exclude='*_key.txt' .

echo "Uploading..."
scp "${SSH_OPTS[@]}" "$BUNDLE" "$TARGET:/tmp/waiver-deploy.tgz"
rm -f "$BUNDLE"

IP="${TARGET#*@}"
SETUP_CMD=""
if [ "$SETUP" = 1 ]; then
  SETUP_CMD="bash /opt/waiver/deploy/setup-server.sh $(printf '%q' "$IP") $(printf '%q' "$DOMAIN") $(printf '%q' "$ZONE") $(printf '%q' "$NAME")"
fi

echo "Building and starting on the server (first time takes a few minutes)..."
ssh "${SSH_OPTS[@]}" "$TARGET" "set -e
mkdir -p /opt/waiver && umask 022
tar --warning=no-unknown-keyword --no-same-permissions --no-same-owner -xzf /tmp/waiver-deploy.tgz -C /opt/waiver
rm /tmp/waiver-deploy.tgz && chmod -R go-w /opt/waiver
$SETUP_CMD
cd /opt/waiver && docker compose up -d --build && docker image prune -f >/dev/null && docker compose ps"

if [ "$SETUP" = 1 ]; then
  scp "${SSH_OPTS[@]}" "$TARGET:/opt/waiver/.env" "$ROOT/deploy/server.env"
  chmod 600 "$ROOT/deploy/server.env"
  echo "Server settings saved to deploy/server.env (it has the first admin password; keep it private)."
fi
echo "Done."
