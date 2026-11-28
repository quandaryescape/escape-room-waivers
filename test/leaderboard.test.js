import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'waiver-lb-'));
process.env.ADMIN_PASSWORD = 'test-password-123';
process.env.BASE_URL = 'https://waiver.example.com';

const { seed } = await import('../src/seed.js');
const { get, run } = await import('../src/db.js');
const { saveSettings } = await import('../src/settings.js');
const LB = await import('../src/services/leaderboard.js');
const GM = await import('../src/services/gamemasters.js');
const { statsReport } = await import('../src/services/stats.js');
const { buildResultsEmail } = await import('../src/services/results.js');
const { upsertAdult } = await import('../src/services/customers.js');
const { findOrCreateGame, addPlayer, GAME_LIST_SQL } = await import('../src/services/games.js');
const { todayYmd, addDays } = await import('../src/lib/time.js');

let rooms, today, pat, sam, camille, vi;
const game = (roomName, date, time, { escaped = 1, secs = 3000, clues = 0, gm = null, players = [], team = '' } = {}) => {
  const g = findOrCreateGame(rooms[roomName], date, time);
  run(`UPDATE games SET status = 'completed', escaped = ?, escape_seconds = ?, clues = ?, gamemaster_id = ?, team_name = ? WHERE id = ?`, escaped, escaped ? secs : null, clues, gm, team, g.id);
  for (const p of players) addPlayer(g.id, p);
  return get('SELECT * FROM games WHERE id = ?', g.id);
};

before(() => {
  seed();
  rooms = Object.fromEntries(get('SELECT json_group_object(name, id) AS j FROM rooms').j && Object.entries(JSON.parse(get('SELECT json_group_object(name, id) AS j FROM rooms').j)));
  today = todayYmd();
  pat = upsertAdult({ first_name: 'Pat', last_name: 'Smith', email: 'pat@example.com' });
  sam = upsertAdult({ first_name: 'Sam', last_name: 'Lee', email: 'sam@example.com', social_opt_out: 1 });
  camille = Number(run(`INSERT INTO gamemasters (name) VALUES ('Camille')`).lastInsertRowid);
  vi = Number(run(`INSERT INTO gamemasters (name) VALUES ('Vi')`).lastInsertRowid);
  const d = addDays(today, -1);
  game('Haunted Mansion', d, '10:15', { secs: 3100, clues: 2, gm: camille, players: [pat], team: 'Owls' });
  game('Haunted Mansion', d, '12:00', { secs: 2900, clues: 4, gm: camille, players: [sam], team: 'Foxes' });
  game('Haunted Mansion', d, '13:45', { secs: 3300, clues: 0, gm: vi, team: 'Bears' });
  game('Haunted Mansion', d, '15:30', { escaped: 0, gm: vi, team: 'Lost' });
  game('The Vault', d, '10:15', { escaped: 0, gm: vi, team: 'Ghosts' });
});

test('leaderboard ranks escaped games by time, and a clue penalty can change the order', () => {
  const top = LB.topTeams(rooms['Haunted Mansion'], 'year');
  assert.deepEqual(top.map((t) => t.team), ['Foxes', 'Owls', 'Bears']);
  saveSettings({ leaderboard: { cluePenaltySeconds: 120 } }); // Foxes 2900+480, Owls 3100+240, Bears 3300
  assert.deepEqual(LB.topTeams(rooms['Haunted Mansion'], 'year').map((t) => t.team), ['Bears', 'Owls', 'Foxes']);
  saveSettings({ leaderboard: { cluePenaltySeconds: 0 } });
});

test('hidden games drop off the board; stats per room', () => {
  const bears = get(`SELECT * FROM games WHERE team_name = 'Bears'`);
  run('UPDATE games SET leaderboard_hidden = 1 WHERE id = ?', bears.id);
  assert.ok(!LB.topTeams(rooms['Haunted Mansion'], 'year').some((t) => t.team === 'Bears'));
  const st = LB.roomStats(rooms['Haunted Mansion'], 'year');
  assert.equal(st.played, 3);
  assert.equal(st.rate, 67);
  run('UPDATE games SET leaderboard_hidden = 0 WHERE id = ?', bears.id);
});

test('rank of a game, and photos are private when someone opted out of social media', () => {
  const owls = get(`${GAME_LIST_SQL} WHERE g.team_name = 'Owls'`);
  assert.deepEqual({ ...LB.gameRank(owls, 'year'), label: undefined, period: undefined }, { position: 2, total: 3, label: undefined, period: undefined });
  const foxes = get(`SELECT id FROM games WHERE team_name = 'Foxes'`);
  assert.equal(LB.photosPublic(foxes.id), false); // Sam opted out
  assert.equal(LB.photosPublic(owls.id), true);
  const token = LB.ensureGameToken(owls.id);
  assert.equal(LB.ensureGameToken(owls.id), token);
  const pub = LB.publicGame(token);
  assert.equal(pub.team, 'Owls');
  assert.equal(pub.rank.position, 2);
});

test('achievements: earned from history, and what a game newly unlocked', () => {
  const a = LB.achievementsFor(pat);
  const keys = a.earned.map((x) => x.key);
  assert.ok(keys.includes('first_escape'));
  assert.ok(keys.includes(`room_${rooms['Haunted Mansion']}`));
  assert.ok(keys.includes('top10'));
  assert.ok(!keys.includes('no_clues'));
  const g2 = game('The Vault', today, '19:00', { secs: 2000, clues: 0, players: [pat], team: 'Owls again' });
  const fresh = LB.newAchievements(pat, g2.id).map((x) => x.key);
  assert.ok(fresh.includes('no_clues'));
  assert.ok(fresh.includes('speed'));
  assert.ok(fresh.includes(`room_${rooms['The Vault']}`));
  assert.ok(!fresh.includes('first_escape'), 'already had it before this game');
});

test('game master tips: their own, else the standard tips; private edit link', () => {
  const owls = get(`${GAME_LIST_SQL} WHERE g.team_name = 'Owls'`);
  assert.match(GM.tipsForGame(owls).heading, /Tips for your next escape/);
  GM.saveTips(camille, 'Great teamwork! Next time, check under the rug.');
  const t = GM.tipsForGame(owls);
  assert.equal(t.heading, 'A note from your game master, Camille');
  assert.match(t.text, /under the rug/);
  const url = GM.gmEditLink(camille);
  assert.match(url, /^https:\/\/waiver\.example\.com\/gm\/[\w-]+$/);
  assert.equal(GM.gmByToken(url.split('/').pop()).name, 'Camille');
  const url2 = GM.gmEditLink(camille, { regenerate: true });
  assert.notEqual(url2, url);
  assert.equal(GM.gmByToken(url.split('/').pop()), undefined, 'old link stops working');
});

test('results email shows rank, game link, achievements and tips', () => {
  const owls = get(`${GAME_LIST_SQL} WHERE g.team_name = 'Owls'`);
  const { html, text } = buildResultsEmail(owls, [], { firstName: 'Pat' }, undefined, {
    gameUrl: 'https://waiver.example.com/g/abc', rank: { position: 2, total: 3, label: 'This year' },
    achievements: [{ icon: '🧠', name: 'No Hints Needed' }], tips: GM.tipsForGame(owls),
  });
  assert.match(html, /#2 of 3 in Haunted Mansion this year/);
  assert.match(html, /waiver\.example\.com\/g\/abc/);
  assert.match(html, /No Hints Needed/);
  assert.match(html, /A note from your game master, Camille/);
  assert.match(text, /under the rug/);
});

test('stats: rooms, totals and game masters compared with what their rooms predict', () => {
  const s = statsReport({ from: addDays(today, -7), to: today });
  const lah = s.rooms.find((r) => r.name === 'Haunted Mansion');
  assert.equal(lah.games, 4);
  assert.equal(lah.rate, 75);
  assert.equal(lah.fastest, 2900);
  const cam = s.gamemasters.find((g) => g.name === 'Camille');
  const v = s.gamemasters.find((g) => g.name === 'Vi');
  assert.equal(cam.rate, 100);
  assert.equal(cam.expected, 75);   // both of Camille's games were in Haunted Mansion (75%)
  assert.equal(cam.vsExpected, 25);
  assert.equal(v.rate, 33);         // 1 of 3
  assert.ok(v.vsExpected < 0);
  assert.equal(s.monthly.length, 12);
  assert.ok(s.weekdays.reduce((n, d) => n + d.games, 0) >= 5);
});
