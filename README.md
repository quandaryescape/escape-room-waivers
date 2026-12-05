# Escape Room Waivers

A self-hosted waiver, check-in and game-management system built for escape rooms. Guests sign
on a kiosk tablet or their own phone; staff run the day from a queue; teams get their photos,
results and a review request when the game is done. It runs on one small server that you own.

> **Legal note:** the sample waiver, privacy policy and terms are templates. Have a lawyer in your
> state review your waiver text and e-signature wording before you use it with real guests.

## What it does

**Waivers and check-in**
- Kiosk mode for tablets at the front desk, plus "sign before you arrive" links and QR codes
- A live page that opens on the games starting around now, so guests tap theirs instead of picking a room and a time
- Parents and guardians sign for minors; adults can't be signed as minors
- Returning guests check in with email + last name, and their details are filled in for them
- A question builder: pick the questions, required or optional, with your own custom ones
- Every signature is stored with the exact waiver text, a signed PDF and an optional emailed copy

**Bookings**
- Sync from Resova (calendar feed and webhooks), or any booking system through a simple webhook
- Bookings become games automatically, with "5 of 6 signed" status and per-booking waiver links

**Running games**
- Today page and a Queue grouped by start time, with colour-coded waiver status and overdue warnings
- Complete a game in one row, choosing whether to email photos, post to social media and ask for a review
- A heads-up for game masters about each group: returning players, anyone who has played this room
  before, birthdays, first-timers, staff notes
- Staff logins (limited access) and admin logins; a Discord bot for `/photo`, `/complete` and `/queue`

**Team photos and results**
- Upload photos, or pick them from Google Photos; borders or a frame image, different for each room
- A simple photo editor (move, zoom, crop, add space, e.g. more room above heads for a frame); photos that aren't the frame's shape are cropped to their best part or shown whole, automatically
- A results email with photos, escape time, leaderboard rank, achievements and the game master's note
- Instagram and Facebook Page posting, tagging players who gave their Instagram handle
- Game master profile cards with photo, bio, and Venmo / Cash App / PayPal tip buttons and QR codes

**Reviews, leaderboards and stats**
- 5-star rating requests; high ratings get one-tap Google / Yelp / Tripadvisor links, others can send private feedback
- A public leaderboard with a lobby TV mode, achievements and shareable game pages
- Stats: bookings, escape rates and times by room and game master, demographics, guest ratings

**Marketing**
- Audiences from filters (last visit, rooms played, birthday month, age...), only people who opted in
- A block email builder with live preview, scheduling, birthday and win-back automations
- Unsubscribe links, paced sending within your email provider's daily limit, open and click tracking

**Your brand**
- Logo, colours, browser-tab and home-screen icon, and one email design for every email guests get
- Page colours (background included) carried through the waiver, rating, tip, game and leaderboard pages
- Your own wording for every line guests read, with the defaults one click away
- A printable QR flyer with your own headline, steps, colours, font and paper size, previewed as you edit

**Import**
- Import customers from a CSV, including the "Export Users" file from Escape Games Global with past game history

## Try it on your computer

You need [Node.js 22](https://nodejs.org) or newer.

```bash
git clone https://github.com/quandaryescape/escape-room-waivers.git
cd escape-room-waivers
npm install
cp .env.example .env        # on Windows: copy .env.example .env
npm run dev
```

Open <http://localhost:3000/admin>. Set `ADMIN_PASSWORD` in `.env` before the first start, or
leave it empty and the first admin password is printed in the terminal. The guest waiver is at
<http://localhost:3000/>.

Keep `DATA_DIR` on a local disk: SQLite doesn't work reliably on network drives.

## Put it on your own server

About 30 minutes. You need:

- **A small Linux server** with Ubuntu 24.04 and a public IP address. 1 GB of memory is enough; a
  DigitalOcean, Hetzner, Linode or Vultr server at about $6 a month works well.
- **An SSH key** added to the server when you create it.
- **A domain or subdomain** for it, such as `waivers.yourescaperoom.com` (optional to start: an
  `sslip.io` address based on the server's IP works until your domain is ready).

### 1. Point your domain at the server

At your DNS provider, add an **A record**: name `waivers` (or whatever you like), value = your
server's IP address. HTTPS certificates are issued automatically once it points at the server.

### 2. Deploy

From the folder you cloned, run the setup once.

**Mac or Linux:**

```bash
./deploy/deploy.sh root@YOUR-SERVER-IP --setup waivers.yourescaperoom.com America/Denver "Your Escape Room"
```

**Windows:** install [PuTTY](https://www.putty.org), load your key into Pageant, then in PowerShell:

```powershell
.\deploy\deploy.ps1 -Server YOUR-SERVER-IP -Setup -Domain waivers.yourescaperoom.com -TimeZone America/Denver -BusinessName "Your Escape Room"
```

Use your own [time zone](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones): it decides what "today" is.

The setup does the following on the server:
- installs Docker, a firewall (SSH, HTTP and HTTPS only), swap space and nightly backups
- creates `/opt/waiver/.env` with a random admin password and secret
- starts the app behind [Caddy](https://caddyserver.com), which handles HTTPS

A copy of that `.env` is saved to `deploy/server.env` on your computer. It holds the first admin password, so keep it private (it's never committed).

### 3. Log in and set it up

Open `https://waivers.yourescaperoom.com/admin` and log in as `admin` with the password from
`deploy/server.env`. Change it under your name (top right) → Your account. Then work through **Setup**:

1. **Personalization:** business name, logo, colours, tab icon and email look
   (and **Wording**, if you'd like guests to read your own words)
2. **Rooms & times:** your rooms and their time slots (four sample rooms are created to start)
3. **Waiver text:** replace the sample waiver with yours (lawyer-reviewed)
4. **Questions** and **Waiver form:** what guests are asked
5. **Email:** an SMTP sending service (Brevo, Amazon SES, Postmark, Google Workspace...). The page walks you through it.
6. **Logins:** a login for each staff member
7. **Bookings**, **Photos & results**, **Social media**, **Discord bot**, **Marketing**: as you need them; each page explains its setup

Point a tablet at `https://waivers.yourescaperoom.com/` for the kiosk (or `/live` to open on the
games starting around now), and design and print a QR flyer from Setup → QR flyer.

### Updating

Pull the latest code and run the same deploy command without the setup part:

```bash
git pull
./deploy/deploy.sh root@YOUR-SERVER-IP          # Windows: .\deploy\deploy.ps1 -Server YOUR-SERVER-IP
```

On Windows you can save the server's details in `deploy\deploy.config.ps1` (copy
`deploy.config.example.ps1`) so `.\deploy\deploy.ps1` alone works. Day-to-day server commands
(logs, backups, restoring, settings) are in [deploy/README.md](deploy/README.md).

## Settings (.env)

Most things are set in the admin. The `.env` file holds what the server needs to start:

| Setting | What it's for |
|---|---|
| `BASE_URL` | The public address guests use; links and QR codes are built from it |
| `SITE_ADDRESSES` | Addresses Caddy serves and gets HTTPS certificates for (production) |
| `TZ` | Your time zone, e.g. `America/Denver` |
| `BUSINESS_NAME` | Shown until you set it in Setup → Personalization |
| `DATA_DIR` | Where the database, signed PDFs and photos live |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | The first login, created when there are no logins yet |
| `APP_SECRET` | Signs links and encrypts stored passwords (generated if empty) |
| `SMTP_*`, `MAIL_FROM` | Email fallback; usually set in Setup → Email instead |
| `TEST_MODE` | `1` for a practice copy: emails logged not sent, no social posts, no booking sync |

## Connecting other services

Each of these has step-by-step instructions on its page in **Setup**:

- **Email:** any SMTP service. Free plans often limit emails per day; marketing is paced to stay under it.
- **Resova:** paste its calendar feed address, and add the webhook for instant updates and booker emails.
  Other booking systems can send bookings to the generic webhook shown on the Bookings page.
- **Google Photos:** a Google Cloud project with the Photos Picker API, so staff can add photos from the phones' backups.
- **Instagram and Facebook:** a Meta app connected to your Facebook Page and its Instagram professional account.
- **Discord:** a Discord application whose Interactions Endpoint points at your server.

## Data and backups

Everything lives in `/opt/waiver/data` on the server: the SQLite database, signed PDFs and photos.
A copy is made every night to `/opt/waiver/backups` and kept for 14 days. Also keep a copy off the
server (your host's backup option, or download one now and then). Restoring is described in
[deploy/README.md](deploy/README.md).

## Switching from another waiver system

See [docs/switching-guide.md](docs/switching-guide.md): running both side by side, importing your
customers, getting staff ready, and a switch-day checklist.

## Stress testing

`loadtest/` simulates a rush (guests signing, staff completing games with photos, lobby TVs, Stats)
against a test copy, and reports response times and whether anything failed. See
[docs/switching-guide.md](docs/switching-guide.md#load-testing).

## Development

```bash
npm run dev     # restarts on changes
npm test        # the test suite
```

- **Stack:** Node.js 22 with Express 5 and the built-in SQLite; plain JavaScript pages, no build step.
- **Libraries:** `pdf-lib` (waiver PDFs), `sharp` (photos), `nodemailer`, `qrcode` and `signature_pad`.

| Folder | Contents |
|---|---|
| `src/routes` | API routes |
| `src/services` | The features |
| `src/lib` | Shared helpers |
| `public` | The waiver, admin and public pages |
| `test` | Tests |
| `deploy` | Server scripts |

## License

[MIT](LICENSE)
