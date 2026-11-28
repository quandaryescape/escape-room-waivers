// Demo bookings for trying the Queue's game-master heads-up, using the real booking + waiver code.
// Everything it makes is marked: people have @demo.example emails, games are hidden from the
// leaderboard and stats and say "DEMO DATA" in their notes, and nobody is emailed
// (no team-photo or marketing opt-in, and demo bookings never send invites).
//
// On the server (from this folder, in PowerShell):
//   ssh root@YOUR-SERVER "cd /opt/waiver && docker compose exec -T -e DEMO=add app node --input-type=module -" < scripts/demo-data.mjs
//   ...same with DEMO=remove to delete it all again.
// Locally: DEMO=add APP_DIR=. node --env-file=.env --input-type=module - < scripts/demo-data.mjs

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';

const APP = path.resolve(process.env.APP_DIR || '/app');
const load = (rel) => import(pathToFileURL(path.join(APP, rel)).href);
const { config } = await load('src/config.js');
const { get, run, all, tx } = await load('src/db.js');
const { todayYmd, addDays } = await load('src/lib/time.js');
const { upsertBooking } = await load('src/services/bookings.js');
const { signWaiver } = await load('src/services/signing.js');
const { deletePhotoFiles } = await load('src/lib/photos.js');

const DOMAIN = '@demo.example';
const NOTE = 'DEMO DATA: remove with scripts/demo-data.mjs (DEMO=remove)';
const today = todayYmd();

function signature() {
  const w = 300, h = 90;
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0;
  const raw = Buffer.alloc((w + 1) * h, 255);
  for (let y = 0; y < h; y++) { raw[y * (w + 1)] = 0; for (let x = 0; x < w; x++) if (Math.abs(Math.sin(x / 17) * 25 + 45 - y) < 2.5) raw[y * (w + 1) + 1 + x] = 0; }
  return `data:image/png;base64,${Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]).toString('base64')}`;
}

function remove() {
  const people = all(`SELECT id FROM customers WHERE email LIKE ? OR guardian_id IN (SELECT id FROM customers WHERE email LIKE ?)`, `%${DOMAIN}`, `%${DOMAIN}`).map((r) => r.id);
  const games = all(`SELECT id FROM games WHERE notes LIKE 'DEMO DATA%' OR id IN (SELECT game_id FROM bookings WHERE source = 'demo' AND game_id IS NOT NULL)`).map((r) => r.id);
  let files = 0;
  tx(() => {
    for (const s of all(`SELECT id, pdf_path FROM signatures WHERE customer_id IN (${people.map(() => '?').join(',') || 'NULL'})`, ...people)) {
      if (s.pdf_path) { fs.rmSync(path.join(config.dataDir, s.pdf_path), { force: true }); files++; }
      run('DELETE FROM signatures WHERE id = ?', s.id);
    }
    for (const id of games) {
      for (const p of all('SELECT * FROM photos WHERE game_id = ?', id)) { deletePhotoFiles(p); files++; }
      run('DELETE FROM photos WHERE game_id = ?', id);
      run('DELETE FROM game_players WHERE game_id = ?', id);
      run('UPDATE bookings SET game_id = NULL WHERE game_id = ?', id);
      run('DELETE FROM games WHERE id = ?', id);
    }
    run(`DELETE FROM bookings WHERE source = 'demo'`);
    for (const id of people) {
      run('DELETE FROM game_players WHERE customer_id = ?', id);
      run('DELETE FROM past_rooms WHERE customer_id = ?', id);
      run('DELETE FROM email_log WHERE customer_id = ?', id);
      run('DELETE FROM campaign_sends WHERE customer_id = ?', id);
    }
    for (const id of people) run('UPDATE customers SET guardian_id = NULL WHERE id = ?', id);
    for (const id of people) run('DELETE FROM customers WHERE id = ?', id);
  });
  console.log(`Removed demo data: ${games.length} games, ${people.length} people, ${files} files.`);
}

async function add() {
  if (get(`SELECT 1 FROM customers WHERE email LIKE ? LIMIT 1`, `%${DOMAIN}`)) { console.log('Demo data is already there. Remove it first (DEMO=remove).'); return; }
  // The first three rooms, whatever they're called.
  const [lah, lab, btd] = all('SELECT id, name FROM rooms WHERE active = 1 ORDER BY sort, id LIMIT 3');
  if (!btd) { console.log('Needs at least 3 active rooms.'); return; }
  const sig = signature();

  // Booking 1: the first room tonight, 6 players, booked by Pat (who signs, with their daughter).
  upsertBooking({ item_name: lah.name, date: today, time: '21:30', customer_name: 'Pat Rivera', customer_email: `pat.rivera${DOMAIN}`, players: 6, ref: 'DEMO-1' }, { source: 'demo' });
  // Booking 2: the second room tonight, 4 players, booked by Taylor, a regular who hasn't signed yet.
  upsertBooking({ item_name: lab.name, date: today, time: '22:15', customer_name: 'Taylor Brooks', customer_email: `taylor.brooks${DOMAIN}`, players: 4, ref: 'DEMO-2' }, { source: 'demo' });
  const g1 = get(`SELECT g.id FROM games g WHERE g.room_id = ? AND g.date = ? AND g.time = '21:30'`, lah.id, today).id;
  const g2 = get(`SELECT g.id FROM games g WHERE g.room_id = ? AND g.date = ? AND g.time = '22:15'`, lab.id, today).id;
  run('UPDATE games SET notes = ?, leaderboard_hidden = 1 WHERE id IN (?, ?)', NOTE, g1, g2);

  const sign = (first, last, answers, extra = {}) => signWaiver({
    roomId: lah.id, date: today, time: '21:30', consent: true, signature: sig,
    signer: { first_name: first, last_name: last, email: `${first.toLowerCase()}.${last.toLowerCase()}${DOMAIN}` },
    answers: { birthday: true, gender: 'Female', team_photo: false, marketing: false, social_opt_out: false, ...answers },
    ...extra,
  }, { ip: '127.0.0.1', userAgent: 'demo data' });

  await sign('Pat', 'Rivera', { gender: 'Female', rooms_played: '2 - 5 rooms', instagram: '@pat.rivera.demo' },
    { withMinors: true, guardianPresent: true, minors: [{ first_name: 'Mia', last_name: 'Rivera', birthdate: addDays(today, -365 * 10 - 40) }] });
  await sign('Alex', 'Kim', { gender: 'Male', rooms_played: '6 - 10 rooms' });
  await sign('Sam', 'Lee', { gender: 'Female', rooms_played: 'This is my first time' });
  await sign('Jordan', 'Cruz', { gender: 'Male', rooms_played: '26+ rooms' });

  const id = (first, last) => get('SELECT id FROM customers WHERE email = ?', `${first.toLowerCase()}.${last.toLowerCase()}${DOMAIN}`).id;
  const pat = id('Pat', 'Rivera'), alex = id('Alex', 'Kim');
  tx(() => {
    // Pat: birthday in two days, a staff note, and an earlier game here (escaped the third room ~2 months ago).
    run('UPDATE customers SET birthdate = ?, notes = ? WHERE id = ?', `1990${addDays(today, 2).slice(4)}`, 'Celebrating with family. Loves a hard puzzle and prefers few hints.', pat);
    const past = Number(run(`INSERT INTO games (room_id, date, time, team_name, status, escaped, escape_seconds, clues, leaderboard_hidden, notes, completed_at)
      VALUES (?, ?, '23:07', 'Demo Rivera Squad', 'completed', 1, 2892, 1, 1, ?, ?)`, btd.id, addDays(today, -61), NOTE, `${addDays(today, -61)}T02:00:00.000Z`).lastInsertRowid);
    run('INSERT INTO game_players (game_id, customer_id) VALUES (?, ?)', past, pat);
    // Alex: history from the old system, including escaping tonight's room.
    run('UPDATE customers SET prior_games = 3, prior_escapes = 2, prior_last_game = ? WHERE id = ?', addDays(today, -420), alex);
    run(`INSERT OR IGNORE INTO past_rooms (customer_id, room_id, result) VALUES (?, ?, 'escaped')`, alex, lah.id);
    // Taylor (booking 2): a regular who hasn't signed yet.
    run(`INSERT INTO customers (first_name, last_name, email, prior_games, prior_escapes, prior_last_game, rooms_played, source, birthdate)
      VALUES ('Taylor', 'Brooks', ?, 2, 2, ?, '6 - 10 rooms', 'demo', ?)`, `taylor.brooks${DOMAIN}`, addDays(today, -43), `1988${addDays(today, -1).slice(4)}`);
    run(`UPDATE customers SET marketing_opt_in = 0, photo_opt_in = 0 WHERE email LIKE ?`, `%${DOMAIN}`);
  });
  console.log(`Added demo bookings for ${today}: ${lah.name} 9:30 pm (5 of 6 signed) and ${lab.name} 10:15 pm (booker hasn't signed).`);
  console.log(`Game ids: ${g1}, ${g2}`);
}

const mode = process.env.DEMO;
if (mode === 'add') await add();
else if (mode === 'remove') remove();
else console.log('Set DEMO=add or DEMO=remove.');
