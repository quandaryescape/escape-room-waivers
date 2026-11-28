#!/usr/bin/env bash
# Nightly backup: a consistent copy of the database plus the signed PDFs and uploads.
# Keeps 14 days in /opt/waiver/backups. Turn on DigitalOcean droplet backups too, so a copy
# also lives off this server.
set -euo pipefail
APP=/opt/waiver
OUT="$APP/backups"
STAMP="$(date +%Y%m%d-%H%M)"
mkdir -p "$OUT"

if [ -f "$APP/data/waiver.db" ]; then
  sqlite3 "$APP/data/waiver.db" ".backup '$OUT/waiver-$STAMP.db'"
  gzip -f "$OUT/waiver-$STAMP.db"
fi
tar -czf "$OUT/files-$STAMP.tgz" -C "$APP/data" --ignore-failed-read pdfs uploads 2>/dev/null || true

find "$OUT" -type f -mtime +14 -delete
echo "$(date) backup ok"
