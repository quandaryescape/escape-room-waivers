// Queue (one day at a time, delete/cancel), Instagram handles on the waiver, and Instagram/Facebook posting.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'waiver-qs-'));
process.env.ADMIN_USERNAME = 'owner';
process.env.ADMIN_PASSWORD = 'test-password-123';
process.env.BASE_URL = 'https://waiver.example.com';
process.env.SOCIAL_POLL_MS = '1';

const express = (await import('express')).default;
const sharp = (await import('sharp')).default;
const { seed } = await import('../src/seed.js');
const { get, run, all } = await import('../src/db.js');
const { saveSettings, getSettings } = await import('../src/settings.js');
const { encryptSecret } = await import('../src/lib/security.js');
const { adminApi, staffAllowed } = await import('../src/routes/admin.js');
const { socialPublic } = await import('../src/routes/social.js');
const { signWaiver } = await import('../src/services/signing.js');
const { saveOriginal } = await import('../src/lib/photos.js');
const S = await import('../src/services/social.js');
const { todayYmd, addDays, weekdayOf } = await import('../src/lib/time.js');

// ---- helpers ----
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (const b of buf) { c = (crc ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function sigPng(w = 120, h = 40) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0;
  const raw = Buffer.alloc((w + 1) * h);
  for (let i = 0; i < raw.length; i++) raw[i] = i % (w + 1) === 0 ? 0 : (i * 7919) % 251;
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

let server, base, room, today, times, cookie = '';
async function call(method, url, body) {
  const r = await fetch(base + url, {
    method, headers: { ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: method !== 'GET' ? JSON.stringify(body || {}) : undefined, redirect: 'manual',
  });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const ct = r.headers.get('content-type') || '';
  return { status: r.status, data: ct.includes('json') ? await r.json() : await r.arrayBuffer(), headers: r.headers };
}

before(async () => {
  seed();
  room = get('SELECT * FROM rooms ORDER BY sort LIMIT 1');
  today = todayYmd();
  times = all('SELECT time FROM time_slots WHERE room_id = ? AND weekday = ? ORDER BY time', room.id, weekdayOf(today)).map((r) => r.time);
  const app = express();
  app.use(express.json({ limit: '7mb' }));
  app.use('/api/admin', adminApi);
  app.use(socialPublic);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call('POST', '/api/admin/login', { username: 'owner', password: 'test-password-123' });
});
after(() => server.close());

const sign = (extra = {}) => signWaiver({
  roomId: room.id, date: today, time: times[0],
  signer: { first_name: 'Pat', last_name: 'Smith', email: 'pat@example.com' },
  answers: { birthday: true, gender: 'Female', rooms_played: '1 room' },
  consent: true, signature: sigPng(), ...extra,
}, { ip: '127.0.0.1', userAgent: 'test' });

// ---------- queue ----------

test('queue shows today, with every earlier uncompleted game underneath', async () => {
  const g1 = Number(run('INSERT INTO games (room_id, date, time) VALUES (?, ?, ?)', room.id, today, times[1]).lastInsertRowid);
  const old = Number(run('INSERT INTO games (room_id, date, time) VALUES (?, ?, ?)', room.id, addDays(today, -2), times[1]).lastInsertRowid);
  run(`INSERT INTO games (room_id, date, time, status) VALUES (?, ?, ?, 'completed')`, room.id, addDays(today, -3), times[1]);
  const q = (await call('GET', '/api/admin/queue')).data;
  assert.equal(q.date, today);
  assert.ok(q.games.every((g) => g.date === today));
  assert.ok(q.games.some((g) => g.id === g1));
  assert.deepEqual(q.earlier.map((g) => g.id), [old]); // completed ones aren't listed
  assert.equal(q.earlier[0].phase, 'overdue');
  const past = (await call('GET', `/api/admin/queue?date=${addDays(today, -2)}`)).data;
  assert.equal(past.games.length, 1);
  assert.equal(past.earlier.length, 0); // other days show just that day
});

test('game timing: upcoming, playing, ready, overdue; and the overdue count', async () => {
  const Q = await import('../src/services/queue.js');
  saveSettings({ queue: { gameMinutes: 60, graceMinutes: 15 } });
  const g = { date: '2026-11-27', time: '15:30' };
  const at = (hm) => { const [h, m] = hm.split(':').map(Number); return h * 60 + m; };
  assert.equal(Q.phaseOf(g, '2026-11-27', at('15:00')).phase, 'upcoming');
  assert.equal(Q.phaseOf(g, '2026-11-27', at('15:00')).startsIn, 30);
  assert.equal(Q.phaseOf(g, '2026-11-27', at('16:10')).phase, 'playing');
  assert.equal(Q.phaseOf(g, '2026-11-27', at('16:40')).phase, 'ready');
  const late = Q.phaseOf(g, '2026-11-27', at('17:05'));
  assert.deepEqual([late.phase, late.overdueMinutes], ['overdue', 35]);
  assert.equal(Q.phaseOf(g, '2026-11-28', at('09:00')).phase, 'overdue'); // an earlier day
  assert.equal(Q.phaseOf(g, '2026-11-26', at('23:00')).phase, 'upcoming'); // a future day

  const before = Q.overdueCount();
  run('INSERT INTO games (room_id, date, time) VALUES (?, ?, ?)', room.id, addDays(today, -5), '10:00');
  assert.equal(Q.overdueCount(), before + 1);
  assert.equal((await call('GET', '/api/admin/queue-count')).data.overdue, before + 1);
});

test('clear earlier games with no waivers; completing records who did it', async () => {
  const empty = Number(run('INSERT INTO games (room_id, date, time) VALUES (?, ?, ?)', room.id, addDays(today, -6), '10:00').lastInsertRowid);
  const noShow = Number(run(`INSERT INTO games (room_id, date, time, booking_ref) VALUES (?, ?, ?, 'NS1')`, room.id, addDays(today, -6), '12:00').lastInsertRowid);
  const r = (await call('POST', '/api/admin/queue/clear-empty')).data;
  assert.ok(r.deleted >= 1 && r.cancelled >= 1);
  assert.equal(get('SELECT 1 FROM games WHERE id = ?', empty), undefined);
  assert.ok(get('SELECT cancelled_at FROM games WHERE id = ?', noShow).cancelled_at);
  assert.ok(!(await call('GET', '/api/admin/queue')).data.earlier.some((g) => !g.players)); // only games with waivers remain

  const signedGame = (await sign({ date: addDays(today, 1), time: times[1], signer: { first_name: 'Cam', last_name: 'Plete', email: 'cam@example.com' } })).game.id;
  await call('PUT', `/api/admin/games/${signedGame}`, { status: 'completed', escaped: false });
  const owner = get(`SELECT id FROM admins WHERE username = 'owner'`).id;
  assert.equal(get('SELECT completed_by FROM games WHERE id = ?', signedGame).completed_by, owner);
  assert.equal((await call('GET', `/api/admin/games/${signedGame}`)).data.completedBy.username, 'owner');
});

test('end-of-day email lists games nobody completed', async () => {
  const Q = await import('../src/services/queue.js');
  const { config } = await import('../src/config.js');
  config.testMode = true; // emails are logged, not sent
  try {
    saveSettings({ queue: { reportTo: 'owner@example.com, bad-address', reportEnabled: true } });
    assert.deepEqual(Q.reportRecipients(), ['owner@example.com']);
    const r = await Q.sendQueueReport();
    assert.equal(r.sent, true);
    assert.ok(r.games >= 1);
    const log = get(`SELECT * FROM email_log WHERE kind = 'queue_report' ORDER BY id DESC LIMIT 1`);
    assert.equal(log.to_addr, 'owner@example.com');
    assert.match(log.subject, /not completed/);
    assert.equal((await call('PUT', '/api/admin/settings', { queue: { reportTo: 'nope' } })).status, 400);
  } finally {
    config.testMode = false;
  }
});

test('deleting from the queue: empty walk-ins are deleted; games with waivers or bookings are cancelled', async () => {
  const empty = Number(run('INSERT INTO games (room_id, date, time) VALUES (?, ?, ?)', room.id, today, times[2]).lastInsertRowid);
  assert.equal((await call('POST', `/api/admin/games/${empty}/remove`)).data.deleted, true);
  assert.equal(get('SELECT 1 FROM games WHERE id = ?', empty), undefined);

  const booked = Number(run(`INSERT INTO games (room_id, date, time, booking_ref, booked_players) VALUES (?, ?, ?, 'R1', 4)`, room.id, today, times[3]).lastInsertRowid);
  const rb = await call('POST', `/api/admin/games/${booked}/remove`);
  assert.equal(rb.data.cancelled, true, JSON.stringify(rb.data));

  const r = await sign();
  const signed = r.game.id;
  assert.equal((await call('POST', `/api/admin/games/${signed}/remove`)).data.cancelled, true);
  assert.ok(get('SELECT cancelled_at FROM games WHERE id = ?', signed).cancelled_at);
  assert.equal(get('SELECT COUNT(*) AS n FROM game_players WHERE game_id = ?', signed).n, 1); // waiver stays with the game
  const q = (await call('GET', '/api/admin/queue')).data;
  assert.ok(!q.games.some((g) => [booked, signed].includes(g.id)));

  // Someone signing for a cancelled game brings it back.
  await sign({ signer: { first_name: 'Lee', last_name: 'Park', email: 'lee@example.com' } });
  assert.equal(get('SELECT cancelled_at FROM games WHERE id = ?', signed).cancelled_at, null);

  // Completed games can't be removed from the queue.
  run(`UPDATE games SET status = 'completed' WHERE id = ?`, booked);
  assert.equal((await call('POST', `/api/admin/games/${booked}/remove`)).status, 400);
});

test('staff can delete from the queue and post to social, but not set up social', () => {
  assert.ok(staffAllowed('POST', '/games/5/remove'));
  assert.ok(staffAllowed('POST', '/games/5/social'));
  assert.ok(!staffAllowed('GET', '/social'));
  assert.ok(!staffAllowed('PUT', '/social/credentials'));
});

// ---------- Instagram handles on the waiver ----------

test('Instagram handles: cleaned up, and bad ones rejected', async () => {
  for (const [input, want] of [['@Pat.Smith', 'pat.smith'], ['https://instagram.com/pat_smith/', 'pat_smith'], ['  pat123 ', 'pat123'],
    ['pat smith', ''], ['.pat', ''], ['pat..s', ''], ['a'.repeat(31), ''], ['', '']]) assert.equal(S.normalizeHandle(input), want, input);
  assert.equal(getSettings().questions.find((q) => q.key === 'instagram').active, true);
  await sign({ time: times[4], signer: { first_name: 'Ann', last_name: 'Gram', email: 'ann@example.com' }, answers: { birthday: true, gender: 'Female', instagram: '@Ann.Gram' } });
  assert.equal(get(`SELECT instagram FROM customers WHERE email = 'ann@example.com'`).instagram, 'ann.gram');
  await assert.rejects(sign({ time: times[4], signer: { first_name: 'Bo', last_name: 'Gram', email: 'bo@example.com' }, answers: { birthday: true, gender: 'Male', instagram: 'my insta is bo' } }), /Instagram handle/);
});

// ---------- Instagram / Facebook posting ----------

let game, calls;
function fakeMeta({ failTags = false } = {}) {
  calls = [];
  const real = globalThis.fetch;
  let n = 0;
  globalThis.fetch = async (url, opts = {}) => {
    const u = new URL(String(url));
    if (u.hostname !== 'graph.facebook.com') return real(url, opts);
    const body = opts.body ? Object.fromEntries(new URLSearchParams(String(opts.body))) : {};
    calls.push({ method: opts.method || 'GET', path: u.pathname.replace(/^\/v[\d.]+\//, ''), body, query: Object.fromEntries(u.searchParams) });
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
    const p = u.pathname;
    if (failTags && p.endsWith('/media') && body.user_tags) return json({ error: { message: 'Invalid user tag', code: 100 } }, 400);
    if (p.endsWith('/media')) return json({ id: `c${++n}` });
    if (p.endsWith('/media_publish')) return json({ id: 'igpost1' });
    if (/\/c\d+$/.test(p)) return json({ status_code: 'FINISHED' });
    if (p.endsWith('/igpost1')) return json({ permalink: 'https://www.instagram.com/p/abc/' });
    if (p.endsWith('/photos')) return json(body.published === 'false' ? { id: `fbp${++n}` } : { id: 'fbp', post_id: 'page_1' });
    if (p.endsWith('/feed')) return json({ id: 'page_2' });
    return json({ error: { message: 'unexpected' } }, 400);
  };
  return () => { globalThis.fetch = real; };
}

async function addPhoto(gameId, selected = 1) {
  const buf = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#556677' } }).jpeg().toBuffer();
  const saved = await saveOriginal(gameId, buf);
  return Number(run('INSERT INTO photos (game_id, file, width, height, use_border, selected, sort) VALUES (?, ?, ?, ?, 1, ?, 1)', gameId, saved.file, saved.width, saved.height, selected).lastInsertRowid);
}

test('posting: blocked until connected, completed, with photos, and nobody opted out', async () => {
  const r = await sign({ time: times[5], signer: { first_name: 'Max', last_name: 'Tag', email: 'max@example.com' }, answers: { birthday: true, gender: 'Male', instagram: 'max.tag' } });
  game = r.game.id;
  await sign({ time: times[5], signer: { first_name: 'Zoe', last_name: 'Tag', email: 'zoe@example.com' }, answers: { birthday: true, gender: 'Female', instagram: '@zoe_t' } });
  // A minor in the group with a handle is never tagged.
  run(`INSERT INTO customers (first_name, last_name, is_minor, instagram) VALUES ('Kid', 'Tag', 1, 'kid.tag')`);
  run('INSERT INTO game_players (game_id, customer_id) VALUES (?, last_insert_rowid())', game);
  run(`UPDATE games SET team_name = 'The Taggers', escaped = 1, escape_seconds = 2955 WHERE id = ?`, game);

  const g = () => get('SELECT g.*, r.name AS room_name FROM games g JOIN rooms r ON r.id = g.room_id WHERE g.id = ?', game);
  assert.match(S.blockedReason(g()), /isn't connected/);
  saveSettings({ social: { appId: '1234567890', appSecretEnc: encryptSecret('a'.repeat(32)), pageId: '111', pageName: 'Example Escapes', pageTokenEnc: encryptSecret('PAGE_TOKEN'), igUserId: '999', igUsername: 'exampleescapes' } });
  assert.match(S.blockedReason(g()), /Complete the game/);
  run(`UPDATE games SET status = 'completed' WHERE id = ?`, game);
  assert.match(S.blockedReason(g()), /no shared photos/);
  await addPhoto(game);
  assert.equal(S.blockedReason(g()), null);
  run(`UPDATE customers SET social_opt_out = 1 WHERE email = 'zoe@example.com'`);
  assert.match(S.blockedReason(g()), /asked not to be posted/);
  run(`UPDATE customers SET social_opt_out = 0 WHERE email = 'zoe@example.com'`);
  // A minor whose parent opted out keeps the group off social media too, even if the parent isn't playing.
  const parent = Number(run(`INSERT INTO customers (first_name, last_name, social_opt_out) VALUES ('Parent', 'Tag', 1)`).lastInsertRowid);
  run(`UPDATE customers SET guardian_id = ? WHERE first_name = 'Kid' AND last_name = 'Tag'`, parent);
  assert.equal(S.groupOptedOut(game), true);
  run('UPDATE customers SET social_opt_out = 0 WHERE id = ?', parent);
  assert.equal(S.groupOptedOut(game), false);
  assert.deepEqual(S.taggedHandles(game), ['max.tag', 'zoe_t']);
});

test('captions: template, @tags only on Instagram, no "in" without a time', () => {
  const g = get('SELECT g.*, r.name AS room_name FROM games g JOIN rooms r ON r.id = g.room_id WHERE g.id = ?', game);
  const ig = S.buildCaption(g, ['max.tag', 'zoe_t'], 'instagram');
  assert.match(ig, /The Taggers escaped .+ in 49:15!/);
  assert.match(ig, /@max\.tag @zoe_t/);
  assert.match(ig, /#thevault|#[a-z]+/);
  const fb = S.buildCaption(g, ['max.tag'], 'facebook');
  assert.ok(!fb.includes('@'));
  assert.ok(!/\n{3,}/.test(fb));
  assert.ok(!/in !/.test(S.buildCaption({ ...g, escape_seconds: null }, [], 'facebook')));
});

test('posts a single photo to Instagram (with tags) and the Facebook Page', async () => {
  const restore = fakeMeta();
  try {
    const info = await S.postGame(game);
    assert.equal(info.instagram.id, 'igpost1');
    assert.equal(info.instagram.url, 'https://www.instagram.com/p/abc/');
    assert.equal(info.facebook.url, 'https://www.facebook.com/page_1');
    const create = calls.find((c) => c.path === '999/media');
    assert.equal(create.body.access_token, 'PAGE_TOKEN');
    assert.deepEqual(JSON.parse(create.body.user_tags).map((t) => t.username), ['max.tag', 'zoe_t']);
    assert.match(create.body.caption, /@max\.tag/);
    assert.match(create.body.image_url, /^https:\/\/waiver\.example\.com\/social-photo\/.+\.jpg$/);
    assert.ok(calls.some((c) => c.path === '999/media_publish' && c.body.creation_id === 'c1'));
    const fb = calls.find((c) => c.path === '111/photos');
    assert.ok(!fb.body.caption.includes('@'));
    assert.ok(get('SELECT social_posted_at FROM games WHERE id = ?', game).social_posted_at);
    await assert.rejects(S.postGame(game), /already posted/);
    assert.equal(await S.postGame(game, { auto: true }), null); // auto never double-posts

    // Meta downloads the photo from the signed link (with the border drawn on).
    const link = new URL(create.body.image_url);
    const img = await call('GET', link.pathname);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get('content-type'), 'image/jpeg');
    assert.equal((await call('GET', '/social-photo/forged.jpg')).status, 404);
  } finally { restore(); }
});

test('several photos: an Instagram carousel and one Facebook post; a refused tag doesn\'t stop the post', async () => {
  await addPhoto(game);
  await addPhoto(game, 0); // not shared: left out
  const restore = fakeMeta({ failTags: true });
  try {
    const info = await S.postGame(game, { force: true });
    assert.equal(info.photos, 2);
    assert.equal(info.instagram.tagsDropped, true);
    const media = calls.filter((c) => c.path === '999/media');
    assert.ok(media.some((c) => c.body.is_carousel_item === 'true'));
    assert.ok(media.some((c) => c.body.media_type === 'CAROUSEL' && c.body.children.split(',').length === 2));
    const feed = calls.find((c) => c.path === '111/feed');
    assert.ok(feed.body['attached_media[0]'] && feed.body['attached_media[1]']);
    assert.equal(calls.filter((c) => c.path === '111/photos' && c.body.published === 'false').length, 2);
  } finally { restore(); }
});

test('auto-post on completion; skipped (with the reason) when someone opted out', async () => {
  saveSettings({ social: { autoPost: true } });
  const r = await sign({ time: times[6] || times[0], date: addDays(today, 1), signer: { first_name: 'Opt', last_name: 'Out', email: 'opt@example.com' }, answers: { birthday: true, gender: 'Male', social_opt_out: 'yes' } });
  await sign({ time: times[6] || times[0], date: addDays(today, 1), signer: { first_name: 'Fine', last_name: 'ByMe', email: 'fine@example.com' } });
  await addPhoto(r.game.id);

  // One person opting out is enough. On the Queue, "Post on social" starts unticked for this game only.
  const q = (await call('GET', `/api/admin/queue?date=${addDays(today, 1)}`)).data;
  assert.equal(q.send.social, true);
  assert.equal(q.games.find((g) => g.id === r.game.id).socialOptOut, true);
  assert.ok(q.games.filter((g) => g.id !== r.game.id).every((g) => g.socialOptOut === false));
  // The game page says so before the game is even completed.
  const before = (await call('GET', `/api/admin/games/${r.game.id}`)).data.social;
  assert.equal(before.optedOut, true);
  assert.match(before.blocked, /asked not to be posted/);

  const restore = fakeMeta();
  try {
    // Even if "post" is asked for, nothing is posted, and the Queue isn't told it's posting.
    const res = await call('PUT', `/api/admin/games/${r.game.id}`, { status: 'completed', escaped: true, escape_seconds: 3000, send: { social: true } });
    assert.equal(res.data.autoPosted, null);
    await new Promise((ok) => setTimeout(ok, 100));
    const row = get('SELECT social_posted_at, social_post_info FROM games WHERE id = ?', r.game.id);
    assert.equal(row.social_posted_at, null);
    assert.match(JSON.parse(row.social_post_info).skipped, /asked not to be posted/);
    assert.equal(calls.length, 0);
  } finally { restore(); }
  // The game page shows the reason and the handles.
  const detail = (await call('GET', `/api/admin/games/${game}`)).data;
  assert.equal(detail.social.connected, true);
  assert.deepEqual(detail.social.handles, ['max.tag', 'zoe_t']);
});

test('social setup: secrets never reach the browser; connect link asks for the right permissions', async () => {
  const d = (await call('GET', '/api/admin/social')).data;
  assert.equal(d.connected, true);
  assert.equal(d.settings.appSecretEnc, undefined);
  assert.equal(d.settings.pageTokenEnc, undefined);
  assert.ok(!JSON.stringify(d).includes('PAGE_TOKEN'));
  assert.equal((await call('GET', '/api/admin/settings')).data.settings.social.pageTokenEnc, undefined);
  const go = await call('GET', '/api/admin/social/connect');
  assert.equal(go.status, 302);
  const loc = new URL(go.headers.get('location'));
  assert.equal(loc.hostname, 'www.facebook.com');
  assert.match(loc.searchParams.get('scope'), /instagram_content_publish/);
  assert.equal(loc.searchParams.get('redirect_uri'), 'https://waiver.example.com/api/admin/social/callback');
  // A forged callback is refused.
  const cb = await call('GET', '/api/admin/social/callback?code=x&state=forged');
  assert.match(decodeURIComponent(cb.headers.get('location')), /expired/);
  assert.equal((await call('PUT', '/api/admin/social/credentials', { appSecret: 'short' })).status, 400);
  await call('POST', '/api/admin/social/disconnect');
  assert.equal(getSettings().social.pageTokenEnc, '');
});
