import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import sharp from 'sharp';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'waiver-photos-'));
process.env.DATA_DIR = dir;
process.env.ADMIN_PASSWORD = 'test-password-123';

const { seed } = await import('../src/seed.js');
const { get, run } = await import('../src/db.js');
const { saveSettings, getSettings } = await import('../src/settings.js');
const P = await import('../src/lib/photos.js');
const { resultsRecipients, sendResults, buildResultsEmail } = await import('../src/services/results.js');
const { upsertAdult, upsertMinor } = await import('../src/services/customers.js');
const { findOrCreateGame, addPlayer, GAME_LIST_SQL } = await import('../src/services/games.js');

// Pretend SMTP server that records messages.
const received = [];
let server;
before(async () => {
  seed();
  server = net.createServer((sock) => {
    let data = false, buf = '';
    const say = (s) => sock.write(`${s}\r\n`);
    say('220 test');
    sock.on('data', (c) => {
      buf += c;
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (data) { if (line === '.') { data = false; say('250 ok'); } else received.at(-1).body += `${line}\n`; continue; }
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === 'MAIL') { received.push({ from: line, to: [], body: '' }); say('250 ok'); }
        else if (cmd === 'RCPT') { received.at(-1).to.push(line); say('250 ok'); }
        else if (cmd === 'DATA') { data = true; say('354 go'); }
        else if (cmd === 'QUIT') { say('221 bye'); sock.end(); }
        else say('250 ok');
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  saveSettings({ email: { smtpHost: '127.0.0.1', smtpPort: server.address().port, fromAddress: 'waivers@example.com' } });
});
after(() => server.close());

const jpeg = (w, h, color = '#55aa77') => sharp({ create: { width: w, height: h, channels: 3, background: color } }).jpeg().toBuffer();
let game, gameRow;

test('uploads are resized to 2400px max and kept as JPEG', async () => {
  const room = get('SELECT id FROM rooms ORDER BY sort LIMIT 1');
  game = findOrCreateGame(room.id, '2026-12-01', '15:30');
  const saved = await P.saveOriginal(game.id, await jpeg(4000, 3000));
  assert.equal(saved.width, 2400);
  assert.equal(saved.height, 1800);
  assert.ok(fs.existsSync(path.join(dir, saved.file)));
  run('INSERT INTO photos (game_id, file, width, height, use_border, selected) VALUES (?, ?, ?, ?, 1, 1)', game.id, saved.file, saved.width, saved.height);
  await assert.rejects(P.saveOriginal(game.id, Buffer.from('not an image')), /couldn't be read/);
});

test('border rendering keeps the photo size and re-renders when the team result changes', async () => {
  run(`UPDATE games SET team_name = 'The Owls', escaped = 1, escape_seconds = 3001 WHERE id = ?`, game.id);
  gameRow = get(`${GAME_LIST_SQL} WHERE g.id = ?`, game.id);
  const photo = get('SELECT * FROM photos WHERE game_id = ?', game.id);
  const f1 = await P.framedFile(photo, gameRow);
  const meta = await sharp(path.join(dir, f1)).metadata();
  assert.equal(meta.width, 2400);
  assert.equal(meta.height, 1800);
  const k1 = P.overlayKey(gameRow);
  run('UPDATE games SET escape_seconds = 3100 WHERE id = ?', game.id);
  const changed = get(`${GAME_LIST_SQL} WHERE g.id = ?`, game.id);
  assert.notEqual(P.overlayKey(changed), k1);
  const f2 = await P.framedFile(photo, changed);
  assert.notEqual(f2, f1);
  assert.ok(!fs.existsSync(path.join(dir, f1)), 'old render removed');
  const t = await P.thumbFile(photo, changed, true);
  assert.equal((await sharp(path.join(dir, t)).metadata()).width, 480);
  gameRow = changed;
});

test('no-border style and frame style render too', async () => {
  const photo = get('SELECT * FROM photos WHERE game_id = ?', game.id);
  const buf = await sharp(path.join(dir, photo.file)).toBuffer();
  saveSettings({ overlay: { style: 'none' } });
  assert.equal((await sharp(await P.renderOverlay(buf, P.overlayData(gameRow))).metadata()).width, 2400);
  const frame = await sharp({ create: { width: 800, height: 600, channels: 4, background: { r: 200, g: 0, b: 0, alpha: 1 } } }).png().toBuffer();
  fs.mkdirSync(path.join(dir, 'uploads'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'uploads', 'frame.png'), frame);
  saveSettings({ overlay: { style: 'frame', frameImage: 'uploads/frame.png', frameText: true } });
  const framed = await sharp(await P.renderOverlay(buf, P.overlayData(gameRow))).metadata();
  assert.equal(framed.width, 2400);
  saveSettings({ overlay: { style: 'banner', frameImage: null } });
});

test('recipients: adults who want the photo, parents of minors, no duplicates', () => {
  const pat = upsertAdult({ first_name: 'Pat', last_name: 'Smith', email: 'pat@example.com', photo_opt_in: 1 });
  const sam = upsertAdult({ first_name: 'Sam', last_name: 'Smith', email: 'PAT@example.com', photo_opt_in: 1 }); // shares Pat's email
  const lee = upsertAdult({ first_name: 'Lee', last_name: 'Park', email: 'lee@example.com', photo_opt_in: 0 }); // said no
  const mom = upsertAdult({ first_name: 'Ana', last_name: 'Ruiz', email: 'ana@example.com', photo_opt_in: 1 }); // not playing
  const kid = upsertMinor(mom, { first_name: 'Kid', last_name: 'Ruiz' });
  for (const id of [pat, sam, lee, kid]) addPlayer(game.id, id);
  const r = resultsRecipients(game.id);
  assert.deepEqual(r.map((x) => x.email.toLowerCase()).sort(), ['ana@example.com', 'pat@example.com']);
  assert.equal(r.find((x) => x.email === 'ana@example.com').reason, 'parent');
});

test('results email has the result message, photos inline + attached, and review links', async () => {
  // "links" mode: review buttons straight in the email.
  saveSettings({ results: { reviewMode: 'links', reviewLinks: { google: 'https://g.page/r/example', tripadvisor: '', yelp: '', facebook: '' } } });
  const built = buildResultsEmail(gameRow, ['photo1@waiver'], { firstName: 'Pat' });
  assert.match(built.subject, /Your team photo from/);
  assert.match(built.html, /Congratulations, The Owls!/);
  assert.match(built.html, /cid:photo1@waiver/);
  assert.match(built.html, /g\.page\/r\/example/);
  // "rating" mode (the default): 5 stars that lead to the rate page; the review buttons come after a good rating.
  saveSettings({ results: { reviewMode: 'rating' } });
  const starred = buildResultsEmail(gameRow, [], { firstName: 'Pat' }, undefined, { rating: [1, 2, 3, 4, 5].map((n) => `https://x.example.com/r/tok?s=${n}`) });
  assert.match(starred.html, /How was your game\?/);
  assert.match(starred.html, /\/r\/tok\?s=5/);
  assert.doesNotMatch(starred.html, /g\.page\/r\/example/);
  const r = await sendResults(game.id);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.sent, 2);
  assert.equal(r.photos, 1);
  assert.equal(received.length, 2);
  assert.match(received[0].body, /Content-Type: image\/jpeg/);
  assert.match(received[0].body, /Content-ID: <photo1@waiver>/);
  assert.ok(get('SELECT results_sent_at FROM games WHERE id = ?', game.id).results_sent_at);
  assert.equal(get('SELECT COUNT(*) AS n FROM ratings WHERE game_id = ?', game.id).n, 2); // a rating link for each of them
  assert.ok(get('SELECT review_requested_at FROM games WHERE id = ?', game.id).review_requested_at);
});

test('automatic send waits for photos', async () => {
  const room = get('SELECT id FROM rooms ORDER BY sort LIMIT 1');
  const g2 = findOrCreateGame(room.id, '2026-12-02', '15:30');
  addPlayer(g2.id, get(`SELECT id FROM customers WHERE first_name = 'Pat'`).id);
  const r = await sendResults(g2.id, { onlyIfPhotos: true });
  assert.equal(r.ok, false);
  assert.match(r.reason, /No photos/);
  assert.equal(getSettings().results.autoSendOnComplete, true);
});
