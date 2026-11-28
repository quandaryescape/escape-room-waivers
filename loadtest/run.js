// Stress test: simulates a rush at the venue against a TEST copy of the waiver system.
//
//   node loadtest/run.js --target http://localhost:3100 --guests 60 --minutes 3
//
// What it does at the same time:
//   guests  – arrive over --minutes, open the waiver page, ~35% use returning check-in, some sign for
//             kids, wait a bit (filling the form), sign, and name their team
//   staff   – --staff people with the Queue open (refreshes, the overdue count), adding --photos
//             photos per game and pressing Complete (which builds the results email with photos)
//   lobby   – --tv leaderboard screens refreshing
//   owner   – opens Stats and Marketing now and then
// All requests come from this computer's one internet address, like every phone and kiosk on the
// venue Wi-Fi do. It refuses to run unless the target says it's in test mode.
//
// Options: --target URL  --user U --password P (or LOADTEST_USER / LOADTEST_PASSWORD)
//          --guests 60 --minutes 3 --think 30 (seconds filling the form, average)
//          --staff 2 --photos 3 --tv 2 --json results.json

import sharp from 'sharp';
import zlib from 'node:zlib';
import fs from 'node:fs';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : 'true']);
  return acc;
}, []));
const TARGET = (args.target || 'http://localhost:3100').replace(/\/$/, '');
const USER = args.user || process.env.LOADTEST_USER || 'loadtest';
const PASS = args.password || process.env.LOADTEST_PASSWORD || '';
const GUESTS = Number(args.guests || 60);
const MINUTES = Number(args.minutes || 3);
const THINK = Number(args.think ?? 30);
const STAFF = Number(args.staff ?? 2);
const PHOTOS = Number(args.photos ?? 3);
const TVS = Number(args.tv ?? 2);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);

// ---------- measuring ----------
const stats = new Map();
function record(label, ms, status, ok) {
  const s = stats.get(label) || { times: [], errors: 0, statuses: {} };
  s.times.push(ms);
  if (!ok) { s.errors++; s.statuses[status] = (s.statuses[status] || 0) + 1; }
  stats.set(label, s);
}
const errorSamples = [];

async function req(label, method, path, { body, cookie, raw = false } = {}) {
  const t = performance.now();
  let status = 0, data = null;
  try {
    const res = await fetch(TARGET + path, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie?.value ? { Cookie: cookie.value } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(60_000),
    });
    status = res.status;
    const set = res.headers.get('set-cookie');
    if (cookie && set) cookie.value = set.split(';')[0];
    data = raw ? await res.arrayBuffer() : (res.headers.get('content-type') || '').includes('json') ? await res.json() : await res.text();
  } catch (err) {
    data = { error: err.message };
  }
  const ok = status >= 200 && status < 400;
  record(label, performance.now() - t, status || 'network', ok);
  if (!ok && errorSamples.length < 12) errorSamples.push(`${label} ${status}: ${String(data?.error || data).slice(0, 140)}`);
  return { ok, status, data };
}

// ---------- test data ----------
function signaturePng(w = 600, h = 200) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0;
  const raw = Buffer.alloc((w + 1) * h, 255);
  for (let y = 0; y < h; y++) {
    raw[y * (w + 1)] = 0;
    for (let x = 0; x < w; x++) if (Math.abs(Math.sin(x / 23) * 60 + 100 - y) < 3 + Math.random() * 2) raw[y * (w + 1) + 1 + x] = 0;
  }
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

// A phone-sized team photo (noisy so it compresses like a real one, ~1 MB after the browser shrinks it).
async function teamPhoto() {
  const w = 2400, h = 1800;
  const px = Buffer.alloc(w * h * 3);
  for (let i = 0; i < px.length; i += 3) {
    const x = (i / 3) % w, y = Math.floor(i / 3 / w);
    px[i] = (x / w) * 200 + Math.random() * 55; px[i + 1] = (y / h) * 180 + Math.random() * 60; px[i + 2] = 120 + Math.random() * 80;
  }
  const jpg = await sharp(px, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 88 }).toBuffer();
  return `data:image/jpeg;base64,${jpg.toString('base64')}`;
}

// ---------- actors ----------
let guestsDone = 0;
const gamePlayers = new Map(); // gameId -> signed count

async function guest(n, plan) {
  await sleep(plan.arriveAt);
  for (const p of ['/', '/waiver.js', '/waiver.css', '/vendor/signature_pad.js']) await req(p === '/' ? 'page: waiver' : 'page: static files', 'GET', p, { raw: true });
  const cfg = await req('api: config', 'GET', '/api/public/config');
  if (!cfg.ok) { guestsDone++; return; }
  await req('api: time slots', 'GET', `/api/public/slots?room=${plan.room}&date=${plan.date}`);
  const w = await req('api: waiver text', 'GET', `/api/public/waiver?room=${plan.room}`);
  let checkinToken = null;
  let signer = { first_name: 'Load', last_name: `Guest${n}`, email: `load${n}-${Date.now()}@example.test` };
  if (Math.random() < 0.35) {
    const k = Math.floor(Math.random() * 20000);
    const r = await req('api: returning check-in', 'POST', '/api/public/lookup', { body: { email: `guest${k}@example.test`, lastName: `Tester${k}` } });
    const m = r.data?.matches?.[0];
    if (m) { checkinToken = m.checkinToken; signer = { first_name: m.customer.first_name, last_name: m.customer.last_name, email: m.customer.email }; }
  }
  await sleep(rand(0.5, 1.5) * THINK * 1000);
  const kids = Math.random() < 0.15 ? 1 + Math.floor(Math.random() * 3) : 0;
  const body = {
    roomId: plan.room, date: plan.date, time: plan.time, waiverVersionId: w.data?.versionId, checkinToken,
    signer, consent: true, signature: plan.signature,
    answers: { birthday: true, gender: Math.random() < 0.5 ? 'Female' : 'Male', rooms_played: '1 room', team_photo: true, marketing: Math.random() < 0.6, instagram: Math.random() < 0.3 ? `@load_guest_${n}` : '' },
    ...(kids ? { withMinors: true, guardianPresent: true, minors: Array.from({ length: kids }, (_, i) => ({ first_name: `Kid${i}`, last_name: signer.last_name })) } : {}),
  };
  const s = await req('api: SIGN WAIVER', 'POST', '/api/public/sign', { body });
  if (s.ok && s.data?.game) {
    gamePlayers.set(s.data.game.id, (gamePlayers.get(s.data.game.id) || 0) + 1 + kids);
    if (!s.data.game.teamName && Math.random() < 0.6) await req('api: team name', 'POST', '/api/public/team-name', { body: { token: s.data.game.teamToken, teamName: `Load Team ${s.data.game.id}` } });
  }
  guestsDone++;
}

async function login() {
  const cookie = { value: '' };
  const r = await req('admin: log in', 'POST', '/api/admin/login', { body: { username: USER, password: PASS }, cookie });
  if (!r.ok) throw new Error(`Couldn't log in as ${USER}: ${r.data?.error || r.status}`);
  return cookie;
}

async function staffMember(i, photo, done) {
  const cookie = await login();
  const handled = new Set();
  let tick = 0;
  while (!done()) {
    tick++;
    const q = await req('admin: queue', 'GET', '/api/admin/queue', { cookie });
    if (tick % 4 === 0) await req('admin: overdue count', 'GET', '/api/admin/queue-count', { cookie });
    if (tick % 6 === i) await req('admin: today', 'GET', '/api/admin/today', { cookie });
    // Take a game whose group has (mostly) signed: photos, then Complete.
    const games = (q.data?.games || []).filter((g) => g.players >= 3 && !handled.has(g.id) && (g.id % STAFF) === (i % STAFF));
    const g = games[0];
    if (g) {
      handled.add(g.id);
      await req('admin: open game', 'GET', `/api/admin/games/${g.id}`, { cookie });
      for (let p = 0; p < PHOTOS; p++) {
        const up = await req('admin: UPLOAD PHOTO', 'POST', `/api/admin/games/${g.id}/photos`, { body: { dataUrl: photo }, cookie });
        if (up.ok && up.data?.id) await req('admin: photo thumbnail (with border)', 'GET', `/api/admin/photos/${up.data.id}/image?border=1&size=thumb`, { cookie, raw: true });
      }
      await req('admin: COMPLETE GAME', 'PUT', `/api/admin/games/${g.id}`, { body: { status: 'completed', escaped: Math.random() < 0.7, escape_seconds: 2700 + Math.floor(Math.random() * 900), clues: 2 }, cookie });
    }
    await sleep(4000);
  }
}

async function tv(done) {
  while (!done()) { await req('lobby TV: leaderboard', 'GET', '/api/public/leaderboard'); await sleep(15_000); }
}

async function owner(done) {
  const cookie = await login();
  await req('owner: marketing page', 'GET', '/api/admin/marketing', { cookie });
  while (!done()) { await req('owner: STATS (all time)', 'GET', '/api/admin/stats?from=2000-01-01&to=2099-12-31', { cookie }); await sleep(45_000); }
}

const server = { rss: 0, heap: 0, loopP99: 0, loopMax: 0, samples: [] };
async function sampler(done) {
  const cookie = await login();
  while (!done()) {
    const r = await req('(metrics)', 'GET', '/api/admin/metrics?reset=1', { cookie });
    if (r.ok) {
      const m = r.data;
      server.rss = Math.max(server.rss, m.memoryMB.rss); server.heap = Math.max(server.heap, m.memoryMB.heap);
      server.loopP99 = Math.max(server.loopP99, m.eventLoopMs.p99); server.loopMax = Math.max(server.loopMax, m.eventLoopMs.max);
      server.samples.push({ t: Math.round(performance.now() / 1000), rss: m.memoryMB.rss, loopMax: m.eventLoopMs.max });
    }
    await sleep(3000);
  }
}

// ---------- run ----------
const pct = (arr, p) => { if (!arr.length) return 0; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };

async function main() {
  const h = await fetch(`${TARGET}/api/public/config`).then((r) => r.json()).catch(() => null);
  if (!h) throw new Error(`Can't reach ${TARGET}`);
  if (!h.testMode && args.force !== 'true') throw new Error(`${TARGET} is not in test mode. Run this only against a test copy (TEST_MODE=1).`);
  const rooms = h.rooms.map((r) => r.id);
  const date = h.today;
  const slots = {};
  for (const r of rooms) slots[r] = (await (await fetch(`${TARGET}/api/public/slots?room=${r}&date=${date}&all=1`)).json()).slots?.map((s) => s.time || s) || [];
  // Groups of 4-8 per game, spread over the rooms and their times, each group arriving within ~4 minutes.
  const plans = [];
  const signature = signaturePng();
  let gi = 0;
  while (plans.length < GUESTS) {
    const room = rooms[gi % rooms.length];
    const times = slots[room].length ? slots[room] : ['12:00'];
    const time = times[Math.floor(gi / rooms.length) % times.length];
    const size = 4 + Math.floor(Math.random() * 5);
    const groupStart = Math.random() * Math.max(0, MINUTES * 60_000 - 240_000);
    for (let k = 0; k < size && plans.length < GUESTS; k++) plans.push({ room, date, time, signature, arriveAt: groupStart + Math.random() * Math.min(240_000, MINUTES * 60_000) });
    gi++;
  }
  console.log(`Target ${TARGET} (test mode). ${GUESTS} guests in ${gi} groups over ${MINUTES} min, ${STAFF} staff, ${PHOTOS} photos/game, ${TVS} TVs.`);
  console.log('Making a test photo...');
  const photo = await teamPhoto();
  console.log(`Photo upload size: ${(photo.length / 1e6).toFixed(1)} MB. Go!`);
  const started = performance.now();
  const guestsFinished = () => guestsDone >= GUESTS;
  let staffDone = false;
  const progress = setInterval(() => process.stdout.write(`\r  ${Math.round((performance.now() - started) / 1000)}s: ${guestsDone}/${GUESTS} guests signed`), 2000);
  const guestRuns = plans.map((p, n) => guest(n, p));
  const others = [
    ...Array.from({ length: STAFF }, (_, i) => staffMember(i, photo, () => staffDone)),
    ...Array.from({ length: TVS }, () => tv(() => staffDone)),
    owner(() => staffDone),
    sampler(() => staffDone),
  ];
  await Promise.all(guestRuns);
  // Give staff time to finish the last games.
  const until = performance.now() + 30_000;
  while (performance.now() < until) await sleep(1000);
  staffDone = true;
  await Promise.allSettled(others);
  clearInterval(progress);
  const secs = (performance.now() - started) / 1000;

  // ---------- report ----------
  const rows = [...stats.entries()].filter(([k]) => k !== '(metrics)').sort((a, b) => a[0].localeCompare(b[0]));
  const totalReq = rows.reduce((n, [, s]) => n + s.times.length, 0);
  const totalErr = rows.reduce((n, [, s]) => n + s.errors, 0);
  const blocked = rows.reduce((n, [, s]) => n + (s.statuses[429] || 0), 0);
  console.log(`\n\nFinished in ${secs.toFixed(0)}s: ${totalReq} requests, ${totalErr} errors${blocked ? ` (${blocked} blocked by rate limits)` : ''}.\n`);
  const pad = (v, n) => String(v).padStart(n);
  console.log(`${'what'.padEnd(38)}${pad('count', 7)}${pad('errors', 8)}${pad('p50 ms', 9)}${pad('p95 ms', 9)}${pad('max ms', 9)}`);
  for (const [k, s] of rows) {
    console.log(`${k.padEnd(38)}${pad(s.times.length, 7)}${pad(s.errors || '', 8)}${pad(Math.round(pct(s.times, 50)), 9)}${pad(Math.round(pct(s.times, 95)), 9)}${pad(Math.round(Math.max(...s.times)), 9)}`);
  }
  console.log(`\nServer: memory peak ${server.rss} MB (heap ${server.heap} MB); longest wait for the server ${server.loopMax} ms (p99 ${server.loopP99} ms).`);
  if (errorSamples.length) console.log(`\nSample errors:\n  ${errorSamples.join('\n  ')}`);

  const sign = stats.get('api: SIGN WAIVER');
  const checks = [
    ['Every waiver went through', sign && sign.errors === 0 && sign.times.length === GUESTS],
    ['No requests blocked or failed', totalErr === 0],
    ['Signing a waiver p95 under 1.5 s', sign && pct(sign.times, 95) < 1500],
    ['Pages and lookups p95 under 0.5 s', rows.filter(([k]) => k.startsWith('api: ') && k !== 'api: SIGN WAIVER').every(([, s]) => pct(s.times, 95) < 500)],
    ['Server never froze more than 1 s', server.loopMax < 1000],
    ['Memory stayed under 600 MB (1 GB server)', server.rss < 600],
  ];
  console.log('\nVerdict:');
  for (const [label, ok] of checks) console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (args.json) fs.writeFileSync(args.json, JSON.stringify({ args, secs, server, endpoints: Object.fromEntries(rows.map(([k, s]) => [k, { n: s.times.length, errors: s.errors, statuses: s.statuses, p50: pct(s.times, 50), p95: pct(s.times, 95), max: Math.max(...s.times) }])), checks }, null, 2));
  process.exitCode = checks.every(([, ok]) => ok) ? 0 : 1;
}

main().catch((err) => { console.error(`\n${err.message}`); process.exit(2); });
