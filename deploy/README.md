# Running the server

The app lives in `/opt/waiver` on your server and runs as two Docker containers:
- `app`: the waiver system
- `caddy`: HTTPS (certificates renew themselves)

Connect with `ssh root@YOUR-SERVER-IP` (Windows: PuTTY, with your key loaded in Pageant).

## Update to new code

From the project folder on your computer:

```bash
./deploy/deploy.sh root@YOUR-SERVER-IP          # Mac / Linux
.\deploy\deploy.ps1 -Server YOUR-SERVER-IP      # Windows (or set deploy\deploy.config.ps1 once)
```

It uploads the code (never your local `.env` or data), rebuilds and restarts. It takes about a minute.

## Settings

Server settings are in `/opt/waiver/.env`. A copy from the first setup is in `deploy/server.env` on
your computer: it holds the first admin password, so keep it private. After editing on the server:

```bash
cd /opt/waiver && nano .env && docker compose up -d
```

- **`BASE_URL`**: the address links and QR codes use.
- **`SITE_ADDRESSES`**: every address Caddy should serve, comma separated, e.g.
  `waivers.example.com, 203-0-113-10.sslip.io` (keep the sslip.io one if a webhook already uses it).
- **`ADMIN_PASSWORD`**: only used to create the first login. Change passwords in the admin.

## Logs and status

```bash
cd /opt/waiver
docker compose ps              # both should be "running"
docker compose logs -f app     # app log (Ctrl+C to stop)
docker compose logs caddy      # HTTPS / certificate messages
```

## Backups

- **Every night at 3:30 am:** the database, signed PDFs and uploads are copied to `/opt/waiver/backups`, and 14 days are kept.
- **A copy off the server:** turn on your host's backups too (e.g. DigitalOcean → Droplet → Backups), or download a backup now and then.
- **Back up now:** `bash /opt/waiver/deploy/backup.sh`

### Restore

```bash
cd /opt/waiver && docker compose stop app
gunzip -c backups/waiver-YYYYMMDD-HHMM.db.gz > data/waiver.db && rm -f data/waiver.db-wal data/waiver.db-shm
tar -xzf backups/files-YYYYMMDD-HHMM.tgz -C data
chown -R 1000:1000 data && docker compose start app
```

## Demo data

To try the Queue's game-master heads-up with fake bookings, two games for tonight with players,
history, a birthday and a staff note:

```bash
ssh root@YOUR-SERVER-IP "cd /opt/waiver && docker compose exec -T -e DEMO=add app node --input-type=module -" < scripts/demo-data.mjs
```

Remove it all again with `DEMO=remove` in place of `DEMO=add`.
