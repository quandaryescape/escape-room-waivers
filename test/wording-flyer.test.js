// Setup → Wording (every guest-facing line) and Setup → QR flyer (its words, colours and code).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'waiver-word-'));
process.env.ADMIN_USERNAME = 'owner';
process.env.ADMIN_PASSWORD = 'test-password-123';
process.env.BASE_URL = 'https://waiver.example.com';
process.env.TEST_MODE = '1'; // emails are logged, not sent

const express = (await import('express')).default;
const { seed } = await import('../src/seed.js');
const { get, run } = await import('../src/db.js');
const { getSettings, saveSettings, DEFAULTS } = await import('../src/settings.js');
const { publicApi } = await import('../src/routes/public.js');
const { adminApi } = await import('../src/routes/admin.js');
const W = await import('../src/wording.js');
const { waiverCopyEmail } = await import('../src/lib/mail.js');
const R = await import('../src/services/reviews.js');
const { ensureGameToken } = await import('../src/services/leaderboard.js');
const { todayYmd } = await import('../src/lib/time.js');

let server, base, cookie = '', room;
before(async () => {
  seed();
  saveSettings({ business: { name: 'Puzzle Palace' } });
  room = get('SELECT * FROM rooms ORDER BY sort LIMIT 1');
  const app = express();
  app.use(express.json({ limit: '7mb' }));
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

const call = (method, url, body) => fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body ? JSON.stringify(body) : undefined })
  .then(async (r) => ({ status: r.status, data: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() }));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('every line has a default, and placeholders are filled', () => {
  const w = W.wordingFor('waiver');
  assert.equal(w.roomHeading, 'Which room are you playing?');
  assert.equal(W.wordingFor('rate').star5, 'Amazing!');
  assert.ok(Object.keys(W.DEFAULT_WORDING).length > 100);
  assert.ok(Object.values(W.DEFAULT_WORDING).every((v) => typeof v === 'string' && v.trim()));
  assert.equal(W.fill('Hi {name}, see you at {room}', { name: 'Pat' }), 'Hi Pat, see you at {room}');
});

test('Setup saves wording: unchanged lines stay default, unknown lines are dropped, guests see it', async () => {
  const r = await call('PUT', '/api/admin/settings', { text: { 'waiver.roomHeading': '  Pick your adventure  ', 'waiver.dateHeading': 'What day are you playing?', 'bogus.key': 'x' } });
  assert.equal(r.status, 200);
  const saved = getSettings().text;
  assert.equal(saved['waiver.roomHeading'], 'Pick your adventure');
  assert.equal(saved['waiver.dateHeading'], ''); // same as the default: keeps following it
  assert.equal('bogus.key' in saved, false);

  const cfg = (await call('GET', '/api/public/config')).data;
  assert.equal(cfg.text.roomHeading, 'Pick your adventure');
  assert.equal(cfg.text.dateHeading, 'What day are you playing?');
  assert.equal(cfg.waiver.doneMessage, undefined); // now part of the wording

  const page = (await call('GET', '/api/admin/wording')).data;
  const waiver = page.groups.find((g) => g.id === 'waiver');
  assert.ok(waiver.items.some((it) => it.key === 'waiver.roomHeading' && it.default === 'Which room are you playing?'));
  assert.equal(page.values['waiver.roomHeading'], 'Pick your adventure');
  assert.equal((await call('PUT', '/api/admin/settings', { text: ['nope'] })).status, 400);
});

test('lines from the old settings still count until they are edited on the Wording page', async () => {
  saveSettings({ waiver: { doneMessage: 'Grab a locker!' }, email: { copySubject: 'Your waiver, {business}' } });
  assert.equal(W.wordingFor('waiver').doneMessage, 'Grab a locker!');
  assert.equal(waiverCopyEmail('Pat').subject, 'Your waiver, Puzzle Palace');

  await call('PUT', '/api/admin/settings', { text: { 'waiver.doneMessage': 'Grab a locker and say hi!', 'emails.copySubject': 'Signed! {business}' } });
  assert.equal(getSettings().waiver.doneMessage, DEFAULTS.waiver.doneMessage); // the old setting is retired
  assert.equal(getSettings().email.copySubject, DEFAULTS.email.copySubject);
  assert.equal(W.wordingFor('waiver').doneMessage, 'Grab a locker and say hi!');
  assert.equal(waiverCopyEmail('Pat').subject, 'Signed! Puzzle Palace');

  // Resetting a line goes back to the real default, not the old setting.
  await call('PUT', '/api/admin/settings', { text: { 'waiver.doneMessage': '' } });
  assert.equal(W.wordingFor('waiver').doneMessage, DEFAULTS.waiver.doneMessage);
});

test('the waiver copy and review-only emails use the wording', async () => {
  await call('PUT', '/api/admin/settings', { text: { 'emails.copyGreeting': 'Hey {name}!', 'emails.copyMessage': 'Here it is.', 'emails.reviewSubject': 'Rate {room}, {name}?', 'emails.ratingHint': 'One tap is all it takes' } });
  const copy = waiverCopyEmail('Pat');
  assert.match(copy.html, /Hey Pat!/);
  assert.match(copy.html, /Here it is\./);
  assert.match(copy.text, /^Hey Pat!\n\nHere it is\./);

  const game = Number(run(`INSERT INTO games (room_id, date, time, team_name) VALUES (?, ?, '18:00', 'The Owls')`, room.id, todayYmd()).lastInsertRowid);
  const c = Number(run(`INSERT INTO customers (first_name, last_name, email, photo_opt_in) VALUES ('Pat', 'Owl', 'pat.owl@example.com', 1)`).lastInsertRowid);
  run('INSERT INTO game_players (game_id, customer_id) VALUES (?, ?)', game, c);
  const r = await call('PUT', `/api/admin/games/${game}`, { status: 'completed', escaped: true, send: { email: false, review: true, social: false } });
  assert.equal(r.data.reviewRequested, true);
  await wait(600);
  const sent = get(`SELECT subject FROM email_log WHERE kind = 'review_request' ORDER BY id DESC LIMIT 1`);
  assert.equal(sent.subject, `Rate ${room.name}, Pat?`);
  assert.match(R.ratingBlockHtml(['a', 'b', 'c', 'd', 'e']), /One tap is all it takes/);
});

test('the rating, game, tip and leaderboard pages get their wording', async () => {
  await call('PUT', '/api/admin/settings', { text: { 'rate.star5': 'Best night ever!', 'game.escaped': 'Free in {time}', 'tip.intro': 'Tip {gm}!', 'board.empty': 'Be the first!' } });
  const game = Number(run(`INSERT INTO games (room_id, date, time, team_name, status, escaped, escape_seconds) VALUES (?, ?, '20:00', 'The Larks', 'completed', 1, 2900)`, room.id, todayYmd()).lastInsertRowid);
  const c = Number(run(`INSERT INTO customers (first_name, last_name, email) VALUES ('Lee', 'Lark', 'lee.lark@example.com')`).lastInsertRowid);
  run('INSERT INTO game_players (game_id, customer_id) VALUES (?, ?)', game, c);

  const { token } = R.ratingRequest(game, { customerId: c, email: 'lee.lark@example.com' });
  assert.equal((await call('GET', `/api/public/rate/${token}`)).data.text.star5, 'Best night ever!');
  const g = (await call('GET', `/api/public/games/${ensureGameToken(game)}`)).data;
  assert.equal(g.text.escaped, 'Free in {time}');
  assert.equal(g.text.failed, 'So close!');
  assert.equal((await call('GET', '/api/public/leaderboard')).data.text.empty, 'Be the first!');

  run(`INSERT INTO gamemasters (name, venmo, tip_token) VALUES ('Sam', 'Sam-Smith', 'tiptoken123')`);
  const tip = (await call('GET', '/api/public/tip/tiptoken123')).data;
  assert.equal(tip.text.intro, 'Tip {gm}!');
  assert.equal(tip.heading, 'Your game master');
});

test('the flyer: words, colours, paper and where the code goes are checked when saved', async () => {
  const r = await call('PUT', '/api/admin/settings', { flyer: { headline: 'Sign here first', accent: '', headerBg: '#123456', qrDark: '#000000', link: 'nope', paper: 'a4', font: 'weird', showSteps: 0 } });
  assert.equal(r.status, 200);
  const f = getSettings().flyer;
  assert.equal(f.headline, 'Sign here first');
  assert.equal(f.accent, null);          // blank: follows the button colour
  assert.equal(f.headerBg, '#123456');
  assert.equal(f.link, 'kiosk');
  assert.equal(f.paper, 'a4');
  assert.equal(f.font, 'modern');
  assert.equal(f.showSteps, false);
  assert.equal(f.lead, DEFAULTS.flyer.lead); // untouched lines keep their default
  assert.equal((await call('PUT', '/api/admin/settings', { flyer: { background: 'red' } })).status, 400);
  assert.equal((await call('PUT', '/api/admin/settings', { flyer: { headerText: 'blue' } })).status, 400);
  assert.equal(getSettings().flyer.background, '#ffffff');
});

test('QR codes can be drawn in any colours', async () => {
  const svg = (await call('GET', '/api/admin/qr.svg?text=https://waiver.example.com/&dark=7a1f5c&light=fff4e0&margin=0')).data;
  assert.match(svg, /^<svg/);
  assert.match(svg, /#7a1f5c/i);
  assert.match(svg, /#fff4e0/i);
  const plain = (await call('GET', '/api/admin/qr.svg?text=x&dark=not-a-colour')).data;
  assert.match(plain, /#000000/);
});
