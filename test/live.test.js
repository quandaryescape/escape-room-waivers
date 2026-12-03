// The live waiver page (/live): today's games around the current time, so guests tap theirs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'waiver-live-'));
process.env.ADMIN_USERNAME = 'owner';
process.env.ADMIN_PASSWORD = 'test-password-123';
process.env.BASE_URL = 'https://waiver.example.com';
process.env.TEST_MODE = '1';

const express = (await import('express')).default;
const { seed } = await import('../src/seed.js');
const { all, run } = await import('../src/db.js');
const { getSettings, saveSettings } = await import('../src/settings.js');
const { publicApi } = await import('../src/routes/public.js');
const { adminApi } = await import('../src/routes/admin.js');
const { liveGames } = await import('../src/services/live.js');
const { todayYmd, weekdayOf } = await import('../src/lib/time.js');

const DATE = '2026-06-10';
let server, base, cookie = '', A, B;

before(async () => {
  seed();
  [A, B] = all('SELECT * FROM rooms WHERE active = 1 ORDER BY sort, name');
  run('DELETE FROM time_slots');
  run(`UPDATE rooms SET image = 'uploads/rooms/a.jpg' WHERE id = ?`, A.id);
  const slots = { [A.id]: ['13:20', '13:45', '15:30', '16:30'], [B.id]: ['13:45', '18:00'] };
  for (const [room, times] of Object.entries(slots)) {
    for (const t of times) run('INSERT INTO time_slots (room_id, weekday, time) VALUES (?, ?, ?)', Number(room), weekdayOf(DATE), t);
  }
  const app = express();
  app.use(express.json());
  app.use('/api/public', publicApi);
  app.use('/api/admin', adminApi);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'owner', password: 'test-password-123' }) });
  cookie = r.headers.get('set-cookie').split(';')[0];
});
after(() => server.close());

const pick = (g) => `${g.room === A.name ? 'A' : 'B'} ${g.time}`;

test('shows games from 30 minutes ago to 2 hours ahead, soonest first', () => {
  const L = liveGames({ date: DATE, now: '14:00' });
  assert.equal(L.later, false);
  assert.deepEqual(L.games.map(pick), ['A 13:45', 'B 13:45', 'A 15:30']); // 13:20 is too long ago, 16:30 too far ahead
  assert.deepEqual(L.games.map((g) => g.minutes), [-15, -15, 90]);
  assert.equal(L.games[0].image, 'uploads/rooms/a.jpg');
});

test('bookings and team names show on each game', () => {
  const g = Number(run(`INSERT INTO games (room_id, date, time, team_name) VALUES (?, ?, '15:30', 'The Owls')`, A.id, DATE).lastInsertRowid);
  run(`INSERT INTO bookings (ext_key, source, room_id, date, time, players, token, game_id) VALUES ('live-1', 'test', ?, ?, '15:30', 6, 'livetok1', ?)`, A.id, DATE, g);
  const c = Number(run(`INSERT INTO customers (first_name, last_name, email) VALUES ('Pat', 'Owl', 'pat@example.com')`).lastInsertRowid);
  run('INSERT INTO game_players (game_id, customer_id) VALUES (?, ?)', g, c);
  const owls = liveGames({ date: DATE, now: '14:00' }).games.find((x) => x.time === '15:30');
  assert.deepEqual({ team: owls.team, booked: owls.booked, players: owls.players, signed: owls.signed }, { team: 'The Owls', booked: true, players: 6, signed: 1 });
  // A booking at an unusual time still shows up.
  run(`INSERT INTO bookings (ext_key, source, room_id, date, time, players, token) VALUES ('live-2', 'test', ?, ?, '14:10', 4, 'livetok2')`, B.id, DATE);
  assert.ok(liveGames({ date: DATE, now: '14:00' }).games.some((x) => pick(x) === 'B 14:10' && x.booked));
});

test('with "only booked times" on, booked games around now hide the open ones', () => {
  saveSettings({ bookings: { onlyBookedTimes: true } });
  const games = liveGames({ date: DATE, now: '14:00' }).games.map(pick);
  assert.deepEqual(games, ['B 14:10', 'A 15:30']); // the open 13:45 games are hidden
  // Later on, nothing around now is booked: every game shows, even in rooms booked earlier today.
  assert.deepEqual(liveGames({ date: DATE, now: '17:00' }).games.map(pick), ['A 16:30', 'B 18:00']);
  saveSettings({ bookings: { onlyBookedTimes: false } });
});

test('when nothing is close, the next two start times are offered', () => {
  const L = liveGames({ date: DATE, now: '10:00' });
  assert.equal(L.later, true);
  assert.deepEqual(L.games.map(pick), ['A 13:20', 'A 13:45', 'B 13:45']);
  const late = liveGames({ date: DATE, now: '23:00' });
  assert.deepEqual([late.later, late.games.length], [false, 0]);
});

test('the live page and its API', async () => {
  const r = await fetch(`${base}/api/public/live`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const L = await r.json();
  assert.equal(L.date, todayYmd());
  assert.ok(Array.isArray(L.games));
  for (const g of L.games) assert.ok(g.image === null || g.image.startsWith('/'));
});

test('the flyer can point at the live page', async () => {
  const put = (link) => fetch(`${base}/api/admin/settings`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ flyer: { link } }) });
  assert.equal((await put('live')).status, 200);
  assert.equal(getSettings().flyer.link, 'live');
  await put('somewhere');
  assert.equal(getSettings().flyer.link, 'kiosk');
});
