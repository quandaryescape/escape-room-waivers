// Star ratings, the review threshold, private feedback, and the Queue's email / social / review boxes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'waiver-rev-'));
process.env.ADMIN_USERNAME = 'owner';
process.env.ADMIN_PASSWORD = 'test-password-123';
process.env.BASE_URL = 'https://waiver.example.com';
process.env.TEST_MODE = '1'; // emails are logged, not sent

const express = (await import('express')).default;
const sharp = (await import('sharp')).default;
const { seed } = await import('../src/seed.js');
const { get, run, all } = await import('../src/db.js');
const { saveSettings } = await import('../src/settings.js');
const { publicApi } = await import('../src/routes/public.js');
const { adminApi } = await import('../src/routes/admin.js');
const R = await import('../src/services/reviews.js');
const { addGamePhoto } = await import('../src/services/games.js');
const { todayYmd } = await import('../src/lib/time.js');

let server, base, cookie = '', room, gm;
before(async () => {
  seed();
  saveSettings({ results: { reviewLinks: { google: 'https://g.page/r/example/review', yelp: 'https://yelp.com/biz/example', tripadvisor: '', facebook: '' }, feedbackNotifyTo: 'owner@example.com' } });
  room = get('SELECT * FROM rooms ORDER BY sort LIMIT 1');
  gm = Number(run(`INSERT INTO gamemasters (name) VALUES ('Sam')`).lastInsertRowid);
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
  .then(async (r) => ({ status: r.status, data: await r.json() }));
let n = 0;
function teamGame(time) {
  const id = Number(run(`INSERT INTO games (room_id, date, time, team_name, gamemaster_id) VALUES (?, ?, ?, 'The Owls', ?)`, room.id, todayYmd(), time, gm).lastInsertRowid);
  for (const first of ['Pat', 'Lee']) {
    const c = Number(run(`INSERT INTO customers (first_name, last_name, email, photo_opt_in) VALUES (?, 'Owl', ?, 1)`, first, `${first.toLowerCase()}${++n}@example.com`).lastInsertRowid);
    run('INSERT INTO game_players (game_id, customer_id) VALUES (?, ?)', id, c);
  }
  return id;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('the threshold decides what comes after the stars', () => {
  saveSettings({ results: { reviewThreshold: 5, belowThreshold: 'feedback_link' } });
  const five = R.afterRating(5);
  assert.equal(five.next, 'review');
  assert.deepEqual(five.sites.map((x) => x.label), ['Google', 'Yelp']);
  const four = R.afterRating(4);
  assert.equal(four.next, 'feedback');
  assert.equal(four.sites.length, 2); // the small public link (keeps within Google's rules)
  saveSettings({ results: { belowThreshold: 'feedback' } });
  assert.equal(R.afterRating(4).sites.length, 0);
  saveSettings({ results: { belowThreshold: 'thanks' } });
  assert.equal(R.afterRating(2).next, 'thanks');
  saveSettings({ results: { reviewThreshold: 4, belowThreshold: 'feedback_link' } });
  assert.equal(R.afterRating(4).next, 'review');
  saveSettings({ results: { reviewThreshold: 5 } });
});

test('a guest rates from the email link, then leaves private feedback', async () => {
  const game = teamGame('10:15');
  const pat = get(`SELECT c.* FROM customers c JOIN game_players gp ON gp.customer_id = c.id WHERE gp.game_id = ? AND c.first_name = 'Pat'`, game);
  const req = R.ratingRequest(game, { customerId: pat.id, email: pat.email });
  assert.equal(req.links.length, 5);
  assert.match(req.links[4], /^https:\/\/waiver\.example\.com\/r\/[\w-]+\?s=5$/);
  assert.equal(R.ratingRequest(game, { customerId: pat.id, email: pat.email.toUpperCase() }).token, req.token); // one per person

  const info = await (await fetch(`${base}/api/public/rate/${req.token}`)).json();
  assert.equal(info.question, 'How was your game?');
  assert.equal(info.stars, null);
  assert.equal((await call('POST', `/api/public/rate/${req.token}`, { stars: 9 })).status, 400);
  assert.equal((await call('POST', '/api/public/rate/not-a-real-token', { stars: 5 })).status, 404);

  const r3 = await call('POST', `/api/public/rate/${req.token}`, { stars: 3 });
  assert.equal(r3.data.next, 'feedback');
  const fb = await call('POST', `/api/public/rate/${req.token}/feedback`, { text: 'The last puzzle was too dark to read.' });
  assert.equal(fb.status, 200);
  const row = get('SELECT * FROM ratings WHERE token = ?', req.token);
  assert.equal(row.stars, 3);
  assert.equal(row.gamemaster_id, gm); // snapshot for per-game-master averages
  assert.match(row.feedback, /too dark/);
  const notice = get(`SELECT * FROM email_log WHERE kind = 'feedback_notice' ORDER BY id DESC LIMIT 1`);
  assert.equal(notice.to_addr, 'owner@example.com');
  assert.match(notice.subject, /3★ feedback from Pat Owl/);

  // Changing their mind to 5 stars brings up the review buttons; the click is recorded.
  const r5 = await call('POST', `/api/public/rate/${req.token}`, { stars: 5 });
  assert.equal(r5.data.next, 'review');
  await call('POST', `/api/public/rate/${req.token}/click`, { site: 'google' });
  assert.equal(get('SELECT site_clicked FROM ratings WHERE token = ?', req.token).site_clicked, 'google');
});

test('the Queue\'s boxes: photos + review, review only, or nothing', async () => {
  // Photos and review ticked, with photos: one results email each, with stars.
  const g1 = teamGame('12:00');
  await addGamePhoto(g1, await sharp({ create: { width: 800, height: 600, channels: 3, background: '#557799' } }).jpeg().toBuffer());
  const r1 = await call('PUT', `/api/admin/games/${g1}`, { status: 'completed', escaped: true, send: { email: true, review: true, social: false } });
  assert.equal(r1.data.autoSent, 'sending');
  assert.equal(r1.data.reviewRequested, true);
  await wait(800);
  assert.equal(get(`SELECT COUNT(*) AS n FROM email_log WHERE kind = 'results' AND to_addr IN (SELECT c.email FROM customers c JOIN game_players gp ON gp.customer_id = c.id WHERE gp.game_id = ?)`, g1).n, 2);
  assert.equal(get('SELECT COUNT(*) AS n FROM ratings WHERE game_id = ?', g1).n, 2);

  // Photos unticked, review ticked: a short review-only email.
  const g2 = teamGame('13:45');
  const r2 = await call('PUT', `/api/admin/games/${g2}`, { status: 'completed', escaped: false, send: { email: false, review: true, social: false } });
  assert.equal(r2.data.autoSent, null);
  assert.equal(r2.data.reviewRequested, true);
  await wait(800);
  assert.equal(get(`SELECT COUNT(*) AS n FROM email_log WHERE kind = 'review_request'`).n, 2);
  assert.ok(get('SELECT review_requested_at FROM games WHERE id = ?', g2).review_requested_at);

  // Everything unticked: nothing goes out.
  const before = get('SELECT COUNT(*) AS n FROM email_log').n;
  const g3 = teamGame('15:30');
  const r3 = await call('PUT', `/api/admin/games/${g3}`, { status: 'completed', escaped: true, send: { email: false, review: false, social: false } });
  assert.equal(r3.data.reviewRequested, false);
  await wait(300);
  assert.equal(get('SELECT COUNT(*) AS n FROM email_log').n, before);

  // The Queue tells the page how the boxes start.
  const q = (await call('GET', '/api/admin/queue')).data;
  assert.equal(q.send.mail, true);
  assert.equal(q.send.review, true);
  assert.equal(q.send.socialAvailable, false);
});

test('Stats: average, stars, per game master, and private feedback', () => {
  const s = R.ratingStats('2000-01-01', '2099-12-31');
  assert.equal(s.rated, 1);
  assert.equal(s.avg, 5);
  assert.equal(s.dist.find((d) => d.stars === 5).n, 1);
  assert.deepEqual(s.gamemasters.map((g) => [g.name, g.avg]), [['Sam', 5]]);
  assert.equal(s.clicks[0].label, 'Google');
  assert.match(s.feedback[0].feedback, /too dark/);
  assert.ok(s.requested >= 5);
});
