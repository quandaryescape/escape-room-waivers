// Guest ratings and review requests.
//
// The results email (or a short review-only email) asks "How was your game?" with 5 stars. Each star
// links to /r/<token>?s=N, a page that records the rating (with JavaScript, so email link-scanners
// that "click" every link don't count). Then:
//   at or above the threshold  -> one-tap buttons to post the review on Google / Yelp / Tripadvisor / Facebook
//   below it                   -> a private "what could we do better?" form (settings decide whether a
//                                 small public-review link is still offered; see the note in Setup)

import crypto from 'node:crypto';
import { all, get, run, nowIso } from '../db.js';
import { config } from '../config.js';
import { getSettings } from '../settings.js';
import { wordingFor, fill } from '../wording.js';
import { sendMail, mailConfigured } from '../lib/mail.js';
import { wrapEmail, emailTheme } from '../lib/email-layout.js';
import { fmtDate, fmtTime } from '../lib/time.js';
import { GAME_LIST_SQL } from './games.js';

export const SITES = {
  google: { label: 'Google', color: '#1a73e8' },
  tripadvisor: { label: 'Tripadvisor', color: '#00aa6c' },
  yelp: { label: 'Yelp', color: '#d32323' },
  facebook: { label: 'Facebook', color: '#1877f2' },
};
const base = () => config.baseUrl.replace(/\/$/, '');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

export const reviewMode = (s = getSettings()) => (['rating', 'links', 'off'].includes(s.results.reviewMode) ? s.results.reviewMode : 'rating');

export function reviewSites(s = getSettings()) {
  return Object.entries(s.results.reviewLinks || {}).filter(([k, u]) => SITES[k] && /^https?:\/\//.test(u || ''))
    .map(([k, url]) => ({ site: k, label: SITES[k].label, color: SITES[k].color, url }));
}

// One rating link per person per game (asking again reuses it).
export function ratingRequest(gameId, rcp) {
  const game = get('SELECT gamemaster_id FROM games WHERE id = ?', gameId);
  let row = get('SELECT token FROM ratings WHERE game_id = ? AND email = ? COLLATE NOCASE', gameId, rcp.email);
  if (!row) {
    const token = crypto.randomBytes(12).toString('base64url');
    run('INSERT INTO ratings (token, game_id, customer_id, email, gamemaster_id) VALUES (?, ?, ?, ?, ?)', token, gameId, rcp.customerId || null, rcp.email, game?.gamemaster_id ?? null);
    row = { token };
  }
  return { token: row.token, links: [1, 2, 3, 4, 5].map((n) => `${base()}/r/${row.token}?s=${n}`) };
}

// The "How was your game?" stars for an email.
export function ratingBlockHtml(links, settings = getSettings()) {
  const t = emailTheme(settings);
  const q = settings.results.ratingQuestion || 'How was your game?';
  return `<div style="margin:22px 0 8px;padding:18px 16px;border-radius:${Math.min(12, t.radius)}px;background:#f7f7f9;text-align:center">
    <p style="margin:0 0 6px;font-size:17px;font-weight:700">${esc(q)}</p>
    <p style="margin:0 0 6px;font-size:0;line-height:1">${links.map((u, i) => `<a href="${esc(u)}" title="${i + 1} star${i ? 's' : ''}" style="display:inline-block;padding:0 5px;font-size:38px;line-height:44px;color:#f5b301;text-decoration:none">&#9733;</a>`).join('')}</p>
    <p style="margin:0;font-size:12px;color:#6b6b73">${esc(wordingFor('emails', settings).ratingHint)}</p></div>`;
}

export const ratingText = (links, settings = getSettings()) => `${settings.results.ratingQuestion || 'How was your game?'} Rate us 1-5: ${links[4].replace(/\?s=5$/, '')}`;

// ---------- the rate page ----------

export function ratingByToken(token) {
  if (!/^[\w-]{10,40}$/.test(String(token || ''))) return null;
  return get(`SELECT r.*, g.room_id, ro.name AS room_name, g.date, g.time, g.team_name FROM ratings r
    LEFT JOIN games g ON g.id = r.game_id LEFT JOIN rooms ro ON ro.id = g.room_id WHERE r.token = ?`, token);
}

// What the page shows after a rating.
export function afterRating(stars, s = getSettings()) {
  const r = s.results;
  const threshold = Math.min(5, Math.max(1, Number(r.reviewThreshold) || 5));
  const sites = reviewSites(s);
  if (stars >= threshold && sites.length) {
    return { next: 'review', sites, prompt: r.reviewPrompt || 'Thank you! Would you mind sharing that online? It helps a small business more than you know.' };
  }
  const below = ['feedback_link', 'feedback', 'thanks'].includes(r.belowThreshold) ? r.belowThreshold : 'feedback_link';
  if (stars >= threshold) return { next: 'thanks', sites: [] };
  return {
    next: below === 'thanks' ? 'thanks' : 'feedback',
    prompt: r.feedbackPrompt || "Sorry it wasn't perfect. What could we have done better?",
    sites: below === 'feedback_link' ? sites : [],
  };
}

export function recordRating(token, stars) {
  const row = ratingByToken(token);
  if (!row) throw bad('This rating link isn\'t valid.', 404);
  const n = Number(stars);
  if (!Number.isInteger(n) || n < 1 || n > 5) throw bad('Choose 1 to 5 stars.');
  run('UPDATE ratings SET stars = ?, rated_at = ? WHERE id = ?', n, nowIso(), row.id);
  return { stars: n, ...afterRating(n) };
}

export async function recordFeedback(token, text) {
  const row = ratingByToken(token);
  if (!row) throw bad('This rating link isn\'t valid.', 404);
  const t = String(text || '').trim().slice(0, 2000);
  if (!t) throw bad('Write a few words first.');
  run('UPDATE ratings SET feedback = ?, feedback_at = ? WHERE id = ?', t, nowIso(), row.id);
  // Let the owner know (a low rating is worth hearing about quickly).
  const s = getSettings();
  const to = String(s.results.feedbackNotifyTo || s.queue?.reportTo || '').split(/[,;\s]+/).filter((x) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x));
  if (to.length && mailConfigured()) {
    const who = row.customer_id ? get('SELECT first_name, last_name FROM customers WHERE id = ?', row.customer_id) : null;
    const gm = row.gamemaster_id ? get('SELECT name FROM gamemasters WHERE id = ?', row.gamemaster_id)?.name : null;
    const name = who ? `${who.first_name} ${who.last_name}` : row.email;
    const subject = `${row.stars || '?'}★ feedback from ${name}`;
    const html = wrapEmail({ content: `<p style="margin:0 0 10px"><b>${esc(name)}</b> rated <b>${esc(row.room_name || '')}</b> ${row.date ? `on ${esc(fmtDate(row.date))} at ${esc(fmtTime(row.time))}` : ''} <b>${row.stars || '?'} star${row.stars === 1 ? '' : 's'}</b>${gm ? ` (game master: ${esc(gm)})` : ''}.</p>
      <blockquote style="margin:0 0 14px;padding:10px 14px;border-left:4px solid #e7e7ec;background:#f7f7f9;white-space:pre-line">${esc(t)}</blockquote>
      <p style="margin:0"><a href="${esc(base())}/admin#/games/${row.game_id}">Open the game</a>${row.customer_id ? ` &middot; <a href="${esc(base())}/admin#/customers/${row.customer_id}">Their customer page</a>` : ''}</p>` });
    for (const addr of to) await sendMail({ to: addr, subject, html, text: `${name} rated ${row.stars}★: ${t}`, kind: 'feedback_notice' }).catch(() => {});
  }
  return { ok: true };
}

export function recordSiteClick(token, site) {
  const row = ratingByToken(token);
  if (!row || !SITES[site]) return;
  run('UPDATE ratings SET site_clicked = ? WHERE id = ?', site, row.id);
}

// ---------- the review-only email (when the photo email isn't sent) ----------

export async function sendReviewRequest(gameId, recipients) {
  if (!mailConfigured() || reviewMode() !== 'rating') return { sent: 0 };
  const game = get(`${GAME_LIST_SQL} WHERE g.id = ?`, gameId);
  if (!game) return { sent: 0 };
  const s = getSettings();
  const w = wordingFor('emails', s);
  let sent = 0;
  for (const rcp of recipients) {
    const { links } = ratingRequest(gameId, rcp);
    const vars = { room: game.room_name || 'your game', team: game.team_name || 'your team', name: rcp.firstName || 'there', business: s.business.name };
    const subject = fill(w.reviewSubject, vars);
    const intro = fill(w.reviewIntro, vars);
    const html = wrapEmail({ settings: s, title: subject, preheader: s.results.ratingQuestion || 'How was your game?', content: `
      <p style="margin:0 0 6px;font-size:14px;color:#6b6b73">${esc(game.room_name || '')} &middot; ${esc(fmtDate(game.date))} &middot; ${esc(fmtTime(game.time))}</p>
      <p style="margin:0 0 4px;font-size:16px">${esc(intro)}</p>
      ${ratingBlockHtml(links, s)}` });
    const r = await sendMail({ to: rcp.email, subject, html, text: `${intro}

${ratingText(links, s)}`, customerId: rcp.customerId, kind: 'review_request' });
    if (r.ok) sent++;
  }
  if (sent) run('UPDATE games SET review_requested_at = ? WHERE id = ?', nowIso(), gameId);
  return { sent };
}

// ---------- numbers for Stats ----------

export function ratingStats(from, to) {
  const where = `r.stars IS NOT NULL AND substr(r.rated_at, 1, 10) BETWEEN ? AND ?`;
  const t = get(`SELECT COUNT(*) AS n, AVG(r.stars) AS avg, SUM(r.stars = 5) AS five FROM ratings r WHERE ${where}`, from, to);
  const requested = get('SELECT COUNT(*) AS n FROM ratings WHERE substr(requested_at, 1, 10) BETWEEN ? AND ?', from, to).n;
  if (!t.n && !requested) return null;
  const dist = [1, 2, 3, 4, 5].map((n) => ({ stars: n, n: get(`SELECT COUNT(*) AS c FROM ratings r WHERE ${where} AND r.stars = ?`, from, to, n).c }));
  const clicks = all(`SELECT site_clicked AS site, COUNT(*) AS n FROM ratings r WHERE ${where} AND site_clicked IS NOT NULL GROUP BY site_clicked ORDER BY n DESC`, from, to)
    .map((c) => ({ ...c, label: SITES[c.site]?.label || c.site }));
  const gms = all(`SELECT gm.name, COUNT(*) AS n, AVG(r.stars) AS avg FROM ratings r JOIN gamemasters gm ON gm.id = r.gamemaster_id WHERE ${where} GROUP BY gm.id ORDER BY avg DESC`, from, to)
    .map((g) => ({ name: g.name, n: g.n, avg: Math.round(g.avg * 10) / 10 }));
  const feedback = all(`SELECT r.stars, r.feedback, r.feedback_at, r.game_id, ro.name AS room, c.first_name, c.last_name
    FROM ratings r LEFT JOIN games g ON g.id = r.game_id LEFT JOIN rooms ro ON ro.id = g.room_id LEFT JOIN customers c ON c.id = r.customer_id
    WHERE r.feedback IS NOT NULL AND substr(r.feedback_at, 1, 10) BETWEEN ? AND ? ORDER BY r.feedback_at DESC LIMIT 15`, from, to);
  return {
    requested, rated: t.n, responseRate: requested ? Math.round((t.n / requested) * 100) : null,
    avg: t.n ? Math.round(t.avg * 10) / 10 : null, fivePct: t.n ? Math.round(((t.five || 0) / t.n) * 100) : null,
    dist, clicks, gamemasters: gms, feedback,
  };
}

export function gameRatings(gameId) {
  return all(`SELECT r.stars, r.feedback, r.site_clicked, r.rated_at, c.first_name, c.last_name, r.email
    FROM ratings r LEFT JOIN customers c ON c.id = r.customer_id WHERE r.game_id = ? ORDER BY r.rated_at DESC`, gameId);
}
