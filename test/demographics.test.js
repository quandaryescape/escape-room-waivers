// Stats: age groups, gender, and which kinds of groups escape.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'waiver-demo-'));
process.env.ADMIN_PASSWORD = 'test-password-123';

const { seed } = await import('../src/seed.js');
const { run, get, all } = await import('../src/db.js');
const D = await import('../src/services/demographics.js');
const { statsReport } = await import('../src/services/stats.js');

let rooms;
before(() => {
  seed();
  rooms = all('SELECT id FROM rooms ORDER BY id').map((r) => r.id);
});

let n = 0;
function person({ birth = null, gender = null, minor = 0, exp = null, prior = 0 } = {}) {
  n++;
  return Number(run(
    `INSERT INTO customers (first_name, last_name, email, birthdate, gender, is_minor, rooms_played, prior_games, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'waiver')`,
    `P${n}`, 'Test', minor ? null : `p${n}@example.com`, birth, gender, minor, exp, prior,
  ).lastInsertRowid);
}
function game(room, date, time, escaped, people, secs = 2900) {
  const id = Number(run(`INSERT INTO games (room_id, date, time, status, escaped, escape_seconds) VALUES (?, ?, ?, 'completed', ?, ?)`,
    room, date, time, escaped ? 1 : 0, escaped ? secs : null).lastInsertRowid);
  for (const cid of people) run('INSERT INTO game_players (game_id, customer_id) VALUES (?, ?)', id, cid);
  return id;
}

test('helpers: age groups, gender labels, experience levels', () => {
  assert.equal(D.ageGroup(9), 'Under 13');
  assert.equal(D.ageGroup(17), '13-17');
  assert.equal(D.ageGroup(18), '18-24');
  assert.equal(D.ageGroup(34), '25-34');
  assert.equal(D.ageGroup(70), '55+');
  assert.equal(D.ageGroup(null), null);
  assert.equal(D.ageGroup(-3), null);
  assert.equal(D.genderLabel('female'), 'Female');
  assert.equal(D.genderLabel('M'), 'Male');
  assert.equal(D.genderLabel('Prefer not to say'), 'Not answered');
  assert.equal(D.genderLabel(null), 'Not answered');
  assert.equal(D.genderLabel('non-binary'), 'Non-binary');
  assert.equal(D.experienceLevel('This is my first time'), 0);
  assert.equal(D.experienceLevel('2 - 5 rooms'), 2);
  assert.equal(D.experienceLevel('26+ rooms'), 5);
  assert.equal(D.experienceLevel('0'), 0);
  assert.equal(D.experienceLevel(''), null);
});

test('groups: team size, kids, gender mix, experience, been here before, compared with the rooms', () => {
  const [a, b] = rooms;
  // Room A: 6 games. Experienced all-adult teams of 4 escape; first-timer families don't.
  for (let i = 0; i < 3; i++) {
    game(a, '2026-11-0' + (i + 1), '18:00', true, [
      person({ birth: '1990-01-01', gender: 'Female', exp: '6 - 10 rooms' }),
      person({ birth: '1991-01-01', gender: 'Male', exp: '2 - 5 rooms' }),
      person({ birth: '1992-01-01', gender: 'Female' }),
      person({ birth: '1993-01-01', gender: 'Male' }),
    ]);
    game(a, '2026-11-0' + (i + 1), '20:00', false, [
      person({ birth: '1980-05-05', gender: 'Female', exp: 'This is my first time' }),
      person({ birth: '2015-05-05', gender: 'Male', minor: 1 }),
      person({ minor: 1 }),
    ]);
  }
  // Room B: 5 games by all-women teams of 2, 4 escaped.
  const regular = person({ birth: '1999-03-03', gender: 'female', exp: '11 - 25 rooms', prior: 2 });
  for (let i = 0; i < 5; i++) game(b, '2026-11-1' + i, '19:00', i < 4, [regular, person({ birth: '2000-01-01', gender: 'Female' })]);
  // Hidden test game: left out.
  run(`UPDATE games SET leaderboard_hidden = 1 WHERE id = ?`, game(b, '2026-11-20', '10:00', false, [person(), person()]));

  const d = D.gameDemographics('2026-11-01', '2026-11-30');
  assert.equal(d.games, 11);

  const size = Object.fromEntries(d.groups.teamSize.map((r) => [r.label, r]));
  assert.equal(size['4'].games, 3);
  assert.equal(size['4'].rate, 100);
  assert.equal(size['3'].rate, 0);
  assert.equal(size['2'].rate, 80);
  assert.equal(size['3'].vsRooms, -50);  // room A escapes 50% overall
  assert.equal(size['2'].vsRooms, 0);    // room B's only games
  assert.equal(size['3'].small, true);   // under 5 games

  const kids = Object.fromEntries(d.groups.kids.map((r) => [r.label, r]));
  assert.equal(kids['With under-18s'].games, 3);
  assert.equal(kids['Adults only'].games, 8);

  const mix = Object.fromEntries(d.groups.genderMix.map((r) => [r.label, r]));
  assert.equal(mix['Even mix'].games, 6); // 2 women + 2 men, and the families (1 woman + 1 boy known)
  assert.equal(mix['All women'].games, 5);
  assert.equal(mix['Not enough answers'], undefined);

  const exp = Object.fromEntries(d.groups.experience.map((r) => [r.label, r]));
  assert.equal(exp['Someone has played 6+'].games, 8);
  assert.equal(exp['All first-timers'].games, 3);

  const here = Object.fromEntries(d.groups.hereBefore.map((r) => [r.label, r]));
  assert.equal(here['Some had been here'].games, 5); // the regular has prior games
  assert.equal(here['Nobody had been here'].games, 6);

  // Per player: ages on the day of the game.
  const age = Object.fromEntries(d.byPlayer.age.map((r) => [r.label, r]));
  assert.equal(age['Under 13'].players, 3);              // born 2015
  assert.equal(age['Under 18 (age not given)'].players, 3);
  assert.equal(age['25-34'].games, 3 * 2 + 5 + 5);       // the 1992-93 adults (34, 33; 1990-91 are 35+), the regular (27), her friends (26)
  const gender = Object.fromEntries(d.byPlayer.gender.map((r) => [r.label, r]));
  assert.equal(gender.Female.rate, Math.round((3 * 2 + 4 * 2) / (3 * 2 + 3 + 5 * 2) * 100));

  // Standouts need 5+ games.
  assert.ok(d.best.every((r) => r.games >= 5));
  assert.ok(d.worst.every((r) => r.games >= 5));
  assert.ok(!d.best.some((r) => r.name === 'Teams of 4')); // only 3 games

  // In the stats report.
  assert.equal(statsReport({ from: '2026-11-01', to: '2026-11-30' }).demographics.games, 11);
  assert.equal(statsReport({ from: '2020-01-01', to: '2020-01-31' }).demographics, null);
});

test('imported history: age group, gender and age x gender escape rates', () => {
  const add = (birth, gender, games, escapes, last = '2024-06-01', exp = null) => run(
    `INSERT INTO customers (first_name, last_name, email, birthdate, gender, prior_games, prior_escapes, prior_last_game, rooms_played, source)
     VALUES ('I', 'Mp', ?, ?, ?, ?, ?, ?, ?, 'egg-import')`, `imp${++n}@example.com`, birth, gender, games, escapes, last, exp);
  for (let i = 0; i < 25; i++) add('1995-01-01', 'female', 2, 2, '2024-06-01', '2 - 5 rooms'); // 29 at last visit
  for (let i = 0; i < 25; i++) add('1995-01-01', 'male', 2, 1);
  for (let i = 0; i < 4; i++) add('2010-01-01', 'male', 1, 0);                               // 14
  add(null, 'unknown', 3, 3);

  const d = statsReport().imported.demographics;
  const age = Object.fromEntries(d.age.map((r) => [r.label, r]));
  assert.equal(age['25-34'].players, 50 + 0 + 1); // + the regular from the first test (prior games 2, born 1999 -> 27 today)
  assert.equal(age['13-17'].rate, 0);
  assert.equal(age['13-17'].small, true);
  assert.equal(age['Not answered'].players, 1);
  const row = d.ageGender.find((r) => r.label === '25-34');
  assert.equal(row.male.rate, 50);
  assert.ok(row.female.rate > 95);
  assert.equal(d.age[0].label, '13-17'); // age order, not size order
  const exp = d.experience.find((r) => r.label === '2 - 5 rooms');
  assert.equal(exp.players, 25);
  assert.equal(exp.rate, 100);
});
