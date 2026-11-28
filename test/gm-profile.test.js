// "Your game master" cards: profile, photo, tip links (Venmo / Cash App / PayPal), tip page + QR codes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'waiver-gmp-'));
process.env.ADMIN_USERNAME = 'owner';
process.env.ADMIN_PASSWORD = 'test-password-123';
process.env.BASE_URL = 'https://waiver.example.com';

const express = (await import('express')).default;
const sharp = (await import('sharp')).default;
const { seed } = await import('../src/seed.js');
const { get, run } = await import('../src/db.js');
const { saveSettings } = await import('../src/settings.js');
const { publicApi } = await import('../src/routes/public.js');
const { adminApi } = await import('../src/routes/admin.js');
const { tipPublic } = await import('../src/routes/tip.js');
const G = await import('../src/services/gamemasters.js');
const { buildResultsEmail } = await import('../src/services/results.js');
const { todayYmd } = await import('../src/lib/time.js');

let server, base, gmId, gmLink, game;
before(async () => {
  seed();
  const app = express();
  app.use(express.json({ limit: '7mb' }));
  app.use('/api/public', publicApi);
  app.use('/api/admin', adminApi);
  app.use(tipPublic);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  gmId = Number(run(`INSERT INTO gamemasters (name) VALUES ('Sam')`).lastInsertRowid);
  gmLink = new URL(G.gmEditLink(gmId)).pathname.split('/').pop();
  const room = get('SELECT id FROM rooms ORDER BY sort LIMIT 1').id;
  game = Number(run(`INSERT INTO games (room_id, date, time, team_name, status, escaped, escape_seconds, gamemaster_id) VALUES (?, ?, '19:00', 'The Lockpicks', 'completed', 1, 2892, ?)`, room, todayYmd(), gmId).lastInsertRowid);
});
after(() => server.close());

const post = (url, body) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, data: await r.json() }));

test('tip handles are cleaned up from whatever people paste', () => {
  assert.equal(G.normalizeHandle('venmo', '@Sam-Smith'), 'Sam-Smith');
  assert.equal(G.normalizeHandle('venmo', 'https://venmo.com/u/Sam-Smith'), 'Sam-Smith');
  assert.equal(G.normalizeHandle('cashapp', '$samsmith'), 'samsmith');
  assert.equal(G.normalizeHandle('cashapp', 'https://cash.app/$samsmith'), 'samsmith');
  assert.equal(G.normalizeHandle('paypal', 'paypal.me/samsmith'), 'samsmith');
  assert.equal(G.normalizeHandle('venmo', ''), '');
  assert.throws(() => G.normalizeHandle('venmo', 'sam smith'), /Venmo/);
  assert.throws(() => G.normalizeHandle('cashapp', '$12345'), /cashtag/);
  const links = G.tipLinks({ venmo: 'Sam-Smith', cashapp: 'samsmith', paypal: null });
  assert.deepEqual(links.map((l) => [l.label, l.handle, l.url]), [
    ['Venmo', '@Sam-Smith', 'https://venmo.com/u/Sam-Smith'], ['Cash App', '$samsmith', 'https://cash.app/$samsmith']]);
});

test('a game master fills in their card on their private page', async () => {
  const room = get('SELECT id, name FROM rooms ORDER BY sort LIMIT 1');
  const r = await post(`/api/public/gm/${gmLink}`, {
    tagline: 'Puzzle wizard since 2019', bio: 'I love a good cipher.', fun_fact: 'I can juggle', favorite_room_id: room.id,
    instagram: '@sam.plays', tips: 'Search everywhere!', venmo: '@Sam-Smith', cashapp: '$samsmith',
  });
  assert.equal(r.status, 200);
  assert.match(r.data.tipPage, /^https:\/\/waiver\.example\.com\/tip\/[\w-]+$/);
  const gm = get('SELECT * FROM gamemasters WHERE id = ?', gmId);
  assert.equal(gm.tagline, 'Puzzle wizard since 2019');
  assert.equal(gm.instagram, 'sam.plays');
  assert.equal(gm.venmo, 'Sam-Smith');
  assert.ok(gm.tip_token);
  assert.equal((await post(`/api/public/gm/${gmLink}`, { venmo: 'not valid!' })).status, 400);
  assert.equal((await post('/api/public/gm/nope', { bio: 'x' })).status, 404);

  // Photo: any size comes back as a 480px square.
  const big = await sharp({ create: { width: 1600, height: 900, channels: 3, background: '#557799' } }).jpeg().toBuffer();
  const ph = await post(`/api/public/gm/${gmLink}/photo`, { dataUrl: `data:image/jpeg;base64,${big.toString('base64')}` });
  assert.equal(ph.status, 200);
  const saved = get('SELECT photo FROM gamemasters WHERE id = ?', gmId).photo;
  const meta = await sharp(path.join(process.env.DATA_DIR, saved)).metadata();
  assert.deepEqual([meta.width, meta.height], [480, 480]);
});

test('the tip page and its QR codes', async () => {
  const token = get('SELECT tip_token FROM gamemasters WHERE id = ?', gmId).tip_token;
  const d = await (await fetch(`${base}/api/public/tip/${token}`)).json();
  assert.equal(d.name, 'Sam');
  assert.equal(d.links.length, 2);
  assert.equal(d.profile.tagline, 'Puzzle wizard since 2019');
  assert.match(d.profile.photo, /^\/uploads\/gm-/);
  const png = await fetch(`${base}/tip/${token}/qr.png`);
  assert.equal(png.headers.get('content-type'), 'image/png');
  assert.equal((await sharp(Buffer.from(await png.arrayBuffer())).metadata()).width, 360);
  const svg = await (await fetch(`${base}/tip/${token}/qr.svg?app=venmo`)).text();
  assert.match(svg, /^<svg/);
  assert.equal((await fetch(`${base}/tip/unknown/qr.png`)).status, 404);
  assert.equal((await fetch(`${base}/tip/${token}/qr.png?app=paypal`)).status, 404); // no PayPal set
});

test('the results email shows the card with tip buttons and a QR code', () => {
  const g = get('SELECT g.*, r.name AS room_name FROM games g JOIN rooms r ON r.id = g.room_id WHERE g.id = ?', game);
  const card = G.gmCardForGame(g);
  assert.equal(card.heading, 'Your game master');
  const email = buildResultsEmail(g, [], { firstName: 'Alex' }, undefined, { gmCard: card });
  assert.match(email.html, /Your game master/);
  assert.match(email.html, /src="https:\/\/waiver\.example\.com\/uploads\/gm-/); // full address in emails
  assert.match(email.html, /Puzzle wizard since 2019/);
  assert.match(email.html, /I can juggle/);
  assert.match(email.html, /href="https:\/\/venmo\.com\/u\/Sam-Smith"/);
  assert.match(email.html, /\/tip\/[\w-]+\/qr\.png/);
  assert.match(email.text, /Venmo @Sam-Smith https:\/\/venmo\.com\/u\/Sam-Smith/);

  // Switches: the card off still leaves the tip buttons; tips off leaves the card.
  saveSettings({ results: { showGmCard: false } });
  let c = G.gmCardForGame(g);
  assert.equal(c.profile.bio, undefined);
  assert.ok(c.tipping);
  saveSettings({ results: { showGmCard: true, showTipLinks: false } });
  c = G.gmCardForGame(g);
  assert.equal(c.tipping, null);
  assert.equal(c.profile.bio, 'I love a good cipher.');
  saveSettings({ results: { showTipLinks: true } });
  // A game with no game master: no card.
  assert.equal(G.gmCardForGame({ ...g, gamemaster_id: null }), null);
});

test('staff never receive game masters\' private edit links', async () => {
  const login = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'owner', password: 'test-password-123' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const list = await (await fetch(`${base}/api/admin/gamemasters`, { headers: { Cookie: cookie } })).json();
  assert.ok(list.length);
  assert.ok(list.every((g) => !('edit_token' in g)));
});
