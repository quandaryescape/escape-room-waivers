// Leaderboards, public game pages and achievements.
//
// Ranking: completed games that escaped, by time (+ an optional penalty per clue), fastest first.
// Games staff hid from the board are left out. Team photos only appear on public pages when
// nobody on the team (or the parent of a minor on it) asked not to be posted on social media.

import crypto from 'node:crypto';
import { all, get, run } from '../db.js';
import { getSettings } from '../settings.js';
import { todayYmd, addDays } from '../lib/time.js';
import { tipsForGame, gmCardForGame } from './gamemasters.js';

export const PERIODS = { week: 'This week', month: 'This month', year: 'This year', all: 'All time' };

export function periodStart(period, today = todayYmd()) {
  if (period === 'week') return addDays(today, -6);
  if (period === 'month') return `${today.slice(0, 7)}-01`;
  if (period === 'year') return `${today.slice(0, 4)}-01-01`;
  return '0000-01-01';
}

const penalty = () => Math.max(0, Number(getSettings().leaderboard.cluePenaltySeconds) || 0);

// Someone on this team doesn't want photos posted publicly.
const OPT_OUT_SQL = `EXISTS (SELECT 1 FROM game_players gp JOIN customers c ON c.id = gp.customer_id
  LEFT JOIN customers gu ON gu.id = c.guardian_id
  WHERE gp.game_id = g.id AND (c.social_opt_out = 1 OR (c.is_minor = 1 AND gu.social_opt_out = 1)))`;

const PLAYERS_SQL = `COALESCE(g.player_count_override, (SELECT COUNT(*) FROM game_players gp WHERE gp.game_id = g.id))`;
const FIRST_PHOTO_SQL = `(SELECT p.id FROM photos p WHERE p.game_id = g.id AND p.selected = 1 ORDER BY p.sort, p.id LIMIT 1)`;
const ON_BOARD = `g.status = 'completed' AND g.escaped = 1 AND g.escape_seconds IS NOT NULL AND g.leaderboard_hidden = 0`;

export function ensureGameToken(gameId) {
  const g = get('SELECT public_token FROM games WHERE id = ?', gameId);
  if (!g) return null;
  if (g.public_token) return g.public_token;
  const t = crypto.randomBytes(8).toString('base64url');
  run('UPDATE games SET public_token = ? WHERE id = ? AND public_token IS NULL', t, gameId);
  return get('SELECT public_token FROM games WHERE id = ?', gameId).public_token;
}

export function photosPublic(gameId) {
  if (!getSettings().leaderboard.showPhotos) return false;
  return !get(`SELECT ${OPT_OUT_SQL} AS o FROM games g WHERE g.id = ?`, gameId)?.o;
}

function entry(r, rank) {
  return {
    rank,
    team: r.team_name || 'Unnamed team',
    seconds: r.escape_seconds,
    clues: r.clues ?? 0,
    players: r.players,
    date: r.date,
    token: r.public_token || ensureGameToken(r.id),
    photo: r.photo_id && !r.opt_out && getSettings().leaderboard.showPhotos ? r.photo_id : null,
  };
}

export function topTeams(roomId, period = 'year', limit = 10) {
  const p = penalty();
  return all(`
    SELECT g.id, g.team_name, g.escape_seconds, g.clues, g.date, g.time, g.public_token,
      ${PLAYERS_SQL} AS players, ${FIRST_PHOTO_SQL} AS photo_id, ${OPT_OUT_SQL} AS opt_out
    FROM games g
    WHERE ${ON_BOARD} AND g.room_id = ? AND g.date >= ?
    ORDER BY g.escape_seconds + COALESCE(g.clues, 0) * ?, g.date, g.time, g.id
    LIMIT ?`, roomId, periodStart(period), p, Math.max(1, Math.min(50, limit))).map((r, i) => entry(r, i + 1));
}

export function roomStats(roomId, period = 'year') {
  const s = get(`
    SELECT COUNT(*) AS played, SUM(CASE WHEN g.escaped = 1 THEN 1 ELSE 0 END) AS escaped,
      AVG(CASE WHEN g.escaped = 1 THEN g.escape_seconds END) AS avg_seconds
    FROM games g WHERE g.status = 'completed' AND g.room_id = ? AND g.date >= ? AND g.leaderboard_hidden = 0`, roomId, periodStart(period));
  return {
    played: s.played || 0,
    escaped: s.escaped || 0,
    rate: s.played ? Math.round(((s.escaped || 0) / s.played) * 100) : null,
    avgSeconds: s.avg_seconds ? Math.round(s.avg_seconds) : null,
  };
}

export function recentEscapes(limit = 8) {
  return all(`
    SELECT g.id, g.team_name, g.escape_seconds, g.clues, g.date, g.time, g.public_token, r.name AS room,
      ${PLAYERS_SQL} AS players, ${FIRST_PHOTO_SQL} AS photo_id, ${OPT_OUT_SQL} AS opt_out
    FROM games g JOIN rooms r ON r.id = g.room_id
    WHERE ${ON_BOARD} AND r.active = 1
    ORDER BY g.date DESC, g.time DESC LIMIT ?`, limit).map((r) => ({ ...entry(r, null), room: r.room }));
}

// Where a game stands in its room for a period: { position, total } or null if not on the board.
export function gameRank(game, period = 'year') {
  if (!(game.status === 'completed' && game.escaped === 1 && game.escape_seconds != null && !game.leaderboard_hidden)) return null;
  const p = penalty();
  const since = periodStart(period);
  if (game.date < since) return null;
  const score = game.escape_seconds + (game.clues || 0) * p;
  const better = get(`
    SELECT COUNT(*) AS n FROM games g WHERE ${ON_BOARD} AND g.room_id = ? AND g.date >= ? AND g.id != ?
      AND (g.escape_seconds + COALESCE(g.clues, 0) * ? < ? OR (g.escape_seconds + COALESCE(g.clues, 0) * ? = ? AND (g.date < ? OR (g.date = ? AND g.time < ?))))`,
    game.room_id, since, game.id, p, score, p, score, game.date, game.date, game.time).n;
  const total = get(`SELECT COUNT(*) AS n FROM games g WHERE ${ON_BOARD} AND g.room_id = ? AND g.date >= ?`, game.room_id, since).n;
  return { position: better + 1, total, period, label: PERIODS[period] };
}

// ---------- achievements ----------

// h: games/escapes in this system, plus imported history (priorGames, priorEscapes, priorRooms = escaped room ids).
function defs(settings, rooms) {
  const speed = Number(settings.leaderboard.speedSeconds) || 2700;
  const escapedRoom = (h, id) => h.escapes.some((g) => g.room_id === id) || h.priorRooms.has(id);
  return [
    { key: 'first_escape', icon: '🔓', name: 'First Escape', desc: 'Escaped a room', points: 10, test: (h) => h.escapes.length + h.priorEscapes >= 1 },
    ...rooms.map((r) => ({ key: `room_${r.id}`, icon: '🚪', name: `Escaped ${r.name}`, desc: `Escaped ${r.name}`, points: 10, test: (h) => escapedRoom(h, r.id) })),
    { key: 'all_rooms', icon: '👑', name: 'Master Escapist', desc: 'Escaped every room', points: 50, test: (h) => rooms.length > 1 && rooms.every((r) => escapedRoom(h, r.id)) },
    { key: 'no_clues', icon: '🧠', name: 'No Hints Needed', desc: 'Escaped without using a clue', points: 20, test: (h) => h.escapes.some((g) => g.clues === 0) },
    { key: 'speed', icon: '⚡', name: 'Speed Demon', desc: `Escaped in under ${Math.round(speed / 60)} minutes`, points: 20, test: (h) => h.escapes.some((g) => g.escape_seconds < speed) },
    { key: 'top10', icon: '🏆', name: 'Top 10', desc: "In a room's all-time top 10", points: 25, test: (h) => h.escapes.some((g) => (gameRank(g, 'all')?.position || 99) <= 10) },
    { key: 'regular', icon: '⭐', name: 'Regular', desc: 'Played 3 games', points: 15, test: (h) => h.games.length + h.priorGames >= 3 },
    { key: 'superfan', icon: '🌟', name: 'Super Fan', desc: 'Played 6 games', points: 30, test: (h) => h.games.length + h.priorGames >= 6 },
  ];
}

function history(customerId, beforeGame = null) {
  const games = all(`
    SELECT g.* FROM game_players gp JOIN games g ON g.id = gp.game_id
    WHERE gp.customer_id = ? AND g.status = 'completed'
    ORDER BY g.date, g.time, g.id`, customerId)
    .filter((g) => !beforeGame || g.date < beforeGame.date || (g.date === beforeGame.date && (g.time < beforeGame.time || (g.time === beforeGame.time && g.id < beforeGame.id))));
  const prior = get('SELECT prior_games, prior_escapes FROM customers WHERE id = ?', customerId) || {};
  return {
    games,
    escapes: games.filter((g) => g.escaped === 1 && g.escape_seconds != null),
    priorGames: prior.prior_games || 0,
    priorEscapes: prior.prior_escapes || 0,
    priorRooms: new Set(all(`SELECT room_id FROM past_rooms WHERE customer_id = ? AND result = 'escaped'`, customerId).map((r) => r.room_id)),
  };
}

function evaluate(h) {
  const s = getSettings();
  const rooms = all('SELECT id, name FROM rooms WHERE active = 1 ORDER BY sort, name');
  return defs(s, rooms).filter((d) => d.test(h)).map(({ key, icon, name, desc, points }) => ({ key, icon, name, desc, points }));
}

export function achievementsFor(customerId) {
  if (!getSettings().leaderboard.achievements) return null;
  const h = history(customerId);
  const earned = evaluate(h);
  return {
    played: h.games.length + h.priorGames,
    escaped: h.escapes.length + h.priorEscapes,
    points: earned.reduce((n, a) => n + a.points, 0),
    earned,
  };
}

// Achievements this game unlocked for a player (for the results email).
export function newAchievements(customerId, gameId) {
  if (!getSettings().leaderboard.achievements) return [];
  const game = get('SELECT * FROM games WHERE id = ?', gameId);
  if (!game) return [];
  const before = new Set(evaluate(history(customerId, game)).map((a) => a.key));
  return evaluate(history(customerId)).filter((a) => !before.has(a.key));
}

// ---------- public game page ----------

export function publicGame(token) {
  const g = get(`SELECT g.*, r.name AS room_name FROM games g LEFT JOIN rooms r ON r.id = g.room_id WHERE g.public_token = ?`, String(token || ''));
  if (!g || g.status !== 'completed') return null;
  const showPhotos = photosPublic(g.id);
  return {
    team: g.team_name || 'Our team',
    room: g.room_name || '',
    date: g.date,
    escaped: g.escaped === 1,
    seconds: g.escape_seconds,
    clues: g.clues ?? 0,
    players: get(`SELECT ${PLAYERS_SQL} AS n FROM games g WHERE g.id = ?`, g.id).n,
    rank: gameRank(g, 'year'),
    rankAllTime: gameRank(g, 'all'),
    photos: showPhotos ? all('SELECT id FROM photos WHERE game_id = ? AND selected = 1 ORDER BY sort, id', g.id).map((p) => p.id) : [],
    photosHidden: !showPhotos && Boolean(get('SELECT 1 FROM photos WHERE game_id = ? AND selected = 1', g.id)),
    tips: tipsForGame(g),
    gmCard: gmCardForGame(g, { base: '' }),
  };
}
