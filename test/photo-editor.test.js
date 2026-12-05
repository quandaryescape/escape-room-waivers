// The photo editor (move/zoom a photo in its frame, add space) and the automatic fit for photos
// that aren't the frame's shape.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'waiver-editor-'));
process.env.DATA_DIR = dir;
process.env.ADMIN_USERNAME = 'owner';
process.env.ADMIN_PASSWORD = 'test-password-123';
process.env.BASE_URL = 'https://waiver.example.com';
process.env.TEST_MODE = '1';

const express = (await import('express')).default;
const { seed } = await import('../src/seed.js');
const { get, run } = await import('../src/db.js');
const { saveSettings } = await import('../src/settings.js');
const { adminApi, staffAllowed } = await import('../src/routes/admin.js');
const P = await import('../src/lib/photos.js');
const { addGamePhoto, GAME_LIST_SQL } = await import('../src/services/games.js');

let server, base, cookie = '', gameId, photoId;
const call = (method, url, body) => fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body ? JSON.stringify(body) : undefined })
  .then(async (r) => ({ status: r.status, data: (r.headers.get('content-type') || '').includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) }));
const gameRow = () => get(`${GAME_LIST_SQL} WHERE g.id = ?`, gameId);
const photoRow = () => get('SELECT * FROM photos WHERE id = ?', photoId);
const meta = async (rel) => sharp(path.join(dir, rel)).metadata();
// The colour at (x, y) of a file, as [r, g, b].
const px = async (rel, x, y) => [...(await sharp(path.join(dir, rel)).extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer())].slice(0, 3);
const near = (c, target, tol = 40) => c.every((v, i) => Math.abs(v - target[i]) <= tol);

before(async () => {
  seed();
  const room = get('SELECT * FROM rooms ORDER BY sort LIMIT 1');
  gameId = Number(run(`INSERT INTO games (room_id, date, time, team_name) VALUES (?, '2026-12-01', '18:00', 'The Owls')`, room.id).lastInsertRowid);
  // A 4:3 photo: blue, with a big red circle top right (the "interesting" part).
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="1800"><rect width="2400" height="1800" fill="#3366cc"/><circle cx="1950" cy="500" r="380" fill="#ee2211"/></svg>`;
  photoId = await addGamePhoto(gameId, await sharp(Buffer.from(svg)).jpeg().toBuffer());
  // A 16:9 frame: see-through, with a 40px purple edge.
  const frame = await sharp({ create: { width: 1600, height: 900, channels: 4, background: { r: 128, g: 0, b: 128, alpha: 1 } } })
    .composite([{ input: await sharp({ create: { width: 1520, height: 820, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }).png().toBuffer(), left: 40, top: 40, blend: 'dest-out' }])
    .png().toBuffer();
  fs.mkdirSync(path.join(dir, 'uploads'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'uploads', 'frame169.png'), frame);
  saveSettings({ overlay: { style: 'frame', frameImage: 'uploads/frame169.png', frameText: false } });

  const app = express();
  app.use(express.json({ limit: '7mb' }));
  app.use('/api/admin', adminApi);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'owner', password: 'test-password-123' }) });
  cookie = r.headers.get('set-cookie').split(';')[0];
});
after(() => server.close());

test('a photo that isn\'t the frame\'s shape is cropped to its best part, not stretched', async () => {
  const box = await P.autoBox(path.join(dir, photoRow().file), 2400, 1800, 16 / 9, 'crop');
  assert.deepEqual([box.x, box.w], [0, 1]);
  assert.ok(Math.abs(box.h - 0.75) < 1e-6);
  assert.ok(box.y < 0.1, `cropped toward the red circle at the top (y=${box.y})`);
  const framed = await P.framedFile(photoRow(), gameRow());
  const m = await meta(framed);
  assert.deepEqual([m.width, m.height], [2400, 1350]); // the frame's shape
  assert.ok(near(await px(framed, 10, 10), [128, 0, 128]), 'frame edge drawn at the corner');
  assert.ok(near(await px(framed, 1950, 500), [238, 34, 17]), 'the red circle is in the picture');
});

test('or shown whole, with space around it', async () => {
  saveSettings({ overlay: { fit: 'pad', fill: 'white' } });
  const box = await P.autoBox(path.join(dir, photoRow().file), 2400, 1800, 16 / 9, 'pad');
  assert.ok(Math.abs(box.w - 4 / 3) < 1e-6 && Math.abs(box.x + 1 / 6) < 1e-6);
  const framed = await P.framedFile(photoRow(), gameRow());
  assert.deepEqual([(await meta(framed)).width, (await meta(framed)).height], [2400, 1350]);
  assert.ok(near(await px(framed, 120, 675), [255, 255, 255]), 'white space on the left');
  assert.ok(near(await px(framed, 1200, 900), [51, 102, 204]), 'the photo in the middle');
  saveSettings({ overlay: { fit: 'crop', fill: 'blur' } });
});

test('the editor gets the frame, the photo\'s size and where it sits now', async () => {
  const r = await call('GET', `/api/admin/photos/${photoId}/edit`);
  assert.equal(r.status, 200);
  const e = r.data;
  assert.equal(e.kind, 'frame');
  assert.ok(Math.abs(e.aspect - 16 / 9) < 1e-6);
  assert.equal(e.frame, '/uploads/frame169.png');
  assert.deepEqual([e.width, e.height, e.edited, e.fill], [2400, 1800, false, 'blur']);
  assert.deepEqual(e.box, e.auto);
  const orig = await call('GET', `/api/admin/photos/${photoId}/image?original=1`);
  assert.deepEqual(orig.data, fs.readFileSync(path.join(dir, photoRow().file)));
  assert.ok(staffAllowed('GET', `/photos/${photoId}/edit`) && staffAllowed('PUT', `/photos/${photoId}/edit`));
});

test('adding space above the photo (headroom), in white', async () => {
  const before = await P.framedFile(photoRow(), gameRow());
  // The whole width, starting 25% above the photo: the top quarter of the picture is added space.
  const box = { x: 0, y: -0.25, w: 1, h: 0.75 };
  const r = await call('PUT', `/api/admin/photos/${photoId}/edit`, { box, fill: 'white' });
  assert.equal(r.status, 200);
  assert.ok(r.data.edited && r.data.v);
  const e = (await call('GET', `/api/admin/photos/${photoId}/edit`)).data;
  assert.deepEqual([e.edited, e.fill, e.box], [true, 'white', box]);
  assert.ok(!fs.existsSync(path.join(dir, before)), 'old renders cleared');

  const framed = await P.framedFile(photoRow(), gameRow());
  assert.notEqual(framed, before);
  assert.deepEqual([(await meta(framed)).width, (await meta(framed)).height], [2400, 1350]);
  assert.ok(near(await px(framed, 1200, 150), [255, 255, 255]), 'white at the top, inside the frame');
  assert.ok(near(await px(framed, 600, 1000), [51, 102, 204]), 'the photo below');

  // Without the border: the photo with its edit (frame-shaped), not the original.
  run('UPDATE photos SET use_border = 0 WHERE id = ?', photoId);
  const plain = await P.emailFile(photoRow(), gameRow());
  assert.notEqual(plain, photoRow().file);
  const pm = await meta(plain);
  assert.ok(Math.abs(pm.width / pm.height - 16 / 9) < 0.01);
  assert.ok(near(await px(plain, 1200, 100), [255, 255, 255]));
  run('UPDATE photos SET use_border = 1 WHERE id = ?', photoId);

  // The game page knows it's edited (and links change with each edit).
  const g = (await call('GET', `/api/admin/games/${gameId}`)).data;
  const listed = g.photoList.find((p) => p.id === photoId);
  assert.deepEqual([listed.edited, listed.v], [true, r.data.v]);
  assert.equal(listed.edit, undefined);
});

test('a frame of another shape later: the edit is trimmed to it, never stretched', async () => {
  const square = await sharp({ create: { width: 800, height: 800, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
  fs.writeFileSync(path.join(dir, 'uploads', 'square.png'), square);
  saveSettings({ overlay: { frameImage: 'uploads/square.png' } });
  const framed = await P.framedFile(photoRow(), gameRow());
  const m = await meta(framed);
  assert.equal(m.width, m.height);
  saveSettings({ overlay: { frameImage: 'uploads/frame169.png' } });
});

test('banner style: an edited photo still makes a picture the original\'s size', async () => {
  saveSettings({ overlay: { style: 'banner' } });
  const e = (await call('GET', `/api/admin/photos/${photoId}/edit`)).data;
  assert.equal(e.kind, 'banner');
  assert.ok(e.banner.barHeight > 0);
  // Zoomed out to 80%, centred: space all round.
  const z = 0.8, w = e.auto.w / z, h = e.auto.h / z;
  await call('PUT', `/api/admin/photos/${photoId}/edit`, { box: { x: 0.5 - w / 2, y: 0.5 - h / 2, w, h }, fill: 'black' });
  const framed = await P.framedFile(photoRow(), gameRow());
  const m = await meta(framed);
  assert.ok(Math.abs(m.width - 2400) <= 2 && Math.abs(m.height - 1800) <= 2, `${m.width}x${m.height}`);
  const t = await P.thumbFile(photoRow(), gameRow(), true);
  assert.equal((await meta(t)).width, 480);
  saveSettings({ overlay: { style: 'frame' } });
});

test('undo goes back to the automatic fit; bad edits are refused', async () => {
  const r = await call('PUT', `/api/admin/photos/${photoId}/edit`, { reset: true });
  assert.deepEqual([r.status, r.data.edited], [200, false]);
  assert.equal(photoRow().edit, null);
  assert.equal(await P.plainFile(photoRow()), photoRow().file);
  const e = (await call('GET', `/api/admin/photos/${photoId}/edit`)).data;
  assert.deepEqual([e.edited, e.box], [false, e.auto]);

  for (const box of [null, { x: 0, y: 0, w: 0, h: 0 }, { x: 5, y: 5, w: 1, h: 1 }, { x: 'a', y: 0, w: 1, h: 1 }, { x: 0, y: 0, w: 50, h: 50 }]) {
    assert.equal((await call('PUT', `/api/admin/photos/${photoId}/edit`, { box })).status, 400, JSON.stringify(box));
  }
  assert.equal((await call('PUT', '/api/admin/photos/999999/edit', { reset: true })).status, 404);
  // A fill that isn't one of the choices is treated as the blur.
  await call('PUT', `/api/admin/photos/${photoId}/edit`, { box: { x: 0, y: 0, w: 1, h: 0.75 }, fill: 'purple' });
  assert.equal(JSON.parse(photoRow().edit).fill, 'blur');
});

test('settings: the fit and the added space are checked', async () => {
  await call('PUT', '/api/admin/settings', { overlay: { fit: 'pad', fill: 'black' } });
  let o = (await call('GET', '/api/admin/settings')).data.settings.overlay;
  assert.deepEqual([o.fit, o.fill], ['pad', 'black']);
  await call('PUT', '/api/admin/settings', { overlay: { fit: 'squash', fill: 'glitter' } });
  o = (await call('GET', '/api/admin/settings')).data.settings.overlay;
  assert.deepEqual([o.fit, o.fill], ['crop', 'blur']);
});

test('deleting works the way the admin pages send it (no body), and other changes still have to be JSON', async () => {
  const bare = (method, url, headers = {}, body) => fetch(base + url, { method, headers: { Cookie: cookie, ...headers }, body });
  const extra = await addGamePhoto(gameId, await sharp({ create: { width: 800, height: 450, channels: 3, background: '#888888' } }).jpeg().toBuffer());
  const file = get('SELECT file FROM photos WHERE id = ?', extra).file;
  await P.framedFile(get('SELECT * FROM photos WHERE id = ?', extra), gameRow()); // a cached render to clean up too
  const r = await bare('DELETE', `/api/admin/photos/${extra}`);
  assert.equal(r.status, 200);
  assert.equal(get('SELECT 1 AS x FROM photos WHERE id = ?', extra), undefined);
  assert.ok(!fs.existsSync(path.join(dir, file)));
  assert.equal(fs.readdirSync(path.dirname(path.join(dir, file))).filter((f) => f.startsWith(path.basename(file, '.jpg'))).length, 0);

  // A form-style POST (what another site could send) is still refused.
  const form = await bare('POST', `/api/admin/games/${gameId}/remove`, { 'Content-Type': 'application/x-www-form-urlencoded' }, 'x=1');
  assert.equal(form.status, 415);
  const noType = await bare('PUT', `/api/admin/photos/${photoId}`, {}, '{"selected":false}');
  assert.equal(noType.status, 415);
});
