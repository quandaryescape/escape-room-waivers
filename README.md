# Escape Room Waivers

A self-hosted waiver, check-in and game-management system built for escape rooms. Guests sign
on a kiosk tablet or their own phone; staff run the day from a queue; teams get their photos,
results and a review request when the game is done. It runs on one small server that you own.

> **Legal note:** the sample waiver, privacy policy and terms are templates. Have a lawyer in your
> state review your waiver text and e-signature wording before you use it with real guests.

## Features

**Signing a waiver**
- **Kiosk mode** for a front-desk tablet: guests pick their room and time, and the screen resets itself after each guest
- **Live page** (`/live`) that opens on the games starting around now, so guests just tap theirs
- **Sign ahead** on their own phone: from a QR code, a link for any date up to 90 days out (`/date`), or a link for their booking
- **Returning guests** check in with email + last name and don't retype anything; their saved details are kept, but never shown back (only "phone ending in 0100"), so knowing someone's email can't reveal them
- **Minors:** a parent or guardian signs for several kids at once, whether or not the parent is playing; adults can't be signed as minors
- **Team name** for the group, with a fun suggestion if they can't think of one
- **Guest notes** for the game master ("anything you'd like us to know?")
- **Social media opt-out:** if anyone in the group (or a minor's parent) says no, the group's photos are never posted or shown publicly
- Going back a step never loses what they've typed

**Waiver text and questions**
- Your own waiver text, with a different waiver per room if you need it
- Every edit is saved as a new version, and each signature keeps the exact text it was signed under
- **Question builder:** turn built-in questions on or off, make them required, or add your own (text, yes/no, dropdown, checkbox, "I agree" statements)
- Built-in questions include phone, emergency contact, birthday, gender, postal code, how they heard about you, reason for visit, escape room experience, Instagram handle, email opt-in, and "email me our team photo"
- **Signed PDF** for every signature: every answer, the waiver text, the signature, and an audit block (time, IP address, device, waiver version and fingerprint)
- An optional emailed copy for the guest

**Bookings**
- **Resova sync** from its calendar feed (every few minutes) and its webhook (instant, and includes the booker's email)
- **Any other booking system** through a simple generic webhook
- Each booking becomes a game automatically, with "5 of 6 signed" progress
- Reschedules move the game; cancellations are marked
- **Booking invites:** email the booker a link to forward to their group, automatically or one at a time
- Room names in the booking system can be matched to your rooms

**Running the day**
- **Today** page and a **Queue** grouped by start time, with colour-coded waiver status
- **Overdue warnings:** a count on the Queue menu, and an optional end-of-day email listing games nobody completed
- **Complete a game in one row:** escaped or not, time, clues, game master, photos, and whether to email results, post to social media and ask for a review
- **Heads-up for the game master** about each group: returning players and how they did, anyone who has played this room before, birthdays, first-timers and enthusiasts, leaderboard holders, guest and staff notes
- **Games:** add a game by hand, move players between games, remove a player, hide staff test runs from the leaderboard, clear out empty games
- **Signed waivers:** search them, download the PDF, email a copy, or move a waiver into the right game
- **Discord bot** for staff on the floor: `/photo` to add photos, `/complete` to record a result, `/queue` for games still to finish

**Team photos**
- Upload photos from the computer, or pick them from **Google Photos** (handy if your game room phones back up there)
- **Banner** (a border with team, room, date and result), a **custom frame image**, or plain photos, set once or per room
- **Photo editor:** move, zoom, crop, or add space (e.g. more room above heads for a frame), with a blurred, white or black fill
- Photos that aren't the frame's shape are cropped to their best part, or shown whole with space around them, automatically
- The original photo is never changed, so any edit can be undone

**After the game**
- **Results email** with the team's photos, escape time, leaderboard rank, new achievements, a note from their game master and a "book again" link
- Goes to every adult who ticked "email me our team photo", plus the parents of any kids who played
- **Instagram and Facebook Page posting** with your own captions, tagging players who gave their Instagram handle; manual or automatic
- **Game master cards:** photo, bio, tagline, favourite room and fun fact, edited by each game master from a private link (no login needed)
- **Tip buttons** for Venmo, Cash App and PayPal, a tip page and printable QR codes

**Reviews**
- **5-star rating** in the results email, or a short review-only email
- High ratings get one-tap buttons for Google, Yelp, Tripadvisor and Facebook; lower ratings can send you private feedback instead
- Low-rating feedback can be emailed to you straight away

**Leaderboard**
- **Public leaderboard** (`/leaderboard`) by room, for the week, month, year or all time, with an optional time penalty per clue
- **Lobby TV mode** that cycles through the rooms
- **Shareable game pages** for each team: photo, result and their game master
- **Achievements:** First Escape, Master Escapist, No Hints Needed, Speed Demon, Top 10, Regular and Super Fan

**Customers**
- Every guest in one place: details, signed waivers, games played, minors on file, achievements, emails sent, and history from your old system
- Search and filter, staff notes, edit details, and export to CSV
- **Import** from a CSV, including the "Export Users" file from Escape Games Global with past game history; importing twice is safe

**Stats**
- Games, players and waivers over time; busiest days and start times; team sizes
- Escape rates and times by room and by game master
- **Who gets out:** by age group, gender, team size, kids in the group and escape room experience, compared with how hard each room is
- How guests heard about you, guest ratings, and the private feedback they sent

**Email marketing**
- **Audiences** built from filters (last visit, rooms played, birthday month, age and more); only adults who said yes to emails are ever included
- **Block email builder** with a live preview, test sends, scheduling, pausing and duplicating
- **Automations:** birthday emails and "we miss you" emails to guests who haven't been back
- **Paced sending** that stays under your email service's daily limit and keeps room for waiver and results emails
- Open and click tracking, one-click unsubscribe (including from the mail app's own button), and bounced addresses skipped

**Your brand**
- Logo, colours, browser-tab and home-screen icon, and one email design for every email guests get
- Page colours carried through the waiver, rating, tip, game and leaderboard pages
- **Wording:** change any line guests read, with the default one click away
- **QR flyer** with your own headline, steps, colours, font and paper size, previewed as you edit
- Privacy policy and terms pages filled in with your business details

**Logins and security**
- **Admin** logins see everything; **staff** logins run games (Today, Queue, games, photos, customers, signed waivers)
- Changing a password signs that login out on every other device
- Wrong passwords are limited per computer, per username and across many computers; correct logins never count
- Passwords hashed with scrypt; connected-service passwords and tokens stored encrypted
- Rate limits on public pages, HTTPS by default, and strict browser security headers
- **Test mode** for a practice copy: emails are logged, not sent; nothing is posted; bookings aren't synced
- Nightly backups on the server, kept for 14 days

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
