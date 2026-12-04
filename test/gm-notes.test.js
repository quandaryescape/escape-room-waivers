// "Is there anything you'd like us to know?": a waiver question whose answers go to the game master,
// in a dropdown on the Queue and in full on the game page.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'waiver-notes-'));
process.env.ADMIN_USERNAME = 'owner';
process.env.ADMIN_PASSWORD = 'test-password-123';
process.env.BASE_URL = 'https://waiver.example.com';
process.env.TEST_MODE = '1';

const express = (await import('express')).default;
const { seed } = await import('../src/seed.js');
const { get, run, all } = await import('../src/db.js');
const { getSettings, saveSettings, DEFAULT_QUESTIONS } = await import('../src/settings.js');
const { publicApi } = await import('../src/routes/public.js');
const { adminApi } = await import('../src/routes/admin.js');
const { signWaiver } = await import('../src/services/signing.js');
const { todayYmd, weekdayOf } = await import('../src/lib/time.js');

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

let server, base, cookie = '', room, today, time;
before(async () => {
  seed();
  room = get('SELECT * FROM rooms ORDER BY sort LIMIT 1');
  today = todayYmd();
  time = all('SELECT time FROM time_slots WHERE room_id = ? AND weekday = ? ORDER BY time', room.id, weekdayOf(today)).at(-1)?.time || '20:00';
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
const sign = (first, note, extra = {}) => signWaiver({
  roomId: room.id, date: today, time,
  signer: { first_name: first, last_name: 'Tester', email: `${first.toLowerCase()}${++n}@example.com` },
  answers: { birthday: true, gender: 'Female', gm_note: note },
  consent: true, signature: sigPng(), ...extra,
}, { ip: '127.0.0.1', userAgent: 'test' });

test('the question is on by default, asked every visit, and placed above the tick boxes', async () => {
  const q = getSettings().questions.find((x) => x.key === 'gm_note');
  assert.equal(q.active, true);
  assert.equal(q.type, 'textarea');
  const cfg = (await call('GET', '/api/public/config')).data;
  const keys = cfg.questions.map((x) => x.key);
  assert.ok(keys.includes('gm_note'));
  assert.ok(keys.indexOf('gm_note') < keys.indexOf('team_photo'));

  // An install that saved its questions before this one existed gets it slotted in, switched on.
  saveSettings({ questions: DEFAULT_QUESTIONS.filter((x) => x.key !== 'gm_note').map((x) => ({ ...x, label: `${x.label}!` })) });
  const merged = getSettings().questions.map((x) => x.key);
  assert.equal(merged[merged.indexOf('gm_note') + 1], 'team_photo');
  saveSettings({ questions: DEFAULT_QUESTIONS });
});

test('notes are kept with the waiver (not the profile) and show on the Queue and the game page', async () => {
  const first = await sign('Pat', "It's Sam's birthday!\nShe loves puzzles.");
  const game = first.game.id;
  await sign('Lee', 'Not a fan of jump scares');
  await sign('Kim', '   '); // blank: no note
  const saved = get('SELECT answers FROM signatures WHERE uid = ?', first.uid);
  assert.deepEqual(JSON.parse(saved.answers).find((a) => a.key === 'gm_note').value, "It's Sam's birthday!\nShe loves puzzles.");

  const q = (await call('GET', '/api/admin/queue')).data;
  const row = q.games.find((g) => g.id === game);
  assert.deepEqual(row.notes, [{ name: 'Pat', text: "It's Sam's birthday!\nShe loves puzzles." }, { name: 'Lee', text: 'Not a fan of jump scares' }]);

  const page = (await call('GET', `/api/admin/games/${game}`)).data;
  assert.deepEqual(page.insights.notes.map((x) => [x.name, x.text]), [['Pat Tester', "It's Sam's birthday!\nShe loves puzzles."], ['Lee Tester', 'Not a fan of jump scares']]);
});

test('someone who signs again for the same game: their latest note counts', async () => {
  const a = await sign('Max', 'No flashing lights please', { roomId: room.id + 1 });
  const cid = get('SELECT customer_id FROM signatures WHERE uid = ?', a.uid).customer_id;
  await signWaiver({
    roomId: room.id + 1, date: today, time,
    signer: { first_name: 'Max', last_name: 'Tester', email: get('SELECT email FROM customers WHERE id = ?', cid).email },
    answers: { birthday: true, gender: 'Male', gm_note: 'No flashing lights, and I get claustrophobic' },
    consent: true, signature: sigPng(),
  }, { ip: '127.0.0.1', userAgent: 'test' });
  const notes = (await call('GET', `/api/admin/games/${a.game.id}`)).data.insights.notes;
  assert.deepEqual(notes.map((x) => x.text), ['No flashing lights, and I get claustrophobic']);
});

test('turned off: not asked, and an answer sent anyway is ignored', async () => {
  saveSettings({ questions: getSettings().questions.map((x) => (x.key === 'gm_note' ? { ...x, active: false } : x)) });
  const cfg = (await call('GET', '/api/public/config')).data;
  assert.equal(cfg.questions.some((x) => x.key === 'gm_note'), false);
  const r = await sign('Ana', 'Should not be saved', { roomId: room.id + 2 });
  assert.equal(JSON.parse(get('SELECT answers FROM signatures WHERE uid = ?', r.uid).answers).some((a) => a.key === 'gm_note'), false);
  saveSettings({ questions: getSettings().questions.map((x) => (x.key === 'gm_note' ? { ...x, active: true } : x)) });
});
