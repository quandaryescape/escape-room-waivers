// The queue: open games, where each one is in its day, and nudges so games actually get completed
// (overdue flags, the count on the Queue menu, and an optional end-of-day email to the owner).

import { all, get, run } from '../db.js';
import { config } from '../config.js';
import { getSettings, getValue, setValue } from '../settings.js';
import { todayYmd, nowHm, fmtDate, fmtTime } from '../lib/time.js';
import { sendMail, mailConfigured } from '../lib/mail.js';
import { deletePhotoFiles } from '../lib/photos.js';
import { GAME_LIST_SQL } from './games.js';
import { gameInsights } from './insights.js';
import { sendResults, resultsRecipients } from './results.js';
import { reviewMode, sendReviewRequest } from './reviews.js';
import { postGame, socialSummary, groupOptedOut } from './social.js';

const toMin = (hm) => { const [h, m] = String(hm).split(':').map(Number); return h * 60 + m; };
const toHm = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
export const OPEN = `g.status = 'open' AND g.cancelled_at IS NULL`;

// upcoming → playing → ready (just ended, within the grace minutes) → overdue.
export function phaseOf(g, today, nowMin, q = getSettings().queue) {
  if (g.date < today) return { phase: 'overdue', overdueMinutes: null };
  if (g.date > today) return { phase: 'upcoming' };
  const start = toMin(g.time), end = start + Number(q.gameMinutes || 60);
  if (nowMin < start) return { phase: 'upcoming', startsIn: start - nowMin };
  if (nowMin < end) return { phase: 'playing', minutesLeft: end - nowMin };
  const over = nowMin - end;
  if (over <= Number(q.graceMinutes ?? 15)) return { phase: 'ready', minutesOver: over };
  return { phase: 'overdue', overdueMinutes: over };
}

// One day's open games, plus (when that day is today) every earlier game still not completed.
export function queueData(date, now = new Date()) {
  const today = todayYmd(config.tz, now);
  const nowMin = toMin(nowHm(config.tz, now));
  const q = getSettings().queue;
  // socialOptOut: someone in the group asked not to be posted, so "Post on social" starts unticked (and can't be ticked).
  const withPhase = (g) => ({ ...g, ...phaseOf(g, today, nowMin, q), socialOptOut: groupOptedOut(g.id) });
  // Heads-up tidbits and the guests' notes for game masters on this day's games (not the earlier, already-played ones).
  const games = all(`${GAME_LIST_SQL} WHERE ${OPEN} AND g.date = ? ORDER BY g.time, r.sort, r.name`, date)
    .map(withPhase).map((g) => {
      const { tidbits, notes } = gameInsights(g);
      return { ...g, insights: tidbits, notes: notes.map((n) => ({ name: n.name.split(' ')[0], text: n.text })) };
    });
  const earlier = date === today
    ? all(`${GAME_LIST_SQL} WHERE ${OPEN} AND g.date < ? ORDER BY g.date DESC, g.time, r.sort, r.name LIMIT 500`, today).map(withPhase)
    : [];
  return { today, date, games, earlier, gameMinutes: Number(q.gameMinutes || 60) };
}

// Games that should have been completed by now (earlier days + today's that ended past the grace time).
export function overdueCount(now = new Date()) {
  const today = todayYmd(config.tz, now);
  const q = getSettings().queue;
  const cutoff = toMin(nowHm(config.tz, now)) - Number(q.gameMinutes || 60) - Number(q.graceMinutes ?? 15);
  const earlier = get(`SELECT COUNT(*) AS n FROM games g WHERE ${OPEN} AND g.date < ?`, today).n;
  const todays = cutoff >= 0 ? get(`SELECT COUNT(*) AS n FROM games g WHERE ${OPEN} AND g.date = ? AND g.time <= ?`, today, toHm(cutoff)).n : 0;
  return earlier + todays;
}

// Clean-up: earlier games nobody signed for (no-shows, test bookings). Empty walk-ins are deleted;
// booked ones are cancelled so the booking sync doesn't bring them back.
export function clearEmptyEarlier(now = new Date()) {
  const today = todayYmd(config.tz, now);
  const rows = all(`SELECT g.id, g.booking_ref, (SELECT COUNT(*) FROM game_players gp WHERE gp.game_id = g.id) AS players,
      (SELECT COUNT(*) FROM bookings b WHERE b.game_id = g.id AND b.cancelled = 0) AS bookings
    FROM games g WHERE ${OPEN} AND g.date < ?`, today).filter((g) => !g.players);
  let deleted = 0, cancelled = 0;
  for (const g of rows) {
    if (!g.booking_ref && !g.bookings) {
      for (const p of all('SELECT * FROM photos WHERE game_id = ?', g.id)) deletePhotoFiles(p);
      run('DELETE FROM games WHERE id = ?', g.id);
      deleted++;
    } else {
      run('UPDATE games SET cancelled_at = ? WHERE id = ?', new Date().toISOString(), g.id);
      cancelled++;
    }
  }
  return { deleted, cancelled };
}

// ---------- end-of-day email ----------

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function reportRecipients(q = getSettings().queue) {
  return String(q.reportTo || '').split(/[,;\s]+/).map((s) => s.trim()).filter((s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s));
}

export async function sendQueueReport(now = new Date(), { force = false } = {}) {
  const q = getSettings().queue;
  const to = reportRecipients(q);
  if (!to.length || !mailConfigured()) return { sent: false, reason: 'No address, or email isn\'t set up.' };
  const today = todayYmd(config.tz, now);
  const open = all(`${GAME_LIST_SQL} WHERE ${OPEN} AND g.date <= ? ORDER BY g.date DESC, g.time`, today);
  const withPlayers = open.filter((g) => g.players > 0);
  if (!open.length && !force) return { sent: false, reason: 'Everything was completed.' };
  const business = getSettings().business.name;
  const subject = open.length
    ? `${open.length} game${open.length === 1 ? '' : 's'} not completed${withPlayers.length !== open.length ? ` (${withPlayers.length} with waivers)` : ''} - ${business}`
    : `All games completed today - ${business}`;
  const rows = open.map((g) => `<tr>
      <td style="padding:6px 10px;border-bottom:1px solid #eee">${esc(fmtDate(g.date, { weekday: 'short', month: 'short', day: 'numeric' }))}</td>
      <td style="padding:6px 10px;border-bottom:1px solid #eee">${esc(fmtTime(g.time))}</td>
      <td style="padding:6px 10px;border-bottom:1px solid #eee">${esc(g.room_name || '')}</td>
      <td style="padding:6px 10px;border-bottom:1px solid #eee">${esc(g.team_name || g.booked_by || '')}</td>
      <td style="padding:6px 10px;border-bottom:1px solid #eee">${g.players} signed</td>
      <td style="padding:6px 10px;border-bottom:1px solid #eee">${esc(g.gamemaster_name || '')}</td></tr>`).join('');
  const link = `${config.baseUrl}/admin#/queue`;
  const html = `<div style="font-family:-apple-system,'Segoe UI',Roboto,Arial,sans-serif;color:#18181b;font-size:15px">
    <p>${open.length ? `These games still aren't completed. Until they are, the teams don't get their photos and results, and the leaderboard and stats are missing them.` : 'Every game was completed today. Nice work!'}</p>
    ${open.length ? `<table style="border-collapse:collapse;font-size:14px"><tr style="text-align:left;color:#71717a"><th style="padding:6px 10px">Date</th><th style="padding:6px 10px">Time</th><th style="padding:6px 10px">Room</th><th style="padding:6px 10px">Team</th><th style="padding:6px 10px">Waivers</th><th style="padding:6px 10px">Game master</th></tr>${rows}</table>` : ''}
    <p><a href="${esc(link)}" style="color:#6a3dc8;font-weight:600">Open the queue</a></p></div>`;
  const text = open.length
    ? `${open.length} game(s) not completed:\n\n${open.map((g) => `${g.date} ${fmtTime(g.time)} ${g.room_name} ${g.team_name || ''} (${g.players} signed)`).join('\n')}\n\n${link}`
    : `Every game was completed today.\n${link}`;
  for (const addr of to) await sendMail({ to: addr, subject, html, text, kind: 'queue_report' });
  return { sent: true, games: open.length };
}

export function startQueueReport() {
  const tick = () => {
    const q = getSettings().queue;
    if (!q.reportEnabled) return;
    const now = new Date();
    const today = todayYmd(config.tz, now);
    if (Number(nowHm(config.tz, now).slice(0, 2)) < Number(q.reportHour ?? 22)) return;
    if (getValue('queue_report_day') === today) return;
    setValue('queue_report_day', today);
    sendQueueReport(now).catch((err) => console.error('queue report:', err.message));
  };
  setInterval(tick, 5 * 60_000).unref();
}

// What happens when a game is completed: results email (with photos), review request, social post.
// want: { email, social, review } from the Queue's checkboxes; anything left out uses the settings.
export function afterComplete(gameId, want = {}) {
  const g = get('SELECT * FROM games WHERE id = ?', gameId);
  const s = getSettings();
  const hasPhotos = Boolean(get('SELECT 1 FROM photos WHERE game_id = ? AND selected = 1', gameId));
  const email = want.email ?? s.results.autoSendOnComplete;
  const review = (want.review ?? s.results.reviewOnComplete !== false) && reviewMode(s) !== 'off';
  const social = want.social ?? s.social.autoPost;
  const out = { autoSent: null, autoPosted: null, reviewRequested: false, hasPhotos };
  if (email && !g.results_sent_at && hasPhotos) {
    out.autoSent = 'sending';
    out.reviewRequested = review;
    sendResults(gameId, { onlyIfPhotos: true, review }).catch((err) => console.error('results email failed', err.message));
  } else if (review && reviewMode(s) === 'rating' && !g.review_requested_at) {
    // No photo email (unticked, or no photos yet): ask for the rating on its own.
    out.reviewRequested = true;
    sendReviewRequest(gameId, resultsRecipients(gameId)).catch((err) => console.error('review request failed', err.message));
  }
  if (social && !g.social_posted_at && socialSummary().connected) {
    // Someone in the group opted out: postGame skips it and notes why on the game page.
    if (!groupOptedOut(gameId)) out.autoPosted = 'posting';
    postGame(gameId, { auto: true }).catch((err) => console.error('social post failed', err.message));
  }
  return out;
}

// Completing a game from outside the admin pages (the Discord bot): same as the Queue's Complete.
export function completeGame(gameId, { escaped, seconds = null, clues = null, gamemasterId, byAdminId = null, byName = null, send = {} }) {
  const g = get('SELECT * FROM games WHERE id = ?', gameId);
  if (!g) throw Object.assign(new Error('Game not found.'), { status: 404 });
  if (g.status === 'completed') throw Object.assign(new Error('That game is already completed.'), { status: 400 });
  run(`UPDATE games SET status = 'completed', escaped = ?, escape_seconds = ?, clues = ?, gamemaster_id = COALESCE(?, gamemaster_id),
         completed_at = ?, completed_by = ?, completed_by_name = ?, cancelled_at = NULL WHERE id = ?`,
  escaped ? 1 : 0, seconds, clues, gamemasterId ?? null, new Date().toISOString(), byAdminId, byName, gameId);
  const r = afterComplete(gameId, send);
  return { autoSent: Boolean(r.autoSent), autoPosted: Boolean(r.autoPosted) && r.hasPhotos, hasPhotos: r.hasPhotos, reviewRequested: r.reviewRequested };
}
