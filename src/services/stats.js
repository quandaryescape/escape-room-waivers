// Numbers for the admin Stats page. Games hidden from the leaderboard (staff test runs etc.)
// are left out of game stats.

import { all, get } from '../db.js';
import { todayYmd, addDays } from '../lib/time.js';
import { gameDemographics, importedDemographics } from './demographics.js';
import { ratingStats } from './reviews.js';

const PLAYERS = `COALESCE(g.player_count_override, (SELECT COUNT(*) FROM game_players gp WHERE gp.game_id = g.id))`;
const round = (n, d = 0) => (n === null || n === undefined ? null : Math.round(n * 10 ** d) / 10 ** d);
const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);

function roomRows(from, to) {
  const games = all(`
    SELECT r.id, r.name, COUNT(g.id) AS games,
      SUM(CASE WHEN g.escaped = 1 THEN 1 ELSE 0 END) AS escaped,
      AVG(CASE WHEN g.escaped = 1 THEN g.escape_seconds END) AS avg_seconds,
      MIN(CASE WHEN g.escaped = 1 THEN g.escape_seconds END) AS fastest,
      AVG(g.clues) AS avg_clues,
      SUM(${PLAYERS}) AS players
    FROM rooms r
    LEFT JOIN games g ON g.room_id = r.id AND g.status = 'completed' AND g.leaderboard_hidden = 0 AND g.date BETWEEN ? AND ?
    WHERE r.active = 1 OR g.id IS NOT NULL
    GROUP BY r.id ORDER BY r.sort, r.name`, from, to);
  const bookings = all(`SELECT room_id, COUNT(*) AS n, SUM(players) AS players FROM bookings WHERE cancelled = 0 AND date BETWEEN ? AND ? GROUP BY room_id`, from, to);
  return games.map((g) => {
    const b = bookings.find((x) => x.room_id === g.id);
    return {
      id: g.id,
      name: g.name,
      bookings: b?.n || 0,
      bookedPlayers: b?.players || 0,
      games: g.games,
      escaped: g.escaped || 0,
      rate: pct(g.escaped || 0, g.games),
      avgSeconds: round(g.avg_seconds),
      fastest: g.fastest,
      avgClues: round(g.avg_clues, 1),
      players: g.players || 0,
      avgTeam: g.games ? round((g.players || 0) / g.games, 1) : null,
    };
  });
}

function totals(rows, from, to) {
  const t = get(`
    SELECT COUNT(*) AS games, SUM(CASE WHEN g.escaped = 1 THEN 1 ELSE 0 END) AS escaped,
      AVG(CASE WHEN g.escaped = 1 THEN g.escape_seconds END) AS avg_seconds, AVG(g.clues) AS avg_clues, SUM(${PLAYERS}) AS players
    FROM games g WHERE g.status = 'completed' AND g.leaderboard_hidden = 0 AND g.date BETWEEN ? AND ?`, from, to);
  return {
    bookings: rows.reduce((n, r) => n + r.bookings, 0) + (get(`SELECT COUNT(*) AS n FROM bookings WHERE cancelled = 0 AND room_id IS NULL AND date BETWEEN ? AND ?`, from, to).n || 0),
    games: t.games || 0,
    escaped: t.escaped || 0,
    rate: pct(t.escaped || 0, t.games),
    avgSeconds: round(t.avg_seconds),
    avgClues: round(t.avg_clues, 1),
    players: t.players || 0,
    avgTeam: t.games ? round((t.players || 0) / t.games, 1) : null,
    cancelled: get(`SELECT COUNT(*) AS n FROM bookings WHERE cancelled = 1 AND date BETWEEN ? AND ?`, from, to).n,
  };
}

function waivers(from, to) {
  const s = get(`
    SELECT COUNT(*) AS signed, SUM(returning_checkin) AS returning_n, SUM(json_array_length(minors)) AS minors,
      COUNT(DISTINCT customer_id) AS signers
    FROM signatures WHERE substr(signed_at, 1, 10) BETWEEN ? AND ?`, from, to);
  const people = get(`
    SELECT COUNT(*) AS n, SUM(c.marketing_opt_in) AS marketing, SUM(c.photo_opt_in) AS photo, SUM(c.social_opt_out) AS social_out
    FROM customers c WHERE c.id IN (SELECT customer_id FROM signatures WHERE substr(signed_at, 1, 10) BETWEEN ? AND ?)`, from, to);
  const newCustomers = get(`SELECT COUNT(*) AS n FROM customers WHERE is_minor = 0 AND source = 'waiver' AND substr(created_at, 1, 10) BETWEEN ? AND ?`, from, to).n;
  return {
    signed: s.signed || 0,
    returning: s.returning_n || 0,
    returningPct: pct(s.returning_n || 0, s.signed),
    minors: s.minors || 0,
    newCustomers,
    marketingPct: pct(people.marketing || 0, people.n),
    photoPct: pct(people.photo || 0, people.n),
    socialOptOut: people.social_out || 0,
  };
}

// Answers to the referral and experience questions, from people who signed in the period.
function answers(from, to) {
  const signers = `SELECT DISTINCT customer_id FROM signatures WHERE substr(signed_at, 1, 10) BETWEEN ? AND ?`;
  const referrals = all(`
    SELECT COALESCE(rs.name, 'Not answered') AS label, COUNT(*) AS n
    FROM customers c LEFT JOIN referral_sources rs ON rs.id = c.referral_source_id
    WHERE c.id IN (${signers}) GROUP BY label ORDER BY n DESC`, from, to);
  const experience = all(`
    SELECT COALESCE(c.rooms_played, 'Not answered') AS label, COUNT(*) AS n
    FROM customers c WHERE c.id IN (${signers}) GROUP BY label ORDER BY n DESC`, from, to);
  return { referrals, experience };
}

// Per game master, with a fair comparison: rooms differ in difficulty, so each game master's
// escape rate is compared with what the rooms they ran would predict (each room's overall rate
// in the period, weighted by how many games they ran there). "vsExpected" is in percentage points.
function gamemasters(from, to) {
  const rows = all(`
    SELECT gm.id AS gm_id, gm.name, g.room_id, r.name AS room, COUNT(g.id) AS games,
      SUM(CASE WHEN g.escaped = 1 THEN 1 ELSE 0 END) AS escaped,
      SUM(g.clues) AS clues, SUM(CASE WHEN g.clues IS NOT NULL THEN 1 ELSE 0 END) AS clue_games,
      SUM(CASE WHEN g.escaped = 1 THEN g.escape_seconds END) AS esc_seconds
    FROM games g JOIN gamemasters gm ON gm.id = g.gamemaster_id LEFT JOIN rooms r ON r.id = g.room_id
    WHERE g.status = 'completed' AND g.leaderboard_hidden = 0 AND g.date BETWEEN ? AND ?
    GROUP BY gm.id, g.room_id`, from, to);
  const roomRate = Object.fromEntries(all(`
    SELECT g.room_id, AVG(CASE WHEN g.escaped = 1 THEN 1.0 ELSE 0 END) AS rate
    FROM games g WHERE g.status = 'completed' AND g.leaderboard_hidden = 0 AND g.date BETWEEN ? AND ? GROUP BY g.room_id`, from, to)
    .map((r) => [r.room_id, r.rate]));
  const byGm = new Map();
  for (const r of rows) {
    const gm = byGm.get(r.gm_id) || { name: r.name, games: 0, escaped: 0, clues: 0, clueGames: 0, escSeconds: 0, expected: 0, rooms: [] };
    gm.games += r.games;
    gm.escaped += r.escaped || 0;
    gm.clues += r.clues || 0;
    gm.clueGames += r.clue_games || 0;
    gm.escSeconds += r.esc_seconds || 0;
    gm.expected += (roomRate[r.room_id] ?? 0) * r.games;
    gm.rooms.push({ room: r.room || 'No room', games: r.games, rate: pct(r.escaped || 0, r.games), roomRate: roomRate[r.room_id] == null ? null : Math.round(roomRate[r.room_id] * 100) });
    byGm.set(r.gm_id, gm);
  }
  return [...byGm.values()].sort((a, b) => b.games - a.games).map((g) => {
    const rate = pct(g.escaped, g.games);
    const expected = g.games ? Math.round((g.expected / g.games) * 100) : null;
    return {
      name: g.name,
      games: g.games,
      rate,
      expected,
      vsExpected: rate === null || expected === null ? null : rate - expected,
      avgClues: g.clueGames ? round(g.clues / g.clueGames, 1) : null,
      avgSeconds: g.escaped ? round(g.escSeconds / g.escaped) : null,
      rooms: g.rooms.sort((a, b) => b.games - a.games),
    };
  });
}

// Games and bookings by day of week (0 = Sunday).
function weekdays(from, to) {
  const out = Array.from({ length: 7 }, (_, d) => ({ day: d, games: 0, bookings: 0 }));
  for (const r of all(`SELECT CAST(strftime('%w', g.date) AS INTEGER) AS d, COUNT(*) AS n FROM games g WHERE g.status = 'completed' AND g.leaderboard_hidden = 0 AND g.date BETWEEN ? AND ? GROUP BY d`, from, to)) out[r.d].games = r.n;
  for (const r of all(`SELECT CAST(strftime('%w', date) AS INTEGER) AS d, COUNT(*) AS n FROM bookings WHERE cancelled = 0 AND date BETWEEN ? AND ? GROUP BY d`, from, to)) out[r.d].bookings = r.n;
  return out;
}

// Busiest start times (games played), for staffing.
function times(from, to) {
  return all(`SELECT g.time, COUNT(*) AS games FROM games g WHERE g.status = 'completed' AND g.leaderboard_hidden = 0 AND g.date BETWEEN ? AND ? GROUP BY g.time ORDER BY g.time`, from, to);
}

// The last 12 months, regardless of the chosen period.
function monthly(today) {
  const start = `${addDays(`${today.slice(0, 7)}-01`, -334).slice(0, 7)}-01`;
  const rows = all(`
    SELECT substr(g.date, 1, 7) AS month, COUNT(*) AS games, SUM(CASE WHEN g.escaped = 1 THEN 1 ELSE 0 END) AS escaped, SUM(${PLAYERS}) AS players
    FROM games g WHERE g.status = 'completed' AND g.leaderboard_hidden = 0 AND g.date >= ? GROUP BY month`, start);
  const out = [];
  let [y, m] = start.split('-').map(Number);
  for (let i = 0; i < 12; i++) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    const r = rows.find((x) => x.month === key);
    out.push({ month: key, games: r?.games || 0, players: r?.players || 0, rate: r ? pct(r.escaped || 0, r.games) : null });
    m++; if (m > 12) { m = 1; y++; }
  }
  return out;
}

export function statsReport({ from, to } = {}) {
  const today = todayYmd();
  const f = from || addDays(today, -29);
  const t = to || today;
  const rooms = roomRows(f, t);
  return {
    from: f,
    to: t,
    totals: totals(rooms, f, t),
    rooms,
    waivers: waivers(f, t),
    ...answers(f, t),
    gamemasters: gamemasters(f, t),
    weekdays: weekdays(f, t),
    times: times(f, t),
    monthly: monthly(today),
    demographics: gameDemographics(f, t),
    ratings: ratingStats(f, t),
    imported: importedHistory(),
  };
}

// History imported from the old system. It's per player (each customer's own totals and the rooms
// they played), with no per-game dates, times or game masters, so it's shown on its own, all time.
function importedHistory() {
  const t = get(`
    SELECT COUNT(*) AS players, SUM(prior_escapes) AS escapes, SUM(prior_games) AS games,
      SUM(CASE WHEN prior_games >= 2 THEN 1 ELSE 0 END) AS repeat_players,
      SUM(CASE WHEN prior_escapes >= 1 THEN 1 ELSE 0 END) AS escaped_players,
      MIN(prior_last_game) AS first_last, MAX(prior_last_game) AS last_last
    FROM customers WHERE prior_games > 0`);
  if (!t.players) return null;
  const rooms = all(`
    SELECT r.name, COUNT(*) AS played, SUM(p.result = 'escaped') AS escaped, SUM(p.result = 'failed') AS failed, SUM(p.result = 'played') AS unknown
    FROM past_rooms p JOIN rooms r ON r.id = p.room_id GROUP BY r.id ORDER BY played DESC`)
    .map((r) => ({ ...r, rate: pct(r.escaped || 0, (r.escaped || 0) + (r.failed || 0)) }));
  const people = `SELECT id FROM customers WHERE prior_games > 0`;
  const lastVisitYears = all(`SELECT substr(prior_last_game, 1, 4) AS year, COUNT(*) AS n FROM customers WHERE prior_games > 0 AND prior_last_game IS NOT NULL GROUP BY year ORDER BY year`);
  const gamesPerPlayer = all(`SELECT CASE WHEN prior_games >= 4 THEN '4+' ELSE CAST(prior_games AS TEXT) END AS label, COUNT(*) AS n FROM customers WHERE prior_games > 0 GROUP BY label ORDER BY label`);
  const experience = all(`SELECT COALESCE(rooms_played, 'Not answered') AS label, COUNT(*) AS n FROM customers WHERE id IN (${people}) GROUP BY label ORDER BY n DESC`);
  const gender = all(`SELECT COALESCE(gender, 'Not answered') AS label, COUNT(*) AS n FROM customers WHERE id IN (${people}) GROUP BY label ORDER BY n DESC`);
  const marketing = get(`SELECT SUM(marketing_opt_in) AS n FROM customers WHERE id IN (${people})`).n || 0;
  return {
    players: t.players,
    games: t.games || 0,
    escapes: t.escapes || 0,
    rate: pct(t.escapes || 0, t.games),
    repeatPlayers: t.repeat_players || 0,
    repeatPct: pct(t.repeat_players || 0, t.players),
    escapedPlayersPct: pct(t.escaped_players || 0, t.players),
    firstLastVisit: t.first_last,
    lastLastVisit: t.last_last,
    rooms,
    lastVisitYears,
    gamesPerPlayer,
    experience,
    gender,
    marketingPct: pct(marketing, t.players),
    demographics: importedDemographics(),
  };
}
