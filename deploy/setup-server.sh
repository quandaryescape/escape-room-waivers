#!/usr/bin/env bash
# One-time setup for a fresh Ubuntu 24.04 droplet. Safe to run again.
#   bash /opt/waiver/deploy/setup-server.sh <public-ip> [domain] [time zone] ["Business Name"]
#   e.g. bash /opt/waiver/deploy/setup-server.sh 203.0.113.10 waivers.example.com America/Denver "Mountain Escapes"
set -euo pipefail
IP="${1:?usage: setup-server.sh <public-ip> [domain] [time zone] [business name]}"
DOMAIN="${2:-}"
ZONE="${3:-America/New_York}"
NAME="${4:-My Escape Room}"
APP=/opt/waiver

export DEBIAN_FRONTEND=noninteractive
dpkg --configure -a || true   # finish any install that was interrupted
apt-get update -q
apt-get install -y -q docker.io docker-compose-v2 sqlite3 ufw unattended-upgrades
systemctl enable --now docker

# Small droplets: 1 GB swap so image builds don't run out of memory.
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  grep -q /swapfile /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

# Firewall: SSH, HTTP, HTTPS only.
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw --force enable

# Data folder, owned by the app's user inside the container (uid 1000).
mkdir -p "$APP/data" "$APP/backups"
chown 1000:1000 "$APP/data"

# Production settings, created once with fresh secrets. Edit later with: nano /opt/waiver/.env
if [ ! -f "$APP/.env" ]; then
  SSLIP="$(echo "$IP" | tr . -).sslip.io"
  cat > "$APP/.env" <<EOF
# Public address used in links and QR codes (your domain once its DNS points at this server).
BASE_URL=https://${DOMAIN:-$SSLIP}
# Addresses Caddy serves (and gets HTTPS certificates for), comma separated.
SITE_ADDRESSES=${DOMAIN:+$DOMAIN, }$SSLIP
TZ=$ZONE
BUSINESS_NAME=$NAME
ADMIN_USERNAME=admin
ADMIN_PASSWORD=$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-20)
APP_SECRET=$(openssl rand -hex 32)

# Email (waiver copies + booking invites). Fill in to turn on.
SMTP_HOST=
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=
SMTP_PASS=
MAIL_FROM=
EOF
  chmod 600 "$APP/.env"
fi

# Nightly backup at 3:30am (server time), keeping 14 days.
cat > /etc/cron.d/waiver-backup <<EOF
30 3 * * * root bash $APP/deploy/backup.sh >> /var/log/waiver-backup.log 2>&1
EOF

echo "Setup done."
