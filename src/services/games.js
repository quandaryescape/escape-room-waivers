import { all, get, run, tx } from '../db.js';
import { weekdayOf } from '../lib/time.js';
import { saveOriginal } from '../lib/photos.js';
import { getSettings } from '../settings.js';

// Times a room runs on a given date: its weekday slots, plus any games already on that date
// (e.g. created from a booking at an unusual time).
export function slotsFor(roomId, ymd) {
  const times = new Set(all('SELECT time FROM time_slots WHERE room_id = ? AND weekday = ?', roomId, weekdayOf(ymd)).map((r) => r.time));
  for (const g of all('SELECT time FROM games WHERE room_id = ? AND date = ?', roomId, ymd)) times.add(g.time);
  return [...times].sort();
}

export function findOrCreateGame(roomId, date, time) {
  const g = get('SELECT * FROM games WHERE room_id = ? AND date = ? AND time = ?', roomId, date, time);
  if (g) return g;
  const id = Number(run('INSERT INTO games (room_id, date, time) VALUES (?, ?, ?)', roomId, date, time).lastInsertRowid);
  return get('SELECT * FROM games WHERE id = ?', id);
}

export function addPlayer(gameId, customerId, signatureId = null) {
  run(
    `INSERT INTO game_players (game_id, customer_id, signature_id) VALUES (?, ?, ?)
     ON CONFLICT (game_id, customer_id) DO UPDATE SET signature_id = COALESCE(excluded.signature_id, game_players.signature_id)`,
    gameId, customerId, signatureId,
  );
}

export function removePlayer(gameId, customerId) {
  run('DELETE FROM game_players WHERE game_id = ? AND customer_id = ?', gameId, customerId);
}

export function movePlayer(fromGameId, customerId, toGameId) {
  tx(() => {
    const row = get('SELECT signature_id FROM game_players WHERE game_id = ? AND customer_id = ?', fromGameId, customerId);
    if (!row) throw Object.assign(new Error('That player is not in this game.'), { status: 404 });
    if (!get('SELECT 1 FROM games WHERE id = ?', toGameId)) throw Object.assign(new Error('Game not found.'), { status: 404 });
    removePlayer(fromGameId, customerId);
    addPlayer(toGameId, customerId, row.signature_id);
    if (row.signature_id) run('UPDATE signatures SET game_id = ? WHERE id = ? AND game_id = ?', toGameId, row.signature_id, fromGameId);
  });
}

export function playerCount(gameId) {
  return get('SELECT COUNT(*) AS n FROM game_players WHERE game_id = ?', gameId).n;
}

export const GAME_LIST_SQL = `
  SELECT g.*, r.name AS room_name, gm.name AS gamemaster_name,
    (SELECT COUNT(*) FROM game_players gp WHERE gp.game_id = g.id) AS players,
    (SELECT COUNT(*) FROM photos ph WHERE ph.game_id = g.id) AS photos
  FROM games g
  LEFT JOIN rooms r ON r.id = g.room_id
  LEFT JOIN gamemasters gm ON gm.id = g.gamemaster_id`;

export function gameDetail(id) {
  const game = get(`${GAME_LIST_SQL} WHERE g.id = ?`, id);
  if (!game) return null;
  game.participants = all(
    `SELECT c.id, c.first_name, c.last_name, c.email, c.is_minor, c.guardian_id, c.marketing_opt_in, c.social_opt_out,
       gp.signature_id, s.uid AS signature_uid, s.signed_at,
       gu.first_name AS guardian_first, gu.last_name AS guardian_last
     FROM game_players gp
     JOIN customers c ON c.id = gp.customer_id
     LEFT JOIN signatures s ON s.id = gp.signature_id
     LEFT JOIN customers gu ON gu.id = c.guardian_id
     WHERE gp.game_id = ?
     ORDER BY gp.added_at`,
    id,
  );
  return game;
}

// Saves a photo for a game (upload, Google Photos, Discord): resized original + a photos row.
export async function addGamePhoto(gameId, buf, source = 'upload', sourceId = null) {
  const saved = await saveOriginal(gameId, buf);
  const sort = get('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM photos WHERE game_id = ?', gameId).n;
  return Number(run('INSERT INTO photos (game_id, file, width, height, use_border, selected, sort, source, source_id) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)',
    gameId, saved.file, saved.width, saved.height, getSettings().overlay.defaultBorder ? 1 : 0, sort, source, sourceId).lastInsertRowid);
}
