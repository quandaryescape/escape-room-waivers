// The results email: sent to the team after their game with their photos, how they did, and
// review / book-again links. Goes to every adult player who ticked "Email me our team photo",
// plus the parent/guardian of any minors who played (even if the parent didn't play).

import fs from 'node:fs';
import { wrapEmail, emailTheme, emailButton } from '../lib/email-layout.js';
import { all, get, run, nowIso } from '../db.js';
import { getSettings } from '../settings.js';
import { fmtDate, fmtTime } from '../lib/time.js';
import { sendMail, mailConfigured } from '../lib/mail.js';
import { emailFile, photoAbs } from '../lib/photos.js';
import { GAME_LIST_SQL } from './games.js';
import { config } from '../config.js';
import { ensureGameToken, gameRank, newAchievements } from './leaderboard.js';
import { tipsForGame, gmCardForGame } from './gamemasters.js';
import { reviewMode, ratingRequest, ratingBlockHtml, ratingText } from './reviews.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const mmss = (s) => (s === null || s === undefined ? '' : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);

export function resultsRecipients(gameId) {
  const out = new Map();
  const add = (c, reason) => {
    if (!c?.email || !c.photo_opt_in) return;
    const k = c.email.toLowerCase();
    if (!out.has(k)) out.set(k, { customerId: c.id, firstName: c.first_name, name: `${c.first_name} ${c.last_name}`, email: c.email, reason });
  };
  const players = all('SELECT c.* FROM game_players gp JOIN customers c ON c.id = gp.customer_id WHERE gp.game_id = ? ORDER BY gp.added_at', gameId);
  for (const p of players) {
    if (!p.is_minor) add(p, 'player');
    else if (p.guardian_id) add(get('SELECT * FROM customers WHERE id = ?', p.guardian_id), 'parent');
  }
  return [...out.values()];
}

function fill(t, vars) {
  return String(t || '').replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
}

const REVIEW_LABELS = { google: 'Review us on Google', tripadvisor: 'Review us on Tripadvisor', yelp: 'Review us on Yelp', facebook: 'Review us on Facebook' };

// extras (all optional): { gameUrl, rank: {position,total,label}, achievements: [{icon,name}], tips: {heading,text} }
export function buildResultsEmail(game, photosCids, recipient, settings = getSettings(), extras = {}) {
  const r = settings.results;
  const theme = emailTheme(settings);
  const brand = theme.accent;
  const vars = {
    team: game.team_name || 'team',
    room: game.room_name || 'your room',
    date: fmtDate(game.date),
    time: mmss(game.escape_seconds) || 'record time',
    clues: game.clues ?? 0,
    business: settings.business.name,
    name: recipient.firstName || '',
  };
  const message = fill(game.escaped === 0 ? r.failedMessage : r.escapedMessage, vars);
  const reviews = Object.entries(r.reviewLinks || {}).filter(([, u]) => /^https?:\/\//.test(u || ''));
  const subject = fill(r.subject, vars);

  const button = (url, label, primary) => emailButton(url, label, { primary, theme });
  const { gameUrl, rank, achievements = [], tips, gmCard, rating = null } = extras;
  const showReviewButtons = extras.reviewLinks ?? (reviewMode(settings) === 'links');
  const rankLine = rank && game.escaped === 1 ? `You're #${rank.position} of ${rank.total} in ${vars.room} ${String(rank.label || '').toLowerCase()}!` : '';
  const extrasHtml = [
    rankLine ? `<p style="margin:0 0 16px;font-size:16px;font-weight:700">&#127942; ${esc(rankLine)}</p>` : '',
    achievements.length ? `<p style="margin:0 0 6px;font-size:15px;font-weight:700">New achievement${achievements.length === 1 ? '' : 's'} unlocked:</p>
      <p style="margin:0 0 16px">${achievements.map((a) => `<span style="display:inline-block;margin:0 6px 6px 0;padding:6px 12px;border-radius:999px;background:#f1edfb;color:#3b2370;font-size:14px;font-weight:600">${esc(a.icon)} ${esc(a.name)}</span>`).join('')}</p>` : '',
  ].join('');
  // "Your game master": photo, name, tagline, bio, fun facts, and their tip buttons + a QR code to their tip page.
  const card = gmCard;
  const p = card?.profile;
  const tp = card?.tipping;
  const facts = p ? [p.funFact && `🧩 ${esc(p.funFact)}`, p.favoriteRoom && `❤️ Favorite room: ${esc(p.favoriteRoom)}`,
    p.instagram && `📸 <a href="${esc(p.instagram.url)}" style="color:${brand}">${esc(p.instagram.handle)}</a>`].filter(Boolean) : [];
  const gmCardHtml = card ? `<div style="margin:18px 0 8px;padding:18px;border-radius:${Math.min(12, theme.radius)}px;background:#f7f7f9">
      <p style="margin:0 0 12px;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#6b6b73">${esc(card.heading)}</p>
      <table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr>
        ${p.photo ? `<td width="92" valign="top" style="padding-right:14px"><img src="${esc(p.photo)}" width="80" height="80" alt="${esc(p.name)}" style="display:block;width:80px;height:80px;border-radius:40px;border:0"></td>` : ''}
        <td valign="top">
          <p style="margin:0;font-size:19px;font-weight:700">${esc(p.name)}</p>
          ${p.tagline ? `<p style="margin:2px 0 0;font-size:14px;color:#6b6b73">${esc(p.tagline)}</p>` : ''}
          ${p.bio ? `<p style="margin:10px 0 0;font-size:15px;line-height:1.5;white-space:pre-line">${esc(p.bio)}</p>` : ''}
          ${facts.length ? `<p style="margin:10px 0 0;font-size:14px;line-height:1.7">${facts.join('<br>')}</p>` : ''}
        </td></tr></table>
      ${tp ? `<div style="margin-top:14px;padding-top:14px;border-top:1px solid #e7e7ec;text-align:center">
        <p style="margin:0 0 10px;font-size:16px;font-weight:700">${esc(tp.heading)}</p>
        <p style="margin:0 0 10px">${tp.links.map((l) => `<a href="${esc(l.url)}" style="display:inline-block;margin:3px;padding:10px 16px;border-radius:999px;background:${l.color};color:#ffffff;font-weight:700;font-size:14px;text-decoration:none">${esc(l.label)} ${esc(l.handle)}</a>`).join('')}</p>
        <img src="${esc(tp.qr)}" width="110" height="110" alt="QR code to tip ${esc(tp.gm)}" style="display:block;margin:4px auto;border:0">
        <p style="margin:0;font-size:12px;color:#6b6b73">On a computer? Scan with your phone's camera.</p></div>` : ''}
    </div>` : '';
  const tipsHtml = tips ? `<div style="margin:20px 0 6px;padding:14px 16px;border-radius:10px;background:#f7f7f9;border-left:4px solid ${brand}">
      <p style="margin:0 0 6px;font-size:15px;font-weight:700">${esc(tips.heading)}</p>
      <p style="margin:0;font-size:15px;line-height:1.5;white-space:pre-line">${esc(tips.text)}</p></div>` : '';
  const photoSrc = extras.photoSrc || ((cid) => `cid:${cid}`);
  const html = wrapEmail({ settings, title: subject, preheader: message, assetBase: extras.assetBase, content: `
      <p style="margin:0 0 6px;font-size:14px;color:#6b6b73">${esc(vars.room)} &middot; ${esc(vars.date)} &middot; ${esc(fmtTime(game.time))}</p>
      <h1 style="margin:0 0 12px;font-size:26px">${esc(game.team_name || 'Your team photo')}</h1>
      <p style="margin:0 0 18px;font-size:16px;line-height:1.5">${recipient.firstName ? `Hi ${esc(recipient.firstName)}, ` : ''}${esc(message)}</p>
      ${extrasHtml}
      ${photosCids.map((cid) => `<img src="${esc(photoSrc(cid))}" alt="Team photo" width="552" style="display:block;width:100%;max-width:552px;height:auto;border-radius:${Math.min(8, theme.radius)}px;margin:0 0 12px">`).join('')}
      ${photosCids.length ? '<p style="margin:0 0 18px;font-size:13px;color:#6b6b73">Your photos are attached too, so you can save and share them.</p>' : ''}
      ${gameUrl ? button(gameUrl, 'See your game online & share it', false) : ''}
      ${gmCardHtml}
      ${tipsHtml}
      ${rating ? ratingBlockHtml(rating, settings) : ''}
      ${showReviewButtons && reviews.length ? `<p style="margin:18px 0 8px;font-size:15px">${esc(fill(r.reviewAsk, vars))}</p>${reviews.map(([k, u], i) => button(u, REVIEW_LABELS[k] || 'Leave a review', i === 0)).join('')}` : ''}
      ${r.bookUrl ? `<p style="margin:22px 0 8px;font-size:15px">Ready for your next challenge?</p>${button(r.bookUrl, 'Book another room', !reviews.length)}` : ''}
      <p style="margin:24px 0 0;font-size:15px">${esc(fill(r.closing, vars))}</p>` });

  const text = [
    `${recipient.firstName ? `Hi ${recipient.firstName}, ` : ''}${message}`,
    '',
    `${vars.room} - ${vars.date} - ${fmtTime(game.time)}`,
    rankLine,
    achievements.length ? `New achievements: ${achievements.map((a) => a.name).join(', ')}` : '',
    photosCids.length ? 'Your team photos are attached.' : '',
    gameUrl ? `See your game online: ${gameUrl}` : '',
    tips ? `\n${tips.heading}\n${tips.text}` : '',
    gmCard ? `\n${gmCard.heading}: ${gmCard.profile.name}${gmCard.profile.tagline ? ` (${gmCard.profile.tagline})` : ''}${gmCard.profile.bio ? `\n${gmCard.profile.bio}` : ''}` : '',
    gmCard?.tipping ? `${gmCard.tipping.heading}: ${gmCard.tipping.links.map((l) => `${l.label} ${l.handle} ${l.url}`).join(' · ')}` : '',
    rating ? `\n${ratingText(rating, settings)}` : '',
    ...(showReviewButtons && reviews.length ? ['', fill(r.reviewAsk, vars), ...reviews.map(([k, u]) => `${REVIEW_LABELS[k] || 'Review'}: ${u}`)] : []),
    r.bookUrl ? `\nBook another room: ${r.bookUrl}` : '',
    '',
    fill(r.closing, vars),
  ].filter((l) => l !== undefined).join('\n');

  return { subject, html, text };
}

// Sends the results email to everyone on the team. onlyIfPhotos: used by the automatic send
// when a game is completed, so a team never gets the email before their photo is added.
// review: include "How was your game?" stars (default: when reviews are on).
export async function sendResults(gameId, { onlyIfPhotos = false, review } = {}) {
  if (!mailConfigured()) return { ok: false, sent: 0, reason: 'Email sending is not set up yet (Setup → Email).' };
  const game = get(`${GAME_LIST_SQL} WHERE g.id = ?`, gameId);
  if (!game) return { ok: false, sent: 0, reason: 'Game not found.' };
  const photos = all('SELECT * FROM photos WHERE game_id = ? AND selected = 1 ORDER BY sort, id', gameId);
  if (onlyIfPhotos && !photos.length) return { ok: false, sent: 0, reason: 'No photos yet.' };
  const recipients = resultsRecipients(gameId);
  if (!recipients.length) return { ok: false, sent: 0, reason: 'Nobody on this team asked for the team photo email (or no one has an email address).' };

  const attachments = [];
  for (const [i, p] of photos.entries()) {
    const rel = await emailFile(p, game);
    if (!fs.existsSync(photoAbs(rel))) continue;
    attachments.push({ filename: `${(game.team_name || 'team').replace(/[^\w-]+/g, '-').slice(0, 40) || 'team'}-${i + 1}.jpg`, path: photoAbs(rel), cid: `photo${i + 1}@waiver`, contentType: 'image/jpeg' });
  }

  const settings = getSettings();
  const shared = {
    gameUrl: game.status === 'completed' ? `${config.baseUrl}/g/${ensureGameToken(game.id)}` : null,
    rank: settings.leaderboard.enabled ? gameRank(game, 'year') : null,
    tips: tipsForGame(game),
    gmCard: gmCardForGame(game),
  };
  let sent = 0;
  const failed = [];
  for (const rcp of recipients) {
    const achievements = rcp.reason === 'player' ? newAchievements(rcp.customerId, game.id) : [];
    const asking = (review ?? reviewMode(settings) !== 'off') && reviewMode(settings);
    const rating = asking === 'rating' ? ratingRequest(game.id, rcp).links : null;
    const { subject, html, text } = buildResultsEmail(game, attachments.map((a) => a.cid), rcp, settings, { ...shared, achievements, rating, reviewLinks: asking === 'links' });
    const r = await sendMail({ to: rcp.email, subject, html, text, attachments, customerId: rcp.customerId, kind: 'results' });
    if (r.ok) sent++; else failed.push(`${rcp.email}: ${r.error || 'not sent'}`);
  }
  if (sent) run(`UPDATE games SET results_sent_at = ?${(review ?? reviewMode(settings) !== 'off') && reviewMode(settings) === 'rating' ? ', review_requested_at = COALESCE(review_requested_at, ?)' : ''} WHERE id = ?`,
    ...[nowIso(), ...((review ?? reviewMode(settings) !== 'off') && reviewMode(settings) === 'rating' ? [nowIso()] : []), gameId]);
  return { ok: sent > 0, sent, failed, total: recipients.length, photos: attachments.length };
}
