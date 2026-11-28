// Fills a TEST database with realistic volume: ~25,000 fake customers with past-visit history
// (like the Escape Games Global import) and 90 days of completed games, so the stress test runs
// against data the size of the real thing. Never point this at the real database.
//
//   node --env-file=loadtest/local.env loadtest/seed.js

import { config } from '../src/config.js';

if (!config.testMode) {
  console.error('Refusing to run: TEST_MODE=1 is not set. This script fills a database with fake customers.');
  process.exit(1);
}

const { seed } = await import('../src/seed.js');
const { get, run, all, tx } = await import('../src/db.js');
const { todayYmd, addDays } = await import('../src/lib/time.js');
const { saveSettings } = await import('../src/settings.js');

seed();
const CUSTOMERS = Number(process.env.SEED_CUSTOMERS || 25000);
const have = get('SELECT COUNT(*) AS n FROM customers').n;
const rooms = all('SELECT id FROM rooms WHERE active = 1 ORDER BY sort').map((r) => r.id);
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const today = todayYmd();

if (have >= CUSTOMERS) {
  console.log(`Already has ${have} customers; nothing to add.`);
} else {
  console.log(`Adding ${CUSTOMERS - have} fake customers...`);
  const genders = ['Female', 'Male', 'Female', 'Male', 'Non-binary', null];
  const exp = ['This is my first time', '1 room', '2 - 5 rooms', '6 - 10 rooms', '11 - 25 rooms', null];
  for (let start = have; start < CUSTOMERS; start += 5000) {
    tx(() => {
      for (let n = start; n < Math.min(CUSTOMERS, start + 5000); n++) {
        const games = Math.random() < 0.9 ? 1 + Math.floor(Math.random() ** 3 * 6) : 0;
        const escapes = Math.round(games * Math.random());
        const year = 1950 + Math.floor(Math.random() * 55);
        const id = Number(run(`INSERT INTO customers (first_name, last_name, email, phone, birthdate, gender, rooms_played, marketing_opt_in,
            prior_games, prior_escapes, prior_last_game, source, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'egg-import', ?)`,
        'Guest', `Tester${n}`, `guest${n}@example.test`, `312555${String(n).padStart(4, '0').slice(-4)}`,
        Math.random() < 0.6 ? `${year}-${String(1 + (n % 12)).padStart(2, '0')}-${String(1 + (n % 28)).padStart(2, '0')}` : null,
        pick(genders), pick(exp), Math.random() < 0.65 ? 1 : 0, games, escapes,
        games ? addDays(today, -Math.floor(Math.random() * 1500)) : null, `${addDays(today, -Math.floor(Math.random() * 2000))}T12:00:00.000Z`).lastInsertRowid);
        if (games) run(`INSERT OR IGNORE INTO past_rooms (customer_id, room_id, result, source) VALUES (?, ?, ?, 'import')`, id, pick(rooms), escapes ? 'escaped' : 'failed');
      }
    });
  }
}

// 90 days of completed games (4 rooms x ~5 a day, 5 players each) for stats, leaderboards, achievements.
if (!get(`SELECT 1 FROM games WHERE status = 'completed' LIMIT 1`)) {
  console.log('Adding 90 days of completed games...');
  if (!get('SELECT 1 FROM gamemasters LIMIT 1')) for (const name of ['Alex', 'Sam', 'Jordan', 'Riley', 'Casey']) run('INSERT INTO gamemasters (name) VALUES (?)', name);
  const gms = all('SELECT id FROM gamemasters').map((g) => g.id);
  const maxCustomer = get('SELECT MAX(id) AS n FROM customers').n;
  tx(() => {
    for (let d = 90; d >= 1; d--) {
      for (const room of rooms) {
        for (const time of ['12:00', '13:45', '15:30', '17:15', '19:00']) {
          if (Math.random() < 0.3) continue;
          const escaped = Math.random() < 0.7 ? 1 : 0;
          const id = Number(run(`INSERT OR IGNORE INTO games (room_id, date, time, team_name, status, escaped, escape_seconds, clues, gamemaster_id, completed_at)
            VALUES (?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?)`, room, addDays(today, -d), time, `Team ${d}-${room}-${time}`, escaped,
          escaped ? 2400 + Math.floor(Math.random() * 1200) : null, Math.floor(Math.random() * 5), pick(gms), `${addDays(today, -d)}T23:00:00.000Z`).lastInsertRowid);
          if (!id) continue;
          for (let p = 0; p < 5; p++) run('INSERT OR IGNORE INTO game_players (game_id, customer_id) VALUES (?, ?)', id, 1 + Math.floor(Math.random() * maxCustomer));
        }
      }
    }
  });
}

saveSettings({ leaderboard: { enabled: true }, results: { autoSendOnComplete: true }, waiver: { returningCheckin: true } });
console.log(`Done: ${get('SELECT COUNT(*) AS n FROM customers').n} customers, ${get('SELECT COUNT(*) AS n FROM games').n} games.`);
