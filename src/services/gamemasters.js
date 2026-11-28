// Game master tips: each game master can write a short note for their teams. It's shown in the
// results email and on the public game page. They edit it through a private link (/gm/<token>),
// so they don't need an admin login.

import crypto from 'node:crypto';
import { get, run } from '../db.js';
import { config } from '../config.js';
import { getSettings } from '../settings.js';

export const MAX_TIPS = 1200;

export function gmEditLink(gmId, { regenerate = false } = {}) {
  const gm = get('SELECT id, edit_token FROM gamemasters WHERE id = ?', gmId);
  if (!gm) return null;
  let token = gm.edit_token;
  if (!token || regenerate) {
    token = crypto.randomBytes(12).toString('base64url');
    run('UPDATE gamemasters SET edit_token = ? WHERE id = ?', token, gm.id);
  }
  return `${config.baseUrl}/gm/${token}`;
}

export const gmByToken = (token) => get('SELECT id, name, tips, active FROM gamemasters WHERE edit_token = ?', String(token || ''));

export function saveTips(gmId, tips) {
  run('UPDATE gamemasters SET tips = ? WHERE id = ?', String(tips || '').replace(/\r\n/g, '\n').trim().slice(0, MAX_TIPS), gmId);
}

// The tips block for a game: { heading, text, gm } or null.
export function tipsForGame(game) {
  const r = getSettings().results;
  if (!r.showGmTips) return null;
  const gm = game.gamemaster_id ? get('SELECT name, tips FROM gamemasters WHERE id = ?', game.gamemaster_id) : null;
  if (gm?.tips) return { heading: (r.gmTipsHeading || '').replace('{gm}', gm.name), text: gm.tips, gm: gm.name };
  if (r.defaultTips) return { heading: r.defaultTipsHeading || 'Tips for your next escape', text: r.defaultTips, gm: gm?.name || null };
  return null;
}

// ---------- tipping: Venmo / Cash App / PayPal ----------

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
const clean = (v) => String(v ?? '').trim().replace(/^https?:\/\/(www\.)?/i, '');

export const TIP_APPS = {
  venmo: { label: 'Venmo', color: '#008CFF', url: (h) => `https://venmo.com/u/${encodeURIComponent(h)}`, show: (h) => `@${h}` },
  cashapp: { label: 'Cash App', color: '#00C244', url: (h) => `https://cash.app/$${encodeURIComponent(h)}`, show: (h) => `$${h}` },
  paypal: { label: 'PayPal', color: '#003087', url: (h) => `https://paypal.me/${encodeURIComponent(h)}`, show: (h) => `paypal.me/${h}` },
};

// "@Sam-Smith", "venmo.com/u/Sam-Smith" -> "Sam-Smith"; "$samsmith", "cash.app/$samsmith" -> "samsmith"; "paypal.me/sam" -> "sam".
export function normalizeHandle(app, value) {
  let v = clean(value);
  if (!v) return '';
  if (app === 'venmo') {
    v = v.replace(/^(account\.)?venmo\.com\/(u\/)?/i, '').replace(/^@/, '').replace(/[/?#].*$/, '');
    if (!/^[A-Za-z0-9_-]{5,30}$/.test(v)) throw bad('That Venmo username doesn\'t look right (5-30 letters, numbers, - or _).');
  } else if (app === 'cashapp') {
    v = v.replace(/^cash\.app\//i, '').replace(/^\$/, '').replace(/[/?#].*$/, '');
    if (!/^[A-Za-z0-9_]{1,20}$/.test(v) || !/[A-Za-z]/.test(v)) throw bad('That $cashtag doesn\'t look right (letters and numbers, up to 20).');
  } else if (app === 'paypal') {
    v = v.replace(/^paypal\.me\//i, '').replace(/[/?#].*$/, '');
    if (!/^[A-Za-z0-9]{1,20}$/.test(v)) throw bad('That PayPal.me name doesn\'t look right (letters and numbers, up to 20).');
  }
  return v;
}

export function savePayments(gmId, input = {}) {
  const out = {};
  for (const app of Object.keys(TIP_APPS)) if (input[app] !== undefined) out[app] = normalizeHandle(app, input[app]) || null;
  const cols = Object.keys(out);
  if (cols.length) run(`UPDATE gamemasters SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...cols.map((c) => out[c]), gmId);
  if (Object.values(out).some(Boolean)) ensureTipToken(gmId);
}

export function tipLinks(gm) {
  return Object.entries(TIP_APPS).filter(([k]) => gm?.[k]).map(([k, a]) => ({ app: k, label: a.label, color: a.color, handle: a.show(gm[k]), url: a.url(gm[k]) }));
}

export function ensureTipToken(gmId) {
  const gm = get('SELECT tip_token FROM gamemasters WHERE id = ?', gmId);
  if (!gm) return null;
  if (gm.tip_token) return gm.tip_token;
  const token = crypto.randomBytes(9).toString('base64url');
  run('UPDATE gamemasters SET tip_token = ? WHERE id = ?', token, gmId);
  return token;
}

export const tipPageUrl = (token) => `${config.baseUrl.replace(/\/$/, '')}/tip/${token}`;
export const gmByTipToken = (token) => get('SELECT id, name, active, venmo, cashapp, paypal, tip_token FROM gamemasters WHERE tip_token = ?', String(token || ''));

// The tip box for a game's results email / game page: { gm, heading, links, page, qr } or null.
export function tippingForGame(game) {
  const r = getSettings().results;
  if (r.showTipLinks === false || !game?.gamemaster_id) return null;
  const gm = get('SELECT id, name, venmo, cashapp, paypal, tip_token FROM gamemasters WHERE id = ?', game.gamemaster_id);
  const links = tipLinks(gm);
  if (!links.length) return null;
  const token = gm.tip_token || ensureTipToken(gm.id);
  return {
    gm: gm.name,
    heading: String(r.tipHeading || 'Had fun? Leave {gm} a tip').replaceAll('{gm}', gm.name),
    links,
    page: tipPageUrl(token),
    qr: `${tipPageUrl(token)}/qr.png`,
  };
}

// ---------- the "Your game master" card ----------

export const PROFILE_LIMITS = { tagline: 80, bio: 600, fun_fact: 200 };
const GM_FIELDS = 'id, name, tips, photo, tagline, bio, fun_fact, favorite_room_id, instagram, venmo, cashapp, paypal, tip_token';

export function saveProfile(gmId, input = {}) {
  const out = {};
  for (const [k, max] of Object.entries(PROFILE_LIMITS)) {
    if (input[k] !== undefined) out[k] = String(input[k] ?? '').replace(/\r\n/g, '\n').trim().slice(0, max) || null;
  }
  if (input.favorite_room_id !== undefined) {
    const id = Number(input.favorite_room_id) || null;
    out.favorite_room_id = id && get('SELECT 1 FROM rooms WHERE id = ?', id) ? id : null;
  }
  if (input.instagram !== undefined) {
    const h = String(input.instagram ?? '').trim().replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/[/?#].*$/, '').replace(/^@/, '');
    if (h && !/^[A-Za-z0-9._]{1,30}$/.test(h)) throw bad('That Instagram handle doesn\'t look right.');
    out.instagram = h || null;
  }
  const cols = Object.keys(out);
  if (cols.length) run(`UPDATE gamemasters SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...cols.map((c) => out[c]), gmId);
}

export const gmPhotoUrl = (gm, base = config.baseUrl.replace(/\/$/, '')) => (gm?.photo ? `${base}/${gm.photo}` : null);

// Everything shown on a game master's card. base: '' for pages on this site, else the full address (emails).
export function gmProfile(gmOrId, { base } = {}) {
  const gm = typeof gmOrId === 'object' ? gmOrId : get(`SELECT ${GM_FIELDS} FROM gamemasters WHERE id = ?`, gmOrId);
  if (!gm) return null;
  const room = gm.favorite_room_id ? get('SELECT name FROM rooms WHERE id = ?', gm.favorite_room_id)?.name : null;
  return {
    name: gm.name,
    photo: gmPhotoUrl(gm, base ?? config.baseUrl.replace(/\/$/, '')),
    tagline: gm.tagline || '',
    bio: gm.bio || '',
    funFact: gm.fun_fact || '',
    favoriteRoom: room || '',
    instagram: gm.instagram ? { handle: `@${gm.instagram}`, url: `https://instagram.com/${gm.instagram}` } : null,
    links: tipLinks(gm),
  };
}

const hasCard = (p) => Boolean(p && (p.photo || p.tagline || p.bio || p.funFact || p.favoriteRoom || p.instagram || p.links.length));

// The card for a game: { heading, profile, tipping } or null (no game master, or nothing filled in).
export function gmCardForGame(game, { base } = {}) {
  const r = getSettings().results;
  if (!game?.gamemaster_id) return null;
  const gm = get(`SELECT ${GM_FIELDS} FROM gamemasters WHERE id = ?`, game.gamemaster_id);
  if (!gm) return null;
  const profile = r.showGmCard === false ? null : gmProfile(gm, { base });
  const tipping = tippingForGame(game);
  if (!hasCard(profile) && !tipping) return null;
  return { heading: r.gmCardHeading || 'Your game master', profile: hasCard(profile) ? profile : { name: gm.name, links: [] }, tipping };
}
