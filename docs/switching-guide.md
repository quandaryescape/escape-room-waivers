# Switching from your old waiver system

The goal: guests never notice, nothing is lost, and there's always a way back. Keep your old
system running until the new one has worked for a full busy week.

## 1. Get ready

**Prove it holds up**
- [ ] Run the stress test against a test copy (see [Load testing](#load-testing)), ideally on the real server.

**People**
- [ ] Give each staff member their own login (Setup → Logins), linked to their game master name.
- [ ] A 15-minute walkthrough with staff:
  - signing a waiver as a guest (new, returning, with kids)
  - the Queue: photos, the Complete row and its checkboxes, deleting no-shows
  - overdue games and the number on the Queue menu
- [ ] Turn on the end-of-day email (Setup → Queue & reminders) so you see any games left open.
- [ ] Have a lawyer approve your waiver text and e-signature wording.

**Bookings and email**
- [ ] The Today page matches your booking system for today and tomorrow.
- [ ] Booking system webhook connected, for booker emails and instant updates (Setup → Bookings).
- [ ] Add "Sign your waiver before you arrive: https://YOUR-ADDRESS/date" to your booking confirmation emails.
- [ ] Check your email provider's daily limit. Waiver copies, team photos, review requests and
  marketing all count. Upgrade before big days or marketing campaigns if you're near it.

**Devices at the venue**
- [ ] Each kiosk tablet:
  - open your waiver address and add it to the home screen (it opens full-screen like an app)
  - lock it to that app (iPad: Guided Access; Android: screen pinning)
  - auto-lock off, plugged in
  - sign one full test waiver on it
- [ ] Lobby TV: open `https://YOUR-ADDRESS/leaderboard?tv=1`.
- [ ] Print the QR flyer (Setup → Links & QR code) and replace the old system's QR signs.
- [ ] Check that phones can open the waiver on both your venue Wi-Fi and cell data.

**Safety nets**
- [ ] An uptime alert: a free monitor (e.g. UptimeRobot) checking `https://YOUR-ADDRESS/healthz` every few minutes.
- [ ] A copy of your backups off the server (your host's backups, or download them regularly).
- [ ] One restore drill on a test copy (see [deploy/README.md](../deploy/README.md)).
- [ ] Paper waivers at the desk, in case the internet is down.

**Clean slate**
- [ ] Queue: delete test games, and "Clear ... with no waivers" for old no-shows, so the overdue count starts at 0.

## 2. Parallel week (soft launch)

- Use the new system for every game, with the old one kept open as the backup.
- Every day, check:
  - the end-of-day email (empty means every game got completed)
  - that teams get their results email
  - a few signed waiver PDFs
  - the overdue count during the day
- The day before the full switch, **export your customers from the old system again and import them**
  (Setup → Import customers). It merges without duplicates, so recent guests can use returning check-in.

## 3. Switch day

- Morning:
  - new QR signs up
  - tablets on the new address
  - booking emails updated
  - paper waivers at the desk
- Rush hour: one person keeps an eye on the Queue.
- After closing: the end-of-day email should say nothing is left open.

## 4. After

- Keep the old system for at least 30 days.
- **Before cancelling it, download every signed waiver and record you can.** Ask your lawyer how long
  to keep them; minors' waivers are often kept until well after they turn 18.

## If something goes wrong

| Problem | What to do |
|---|---|
| Site won't load | Paper waivers at the desk. Check your uptime alert and your host's status page. Redeploy to restart. |
| Guests see "Too many attempts" | Limits are per email with a high ceiling per internet address, so this shouldn't happen. Check the app log. |
| Emails stop | Setup → Email → Send test. Daily limit reached? Is the server's IP allowed by your email provider? |
| A game was deleted by mistake | Games → Status: Cancelled → open it → set Status back to Open. |
| Need yesterday's data | Nightly backups in `/opt/waiver/backups` (see deploy/README.md). |

## Load testing

The stress test runs against a **test copy** in test mode:
- emails are logged but not sent
- nothing is posted to social media
- bookings aren't synced

It refuses to run against anything else.

```bash
# A local test copy with 25,000 fake customers (first time only). loadtest/local.env needs at least:
#   PORT=3100  BASE_URL=http://localhost:3100  DATA_DIR=<a folder on a local disk>  TEST_MODE=1
#   ADMIN_USERNAME=loadtest  ADMIN_PASSWORD=<anything>  LOADTEST_USER=loadtest  LOADTEST_PASSWORD=<the same>
node --env-file=loadtest/local.env loadtest/seed.js
node --env-file=loadtest/local.env src/server.js      # in another terminal

# A realistic peak, then a 10x rush:
node --env-file=loadtest/local.env loadtest/run.js --target http://localhost:3100 --guests 30 --minutes 5
node --env-file=loadtest/local.env loadtest/run.js --target http://localhost:3100 --guests 200 --minutes 3 --think 20 --staff 3
```

**What it simulates:**
- guests arriving in groups (some returning, some with kids), all from one internet address like a venue's Wi-Fi
- staff uploading phone-size photos and completing games
- two lobby TVs
- the owner opening Stats

It ends with a pass/fail report: every waiver went through, nothing was blocked, response times,
the longest server stall, and peak memory.
