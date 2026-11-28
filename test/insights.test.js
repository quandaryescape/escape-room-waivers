// Heads-up tidbits for game masters.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'waiver-ins-'));
process.env.ADMIN_PASSWORD = 'test-password-123';

const { seed } = await import('../src/seed.js');
const { get, run, all } = await import('../src/db.js');
const I = await import('../src/services/insights.js');
const { queueData } = await import('../src/services/queue.js');
const { todayYmd, addDays } = await import('../src/lib/time.js');

let room, game, today;
before(() => {
  seed();
  today = todayYmd();
  room = get(`SELECT * FROM rooms WHERE name = 'Haunted Mansion'`);
});

const person = (first, extra = {}) => Number(run(`INSERT INTO customers (first_name, last_name, email, birthdate, rooms_played, notes, prior_games, prior_escapes, prior_last_game, is_minor)
  VALUES (?, 'Test', ?, ?, ?, ?, ?, ?, ?, ?)`, first, extra.email ?? `${first.toLowerCase()}@example.com`, extra.birthdate ?? null, extra.rooms_played ?? null,
extra.notes ?? '', extra.prior_games ?? 0, extra.prior_escapes ?? 0, extra.prior_last_game ?? null, extra.is_minor ?? 0).lastInsertRowid);

test('relative dates and birthdays (including across New Year and Feb 29)', () => {
  assert.equal(I.ago('2026-11-20', '2026-11-27'), '7 days ago');
  assert.equal(I.ago('2026-09-27', '2026-11-27'), '2 months ago');
  assert.equal(I.ago('2024-11-27', '2026-11-27'), '2 years ago');
  assert.equal(I.ago('2026-11-26', '2026-11-27'), 'yesterday');
  assert.equal(I.birthdayOffset('1990-11-30', '2026-11-27'), 3);
  assert.equal(I.birthdayOffset('1990-11-25', '2026-11-27'), -2);
  assert.equal(I.birthdayOffset('1990-01-02', '2026-12-30'), 3);
  assert.equal(I.birthdayOffset('2000-02-29', '2027-02-27'), 1); // Feb 28 in a non-leap year
  assert.equal(I.birthdayOffset(null, '2026-11-27'), null);
});

test('a mixed group: returning, already played this room, first-timer, birthday, note, kid, booker', () => {
  const pat = person('Pat', { birthdate: addDays(today, 3).replace(/^\d{4}/, '1990'), notes: 'Imported: from EGG\nVIP, loves hard puzzles' });
  const sam = person('Sam', { rooms_played: 'This is my first time' });
  const jo = person('Jo', { rooms_played: '26+ rooms', prior_games: 2, prior_escapes: 1, prior_last_game: addDays(today, -400) });
  run(`INSERT INTO past_rooms (customer_id, room_id, result) VALUES (?, ?, 'escaped')`, jo, room.id); // imported: escaped this room
  const kid = person('Kid', { email: '', birthdate: addDays(today, -365 * 9 - 10), is_minor: 1 });
  const bo = person('Bo', { prior_games: 3, prior_escapes: 3, prior_last_game: addDays(today, -40) });

  // Pat's earlier game here: escaped Haunted Mansion ~2 months ago in 48:12 (the only one on the board, so #1).
  const before = Number(run(`INSERT INTO games (room_id, date, time, status, escaped, escape_seconds, clues) VALUES (?, ?, '15:30', 'completed', 1, 2892, 0)`, room.id, addDays(today, -61)).lastInsertRowid);
  run('INSERT INTO game_players (game_id, customer_id) VALUES (?, ?)', before, pat);

  game = Number(run(`INSERT INTO games (room_id, date, time) VALUES (?, ?, '19:00')`, room.id, today).lastInsertRowid);
  for (const c of [pat, sam, jo, kid]) run('INSERT INTO game_players (game_id, customer_id) VALUES (?, ?)', game, c);
  run(`INSERT INTO bookings (source, ext_key, room_id, date, time, customer_name, customer_email, players, game_id, token) VALUES ('resova', 'B1', ?, ?, '19:00', 'Bo Test', 'BO@example.com', 5, ?, 'tok1')`, room.id, today, game);
  const version = get('SELECT id FROM waiver_versions LIMIT 1').id;
  run(`INSERT INTO signatures (uid, customer_id, game_id, waiver_version_id, signer, answers, signature_png, signed_at)
       VALUES ('u1', ?, ?, ?, '{}', ?, ?, ?)`, sam, game, version, JSON.stringify([{ key: 'reason', label: 'Reason for visit', value: 'Birthday' }]), Buffer.from('x'), new Date().toISOString());

  const g = get('SELECT g.*, r.name AS room_name FROM games g JOIN rooms r ON r.id = g.room_id WHERE g.id = ?', game);
  const ins = I.gameInsights(g);
  const texts = ins.tidbits.map((t) => t.text);

  // Already played this room comes first.
  assert.equal(ins.tidbits[0].tone, 'warn');
  assert.ok(texts.some((t) => /^Jo has played Haunted Mansion before \(escaped\)$/.test(t)), texts.join(' | '));
  assert.ok(texts.some((t) => /^Pat has played Haunted Mansion before \(escaped, 2 months ago\)$/.test(t)));
  assert.ok(texts.some((t) => /^Pat's birthday is in 3 days \(\w{3}\) \(turning \d+\)$/.test(t)));
  assert.ok(texts.some((t) => t === 'Note on Pat: VIP, loves hard puzzles')); // the import line is left out
  assert.ok(texts.some((t) => t === "Sam's first escape room ever"));
  assert.ok(texts.some((t) => /^Pat: 2nd visit, last here 2 months ago \(escaped Haunted Mansion in 48:12\)$/.test(t)));
  assert.ok(texts.some((t) => /^Pat is #1 on the Haunted Mansion leaderboard \(48:12\)$/.test(t)));
  assert.ok(texts.some((t) => /^Jo: 3rd visit, last here (a year|1 year|\d+ months?) ago\. Escaped 1 of 2/.test(t)));
  assert.ok(texts.some((t) => t === 'Jo has played 26+ escape rooms'));
  assert.ok(texts.some((t) => t === 'Here for: Birthday'));
  assert.ok(texts.some((t) => /^1 kid in the group \(age 9\)$/.test(t)));
  // The booker, matched by the booking's email (case doesn't matter), hasn't signed yet.
  const booker = ins.people.find((p) => p.booker);
  assert.equal(booker.name, 'Bo Test');
  assert.equal(booker.notSigned, true);
  assert.ok(texts.some((t) => /^Bo: 4th visit, last here 6 weeks ago\. Escaped 3 of 3/.test(t)));
  assert.equal(ins.summary, '2 of 4 have been here before'); // Pat and Jo (Bo hasn't signed)

  // On each person's own line, their name is dropped.
  const patFacts = ins.people.find((p) => p.name === 'Pat Test').facts.map((f) => f.text);
  assert.ok(patFacts.some((t) => /^Birthday is in 3 days/.test(t)));
  assert.ok(patFacts.some((t) => /^2nd visit/.test(t)));
  assert.ok(ins.people.find((p) => p.name === 'Kid Test').facts.some((f) => f.text === 'Age 9'));
});

test('a later game doesn\'t count itself; the queue carries the tidbits', () => {
  const q = queueData(today);
  const row = q.games.find((x) => x.id === game);
  assert.ok(row.insights.length >= 5);
  assert.equal(row.insights[0].tone, 'warn');
  // Nothing about a group nobody knows.
  const empty = Number(run(`INSERT INTO games (room_id, date, time) VALUES (?, ?, '10:15')`, room.id, today).lastInsertRowid);
  assert.deepEqual(queueData(today).games.find((x) => x.id === empty).insights, []);
});
