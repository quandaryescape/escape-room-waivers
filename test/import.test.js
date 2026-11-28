import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'waiver-import-'));
process.env.ADMIN_PASSWORD = 'test-password-123';

const { seed } = await import('../src/seed.js');
const { get, all } = await import('../src/db.js');
const I = await import('../src/services/importer.js');
const { upsertAdult, lookupReturning } = await import('../src/services/customers.js');

before(() => seed());

const CSV = '﻿' + [
  'First Name,Last Name,Email,Phone,Birthday,Gender,Marketing Opt In,Date Created,Games Played',
  'Pat,Smith,PAT@example.com,312-555-0100,04/09/1990,F,Yes,2023-05-01 14:22:00,4',
  '"Mary Ann","O\'Brien, Jr.",mary@example.com,,1985-12-31,female,no,11/2/2024,1',
  'Lee,Park,not-an-email,,,,,,',
  'Kid,NoEmail,,,,,,,',
  'Pat,Smith,pat@example.com,,,,,,',
  '"Multi',
  'line",Name,multi@example.com,,,,1,,',
].join('\r\n');

test('CSV parsing: BOM, quotes, commas and newlines inside quotes', () => {
  const { headers, rows } = I.parseCsv(CSV);
  assert.equal(headers[0], 'First Name');
  assert.equal(rows.length, 6);
  assert.equal(rows[1][1], "O'Brien, Jr.");
  assert.equal(rows[5][0], 'Multi\nline');
  const semi = I.parseCsv('a;b;c\n1;"x;y";3');
  assert.deepEqual(semi.rows[0], ['1', 'x;y', '3']);
});

test('columns are matched by their names', () => {
  const { headers } = I.parseCsv(CSV);
  assert.deepEqual(I.suggestMapping(headers), ['first_name', 'last_name', 'email', 'phone', 'birthdate', 'gender', 'marketing_opt_in', 'created_at', 'prior_games']);
  assert.deepEqual(I.suggestMapping(['Name', 'E-mail Address', 'Zip Code']), ['full_name', 'email', 'postal_code']);
});

test('dates in common formats', () => {
  assert.equal(I.parseDate('04/09/1990'), '1990-04-09');
  assert.equal(I.parseDate('2023-05-01 14:22:00'), '2023-05-01');
  assert.equal(I.parseDate('11/2/24'), '2024-11-02');
  assert.equal(I.parseDate('Nov 25, 2026'), '2026-11-25');
  assert.equal(I.parseDate('garbage'), null);
  assert.equal(I.parseDate('13/45/2020'), null);
});

test('preview counts what will happen', () => {
  upsertAdult({ first_name: 'Pat', last_name: 'Smith', email: 'pat@example.com', phone: '', marketing_opt_in: 0 });
  const p = I.previewImport(CSV);
  assert.equal(p.stats.rows, 6);
  assert.equal(p.stats.withEmail, 4);
  assert.equal(p.stats.withoutEmail, 2); // Lee's email is invalid, Kid has none
  assert.equal(p.stats.existing, 2); // Pat twice
  assert.equal(p.stats.dupInFile, 1);
});

test('import merges into existing customers (fills blanks only) and adds new ones', () => {
  const { headers } = I.parseCsv(CSV);
  const r = I.runImport(CSV, I.suggestMapping(headers));
  assert.deepEqual(r, { created: 2, updated: 1, unchanged: 1, skippedNoEmail: 2, skippedNoName: 0, withHistory: 2 });
  const pat = all(`SELECT * FROM customers WHERE email = 'pat@example.com'`);
  assert.equal(pat.length, 1);
  assert.equal(pat[0].phone, '312-555-0100');
  assert.equal(pat[0].birthdate, '1990-04-09');
  assert.equal(pat[0].gender, 'Female');
  assert.equal(pat[0].marketing_opt_in, 1);
  assert.equal(pat[0].prior_games, 4);
  assert.equal(pat[0].created_at.slice(0, 10), '2023-05-01');
  const mary = get(`SELECT * FROM customers WHERE email = 'mary@example.com'`);
  assert.equal(mary.last_name, "O'Brien, Jr.");
  assert.equal(mary.source, 'egg-import');
  assert.equal(mary.marketing_opt_in, 0);
  assert.equal(mary.photo_opt_in, 1);
});

test('importing the same file again changes nothing', () => {
  const { headers } = I.parseCsv(CSV);
  const r = I.runImport(CSV, I.suggestMapping(headers));
  assert.equal(r.created, 0);
  assert.equal(r.updated, 0);
  assert.equal(all(`SELECT * FROM customers WHERE email = 'pat@example.com'`)[0].prior_games, 4);
});

test('imported customers can use returning check-in', () => {
  const m = lookupReturning('Mary@Example.com', "o'brien, jr.");
  assert.equal(m.length, 1);
  assert.equal(m[0].customer.first_name, 'Mary Ann');
});

test('Escape Games Global export: columns, game history and per-room results', async () => {
  const { achievementsFor } = await import('../src/services/leaderboard.js');
  const { customerStats } = await import('../src/services/customers.js');
  const egg = [
    'first_name,last_name,email,date_of_birth,gender,region,country,phone,phone_emergency,postal_code,referral,rooms_played,marketing_emails,reason,total_attempted,total_escapes,completion_rate,achievement_points,most_recent_game_date,instagram,haunted_mansion,time_warp,mad_lab,the_vault',
    'Ann,Allwin,ann@example.com,0000-00-00,female,IL,US,,312-555-0199,60614,,2 - 5 rooms,Yes,,1,1,1,35,2025-06-01,,played,,,',
    'Bo,Mixed,bo@example.com,1988-02-03,male,,,,,,,0,Not Specified,,2,1,0.5,25,2026-01-17,,played,played,,',
    'Cy,Nope,cy@example.com,0000-00-00,unknown,,,,,,,1 room,No,,1,0,0,0,2024-03-03,,,,played,',
  ].join('\n');
  const { headers } = I.parseCsv(egg);
  const map = I.suggestMapping(headers);
  const at = (h) => map[headers.indexOf(h)];
  assert.equal(at('phone_emergency'), 'emergency_phone');
  assert.equal(at('region'), 'state');
  assert.equal(at('rooms_played'), 'rooms_played');
  assert.equal(at('total_attempted'), 'prior_games');
  assert.equal(at('total_escapes'), 'prior_escapes');
  assert.equal(at('most_recent_game_date'), 'prior_last_game');
  assert.equal(at('completion_rate'), '');
  assert.equal(at('achievement_points'), '');
  assert.match(at('haunted_mansion'), /^room:\d+$/);
  assert.match(at('time_warp'), /^room:\d+$/);
  const p = I.previewImport(egg);
  assert.equal(p.stats.withHistory, 3);
  assert.equal(p.stats.pastGames, 4);
  const r = I.runImport(egg, map);
  assert.equal(r.created, 3);

  const ann = get(`SELECT * FROM customers WHERE email = 'ann@example.com'`);
  assert.equal(ann.birthdate, null);
  assert.equal(ann.emergency_phone, '312-555-0199');
  assert.equal(ann.rooms_played, '2 - 5 rooms');
  assert.equal(ann.prior_games, 1);
  assert.equal(ann.prior_last_game, '2025-06-01');
  assert.equal(get('SELECT result FROM past_rooms WHERE customer_id = ?', ann.id).result, 'escaped'); // 1 of 1 escaped
  assert.ok(achievementsFor(ann.id).earned.some((a) => a.name === 'Escaped Haunted Mansion'));
  assert.deepEqual({ ...customerStats(ann.id), priorPlayed: undefined }, { played: 1, escaped: 1, priorPlayed: undefined });

  const bo = get(`SELECT * FROM customers WHERE email = 'bo@example.com'`);
  assert.equal(bo.rooms_played, null); // "0" = not answered
  assert.equal(bo.marketing_opt_in, 0); // "Not Specified"
  assert.equal(bo.birthdate, '1988-02-03');
  assert.deepEqual(all('SELECT result FROM past_rooms WHERE customer_id = ? ORDER BY room_id', bo.id).map((x) => x.result), ['played', 'played']); // 1 of 2: unknown which

  const cy = get(`SELECT * FROM customers WHERE email = 'cy@example.com'`);
  assert.equal(cy.gender, null); // "unknown"
  assert.equal(get('SELECT result FROM past_rooms WHERE customer_id = ?', cy.id).result, 'failed');
  assert.equal(achievementsFor(cy.id).earned.length, 0);

  // Importing again changes nothing.
  assert.equal(I.runImport(egg, map).updated, 0);
});

test('Stats include the imported history (per player, all time)', async () => {
  const { statsReport } = await import('../src/services/stats.js');
  const h = statsReport().imported;
  assert.ok(h);
  assert.ok(h.players >= 3);
  const lah = h.rooms.find((r) => r.name === 'Haunted Mansion');
  assert.ok(lah.played >= 2);          // Ann (escaped) and Bo (mixed) from the EGG test
  assert.equal(lah.escaped, 1);
  assert.equal(lah.unknown, 1);
  assert.equal(lah.rate, 100);         // of players where it's known
  assert.ok(h.lastVisitYears.some((y) => y.year === '2025'));
});

test('import needs email and name columns matched', () => {
  const { headers } = I.parseCsv(CSV);
  assert.throws(() => I.runImport(CSV, headers.map(() => '')), /Email/);
});
