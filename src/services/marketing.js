// Email marketing: audiences, rendering, a paced sender, automations, tracking and unsubscribes.
//
// - Only people who said yes to emails (marketing_opt_in), are adults, haven't unsubscribed and
//   whose address hasn't bounced are ever emailed.
// - Sending is paced: at most `perMinute` a minute, only between startHour and endHour, and never
//   past the daily limit minus what's kept back for waiver copies and results emails. A big
//   campaign simply carries on the next day.
// - Every email has an unsubscribe link and one-click List-Unsubscribe headers, plus the postal
//   address in the footer (CAN-SPAM).

import { all, get, run, tx, nowIso } from '../db.js';
import { config } from '../config.js';
import { getSettings, getValue, setValue } from '../settings.js';
import { sendMail, mailConfigured } from '../lib/mail.js';
import { todayYmd, addDays, nowHm } from '../lib/time.js';
import { randomToken, macFor } from '../lib/security.js';
import { wrapEmail, emailTheme } from '../lib/email-layout.js';

export const KINDS = ['campaign', 'birthday', 'winback'];
const parse = (s, fallback) => { try { return JSON.parse(s || ''); } catch { return fallback; } };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const unesc = (s) => String(s).replace(/&(amp|lt|gt|quot|#39);/g, (m, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[e]);
export const isHttpUrl = (u) => /^https?:\/\/[^\s<>"]+$/i.test(String(u || ''));

export function addMonths(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12), nm = (total % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

// ---------- audiences ----------

// Last visit: newest of the imported last game, games here, and waivers signed (else when they were added).
const LAST_VISIT = `COALESCE(NULLIF(MAX(
    COALESCE(c.prior_last_game, ''),
    COALESCE((SELECT MAX(g.date) FROM game_players gp JOIN games g ON g.id = gp.game_id WHERE gp.customer_id = c.id), ''),
    COALESCE((SELECT substr(MAX(s.signed_at), 1, 10) FROM signatures s WHERE s.customer_id = c.id), '')
  ), ''), substr(c.created_at, 1, 10))`;
const VISITS = `(c.prior_games + (SELECT COUNT(*) FROM game_players gp JOIN games g ON g.id = gp.game_id WHERE gp.customer_id = c.id AND g.date <= ?))`;
const PLAYED = (ids) => `(EXISTS (SELECT 1 FROM past_rooms p WHERE p.customer_id = c.id AND p.room_id IN (${ids.map(() => '?').join(',')}))
  OR EXISTS (SELECT 1 FROM game_players gp JOIN games g ON g.id = gp.game_id WHERE gp.customer_id = c.id AND g.room_id IN (${ids.map(() => '?').join(',')})))`;

// Who can be emailed at all.
export const ELIGIBLE = `c.is_minor = 0 AND c.marketing_opt_in = 1 AND c.unsubscribed_at IS NULL AND c.email_bounced_at IS NULL
  AND c.email LIKE '%_@_%._%'`;

export function normalizeAudience(a = {}) {
  a = a && typeof a === 'object' ? a : {};
  const int = (v, lo, hi) => { const n = Number(v); return v !== '' && v !== null && Number.isInteger(n) && n >= lo && n <= hi ? n : null; };
  const ids = (v) => (Array.isArray(v) ? [...new Set(v.map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 50) : []);
  const bm = a.birthdayMonth === 'this' || a.birthdayMonth === 'next' ? a.birthdayMonth : int(a.birthdayMonth, 1, 12) ?? '';
  return {
    lastVisit: ['any', 'within', 'notWithin'].includes(a.lastVisit) ? a.lastVisit : 'any',
    months: int(a.months, 1, 240) ?? 6,
    visits: ['any', 'first', 'repeat'].includes(a.visits) ? a.visits : 'any',
    played: ids(a.played),
    notPlayed: ids(a.notPlayed),
    birthdayMonth: bm,
    ageMin: int(a.ageMin, 18, 120),
    ageMax: int(a.ageMax, 18, 120),
    source: ['any', 'imported', 'new'].includes(a.source) ? a.source : 'any',
  };
}

function audienceWhere(aud, today = todayYmd()) {
  const a = normalizeAudience(aud);
  const where = [ELIGIBLE], params = [];
  if (a.lastVisit !== 'any') {
    where.push(`${LAST_VISIT} ${a.lastVisit === 'within' ? '>=' : '<'} ?`);
    params.push(addMonths(today, -a.months));
  }
  if (a.visits !== 'any') { where.push(`${VISITS} ${a.visits === 'first' ? '<= 1' : '>= 2'}`); params.push(today); }
  if (a.played.length) { where.push(PLAYED(a.played)); params.push(...a.played, ...a.played); }
  if (a.notPlayed.length) { where.push(`NOT ${PLAYED(a.notPlayed)}`); params.push(...a.notPlayed, ...a.notPlayed); }
  if (a.birthdayMonth !== '') {
    const m = a.birthdayMonth === 'this' ? Number(today.slice(5, 7)) : a.birthdayMonth === 'next' ? (Number(today.slice(5, 7)) % 12) + 1 : a.birthdayMonth;
    where.push(`substr(c.birthdate, 6, 2) = ?`); params.push(String(m).padStart(2, '0'));
  }
  if (a.ageMin !== null) { where.push('c.birthdate IS NOT NULL AND c.birthdate <= ?'); params.push(`${Number(today.slice(0, 4)) - a.ageMin}${today.slice(4)}`); }
  if (a.ageMax !== null) { where.push('c.birthdate IS NOT NULL AND c.birthdate > ?'); params.push(`${Number(today.slice(0, 4)) - a.ageMax - 1}${today.slice(4)}`); }
  if (a.source === 'imported') where.push(`(c.prior_games > 0 OR c.source = 'egg-import')`);
  if (a.source === 'new') where.push('EXISTS (SELECT 1 FROM signatures s WHERE s.customer_id = c.id)');
  return { where: where.join(' AND '), params, audience: a };
}

// People matching an audience, one per email address (the oldest record wins).
export function audienceList(aud, { extraWhere = '', extraParams = [], today = todayYmd(), withLastVisit = false } = {}) {
  const { where, params } = audienceWhere(aud, today);
  const rows = all(`SELECT c.id, c.first_name, c.last_name, c.email${withLastVisit ? `, ${LAST_VISIT} AS last_visit` : ''}
    FROM customers c WHERE ${where} ${extraWhere} ORDER BY c.id`, ...params, ...extraParams);
  const seen = new Set();
  return rows.filter((r) => { const k = r.email.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}

export function audienceSummary(aud) {
  const list = audienceList(aud);
  const optedIn = get(`SELECT COUNT(DISTINCT lower(c.email)) AS n FROM customers c WHERE ${ELIGIBLE}`).n;
  // A few names (spread through the list) so you can sanity-check who's in it.
  const step = Math.max(1, Math.floor(list.length / 6));
  const sample = list.filter((_, i) => i % step === 0).slice(0, 6).map((p) => ({ id: p.id, name: `${p.first_name} ${p.last_name}`.trim() }));
  return { count: list.length, optedIn, sample };
}

// ---------- rendering ----------

function vars(c, recipient, settings) {
  return {
    first_name: recipient?.first_name || '',
    last_name: recipient?.last_name || '',
    business: settings.business.name || '',
    website: settings.business.website || '',
    book_url: settings.results.bookUrl || settings.business.website || '',
  };
}

// {{first_name}} or {{first_name|there}} (with a fallback when it's empty).
export function merge(text, v) {
  return String(text || '').replace(/\{\{\s*(\w+)\s*(?:\|([^}]*))?\}\}/g, (m, k, fb) => {
    if (!(k in v)) return m;
    return v[k] || (fb ?? '').trim();
  });
}

// The body is plain text with a little formatting:
//   blank line = new paragraph   **bold**   [link text](https://...)   "- " list items
//   "# " a heading                [button: Book now](https://...) on its own line = a button
export function formatBody(text, { link = (u) => u, brand = '#6a3dc8' } = {}) {
  const inline = (s) => esc(s)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (m, t, u) => `<a href="${esc(link(unesc(u)))}" style="color:${brand};font-weight:600">${t}</a>`);
  const blocks = String(text || '').replace(/\r\n/g, '\n').split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
  return blocks.map((b) => {
    const btn = /^\[button:\s*([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/i.exec(b);
    if (btn) return button(btn[1], link(btn[2]), brand);
    const lines = b.split('\n');
    if (lines.every((l) => /^\s*[-*•]\s+/.test(l))) {
      return `<ul style="margin:0 0 16px;padding-left:22px;font-size:16px;line-height:1.55">${lines.map((l) => `<li style="margin:0 0 4px">${inline(l.replace(/^\s*[-*•]\s+/, ''))}</li>`).join('')}</ul>`;
    }
    if (lines.length === 1 && /^#\s+/.test(b)) return `<h2 style="margin:4px 0 10px;font-size:20px">${inline(b.replace(/^#\s+/, ''))}</h2>`;
    return `<p style="margin:0 0 16px;font-size:16px;line-height:1.55">${lines.map(inline).join('<br>')}</p>`;
  }).join('\n');
}

export function plainBody(text) {
  return String(text || '').replace(/\r\n/g, '\n')
    .replace(/^\[button:\s*([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/gim, '$1: $2')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1 ($2)')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/^#\s+/gm, '');
}

function button(label, url, brand, theme = null, style = 'solid', align = 'left') {
  const fg = theme ? theme.accentText : '#ffffff';
  const r = theme ? Math.min(8, theme.radius) : 8;
  const outline = style === 'outline';
  return `<table role="presentation" cellpadding="0" cellspacing="0" ${align === 'center' ? 'align="center" ' : ''}style="margin:6px ${align === 'center' ? 'auto' : '0'} 20px"><tr><td style="border-radius:${r}px;background:${outline ? 'transparent' : brand};${outline ? `border:2px solid ${brand};` : ''}">
    <a href="${esc(url)}" style="display:inline-block;padding:${outline ? '11px 20px' : '13px 22px'};font-size:16px;font-weight:700;color:${outline ? brand : fg};text-decoration:none;border-radius:${r}px">${esc(label)}</a></td></tr></table>`;
}

// ---------- email builder blocks ----------

export const BLOCK_TYPES = ['heading', 'text', 'image', 'button', 'coupon', 'room', 'callout', 'divider', 'spacer'];
const linkOk = (u) => !u || isHttpUrl(u) || /^\{\{\s*\w+\s*\}\}$/.test(u);

export function cleanBlocks(list) {
  if (!Array.isArray(list)) return [];
  const str = (v, n) => String(v ?? '').replace(/\r\n/g, '\n').slice(0, n);
  return list.slice(0, 40).map((b) => {
    if (!b || !BLOCK_TYPES.includes(b.type)) return null;
    const align = b.align === 'center' ? 'center' : 'left';
    switch (b.type) {
      case 'heading': return { type: 'heading', text: str(b.text, 200), size: b.size === 'medium' ? 'medium' : 'large', align };
      case 'text': return { type: 'text', text: str(b.text, 5000), align };
      case 'callout': return { type: 'callout', text: str(b.text, 1000) };
      case 'image': return { type: 'image', src: /^uploads\/[\w.-]+$/.test(b.src || '') ? b.src : '', alt: str(b.alt, 120), link: linkOk(b.link) ? str(b.link, 500) : '', width: b.width === 'medium' ? 'medium' : 'full' };
      case 'button': return { type: 'button', text: str(b.text, 60), url: linkOk(b.url) ? str(b.url, 500) : '', align, style: b.style === 'outline' ? 'outline' : 'solid' };
      case 'coupon': return { type: 'coupon', code: str(b.code, 40), caption: str(b.caption, 200) };
      case 'room': {
        const id = Number(b.room_id) || null;
        return { type: 'room', room_id: id && get('SELECT 1 FROM rooms WHERE id = ?', id) ? id : null, text: str(b.text, 500), button: str(b.button, 60) };
      }
      case 'spacer': return { type: 'spacer', size: ['small', 'medium', 'large'].includes(b.size) ? b.size : 'medium' };
      default: return { type: b.type };
    }
  }).filter(Boolean);
}

// The older single heading/body/button campaign as blocks.
export function legacyBlocks(c) {
  return [
    c.image && { type: 'image', src: c.image, alt: '', link: '', width: 'full' },
    c.heading && { type: 'heading', text: c.heading, size: 'large', align: 'left' },
    c.body && { type: 'text', text: c.body, align: 'left' },
    c.button_text && { type: 'button', text: c.button_text, url: c.button_url || '', align: 'left', style: 'solid' },
  ].filter(Boolean);
}

export function campaignBlocks(c) {
  const b = typeof c.blocks === 'string' ? parse(c.blocks, []) : c.blocks;
  return Array.isArray(b) && b.length ? b : legacyBlocks(c);
}

function renderBlocks(blocks, { v, track, brand, theme, asset, settings }) {
  const html = [], text = [];
  const r = Math.min(10, theme.radius);
  const m = (x) => merge(x, v);
  for (const b of blocks) {
    const al = b.align === 'center' ? 'center' : 'left';
    switch (b.type) {
      case 'heading': {
        const big = b.size !== 'medium';
        if (!m(b.text)) break;
        html.push(`<${big ? 'h1' : 'h2'} style="margin:4px 0 12px;font-size:${big ? 26 : 20}px;line-height:1.25;text-align:${al}">${esc(m(b.text))}</${big ? 'h1' : 'h2'}>`);
        text.push(m(b.text));
        break;
      }
      case 'text':
        if (!m(b.text)) break;
        html.push(`<div style="text-align:${al}">${formatBody(m(b.text), { link: track, brand })}</div>`);
        text.push(plainBody(m(b.text)));
        break;
      case 'callout':
        if (!m(b.text)) break;
        html.push(`<div style="margin:2px 0 18px;padding:14px 16px 2px;border-radius:${r}px;background:#f7f7f9;border-left:4px solid ${brand}">${formatBody(m(b.text), { link: track, brand })}</div>`);
        text.push(plainBody(m(b.text)));
        break;
      case 'image': {
        if (!b.src) break;
        const w = b.width === 'medium' ? 360 : 552;
        const img = `<img src="${esc(asset(b.src))}" alt="${esc(b.alt || '')}" width="${w}" style="display:block;width:100%;max-width:${w}px;height:auto;border:0;border-radius:${r}px;margin:0 auto">`;
        const link = m(b.link);
        html.push(`<div style="margin:0 0 18px">${link && isHttpUrl(link) ? `<a href="${esc(track(link))}">${img}</a>` : img}</div>`);
        break;
      }
      case 'button': {
        const url = m(b.url);
        if (!b.text || !isHttpUrl(url)) break;
        html.push(button(m(b.text), track(url), brand, theme, b.style, al));
        text.push(`${m(b.text)}: ${url}`);
        break;
      }
      case 'coupon':
        if (!m(b.code)) break;
        html.push(`<div style="margin:6px 0 20px;padding:18px;border:2px dashed ${brand};border-radius:${r}px;text-align:center">
          <div style="font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#6b6b73">${esc(m(b.caption) || 'Your code')}</div>
          <div style="margin-top:6px;font-size:30px;font-weight:800;letter-spacing:.1em;font-family:'Courier New',Courier,monospace;color:${brand}">${esc(m(b.code))}</div></div>`);
        text.push(`${m(b.caption) || 'Your code'}: ${m(b.code)}`);
        break;
      case 'room': {
        const room = b.room_id ? get('SELECT id, name, image FROM rooms WHERE id = ?', b.room_id) : null;
        if (!room) break;
        const book = settings.results.bookUrl || settings.business.website || '';
        html.push(`<div style="margin:4px 0 20px;border:1px solid #ececf0;border-radius:${r}px;overflow:hidden">
          ${room.image ? `<img src="${esc(asset(room.image))}" alt="${esc(room.name)}" width="552" style="display:block;width:100%;max-width:552px;height:auto;border:0">` : ''}
          <div style="padding:16px 18px 4px"><h2 style="margin:0 0 8px;font-size:20px">${esc(room.name)}</h2>
            ${m(b.text) ? formatBody(m(b.text), { link: track, brand }) : ''}
            ${book && isHttpUrl(book) ? button(m(b.button) || `Book ${room.name}`, track(book), brand, theme) : ''}</div></div>`);
        text.push(`${room.name}${m(b.text) ? `\n${plainBody(m(b.text))}` : ''}${book ? `\n${m(b.button) || 'Book'}: ${book}` : ''}`);
        break;
      }
      case 'divider': html.push('<hr style="border:0;border-top:1px solid #e7e7ec;margin:20px 0">'); break;
      case 'spacer': html.push(`<div style="height:${{ small: 8, medium: 20, large: 40 }[b.size] || 20}px;line-height:0;font-size:0">&nbsp;</div>`); break;
      default: break;
    }
  }
  return { html: html.join('\n'), text: text.filter(Boolean).join('\n\n') };
}

const base = () => config.baseUrl.replace(/\/$/, '');
export const unsubscribeUrl = (token) => `${base()}/u/${token}`;
export const openPixelUrl = (token) => `${base()}/m/o/${token}.gif`;
export const clickSig = (token, url) => macFor(`click|${token}|${url}`, 16);
export const clickUrl = (token, url) => `${base()}/m/c/${token}?u=${encodeURIComponent(url)}&s=${clickSig(token, url)}`;

// Renders one email. token: the send's token (tracking + unsubscribe); null for previews and tests.
// preview: links to images are relative (the admin page shows it in a frame).
export function renderEmail(c, { recipient = null, token = null, preview = false, settings = getSettings() } = {}) {
  const v = vars(c, recipient, settings);
  const theme = emailTheme(settings);
  const brand = theme.accent;
  const track = token ? (u) => clickUrl(token, u) : (u) => u;
  const asset = (rel) => (rel ? (preview ? `/${rel}` : `${base()}/${rel}`) : null);
  const subject = merge(c.subject, v).trim() || '(no subject)';
  const preheader = merge(c.preheader, v);
  const heading = merge(c.heading, v);
  const body = merge(c.body, v);
  const unsub = token ? unsubscribeUrl(token) : `${base()}/u/preview`;
  const image = asset(c.image);
  const btnUrl = merge(c.button_url, v);
  const showButton = c.button_text && isHttpUrl(btnUrl);
  const footer = merge(settings.marketing.footer, { ...v }).replaceAll('{business}', v.business);
  const address = settings.business.address || '';

  const built = renderBlocks(campaignBlocks(c), { v, track, brand, theme, asset: (rel) => asset(rel), settings });
  const html = wrapEmail({
    settings, title: subject, preheader, assetBase: preview ? '' : base(),
    content: built.html,
    footer: `${esc(footer)}<br>
    ${address ? `${esc(address).replace(/\n/g, ', ')}<br>` : ''}
    <a href="${esc(unsub)}" style="color:#6b6b73;text-decoration:underline">Unsubscribe</a>${v.website ? ` &middot; <a href="${esc(track(v.website))}" style="color:#6b6b73">${esc(v.website.replace(/^https?:\/\//, '').replace(/\/$/, ''))}</a>` : ''}`,
    after: token ? `<img src="${esc(openPixelUrl(token))}" width="1" height="1" alt="" style="display:block;border:0;width:1px;height:1px">` : '',
  });

  const text = [built.text, '--', footer, address.replace(/\n/g, ', '), `Unsubscribe: ${unsub}`].filter(Boolean).join('\n\n');

  const headers = token ? {
    'List-Unsubscribe': `<${unsub}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  } : {};
  return { subject, html, text, headers };
}

// ---------- campaigns ----------

export function campaignStats(id) {
  const s = get(`SELECT COUNT(*) AS total, SUM(status = 'queued') AS queued, SUM(status = 'sent') AS sent, SUM(status = 'failed') AS failed,
      SUM(status = 'skipped') AS skipped, SUM(opened_at IS NOT NULL) AS opened, SUM(clicked_at IS NOT NULL) AS clicked,
      SUM(unsubscribed_at IS NOT NULL) AS unsubscribed, MAX(sent_at) AS last_sent
    FROM campaign_sends WHERE campaign_id = ?`, id);
  const n = (k) => s[k] || 0;
  const pct = (a) => (n('sent') ? Math.round((a / n('sent')) * 100) : null);
  return {
    total: n('total'), queued: n('queued'), sent: n('sent'), failed: n('failed'), skipped: n('skipped'),
    opened: n('opened'), clicked: n('clicked'), unsubscribed: n('unsubscribed'),
    openRate: pct(n('opened')), clickRate: pct(n('clicked')), lastSent: s.last_sent,
  };
}

export function readCampaign(id) {
  const c = get('SELECT * FROM campaigns WHERE id = ?', id);
  if (!c) return null;
  return { ...c, audience: normalizeAudience(parse(c.audience, {})), options: parse(c.options, {}), blocks: campaignBlocks(c) };
}

// Snapshot the audience into the queue and start sending.
export function queueCampaign(id) {
  const c = readCampaign(id);
  if (!c || c.kind !== 'campaign') return 0;
  const people = audienceList(c.audience);
  tx(() => {
    for (const p of people) {
      run(`INSERT OR IGNORE INTO campaign_sends (campaign_id, customer_id, email, token) VALUES (?, ?, ?, ?)`, c.id, p.id, p.email, randomToken(18));
    }
    run(`UPDATE campaigns SET status = 'sending', started_at = COALESCE(started_at, ?), last_error = NULL, updated_at = ? WHERE id = ?`, nowIso(), nowIso(), c.id);
  });
  if (!people.length) finishIfDone(c.id);
  return people.length;
}

function finishIfDone(id) {
  const c = get('SELECT kind, status FROM campaigns WHERE id = ?', id);
  if (c?.kind !== 'campaign' || c.status !== 'sending') return;
  if (!get(`SELECT 1 FROM campaign_sends WHERE campaign_id = ? AND status = 'queued' LIMIT 1`, id)) {
    run(`UPDATE campaigns SET status = 'sent', finished_at = ?, updated_at = ? WHERE id = ?`, nowIso(), nowIso(), id);
  }
}

// ---------- automations ----------

// Each automation runs once a day (after the sending window opens) and queues today's people.
export function runAutomations(now = new Date(), { force = false } = {}) {
  const today = todayYmd(config.tz, now);
  const m = getSettings().marketing;
  if (!force) {
    if (getValue('marketing_auto_day') === today) return 0;
    if (Number(nowHm(config.tz, now).slice(0, 2)) < Number(m.startHour)) return 0;
    setValue('marketing_auto_day', today);
  }
  let queued = 0;
  for (const c of all(`SELECT id FROM campaigns WHERE kind IN ('birthday', 'winback') AND status = 'active'`).map((r) => readCampaign(r.id))) {
    if (c.kind === 'birthday') {
      const days = Math.min(30, Math.max(0, Number(c.options.daysBefore) || 0));
      const target = addDays(today, days);
      const md = target.slice(5);
      const leap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
      const mds = md === '02-28' && !leap(Number(target.slice(0, 4))) ? ['02-28', '02-29'] : [md];
      const people = audienceList(c.audience, { today, extraWhere: `AND substr(c.birthdate, 6, 5) IN (${mds.map(() => '?').join(',')})`, extraParams: mds });
      queued += enqueue(c.id, people.map((p) => [p, target.slice(0, 4)]));
    } else {
      // Win-back: their last visit was `months` ago (with a 14-day catch-up window). One email per lapse:
      // if they come back and lapse again, they get it again.
      const months = Math.min(60, Math.max(1, Number(c.options.months) || 6));
      const cutoff = addMonths(today, -months);
      const people = audienceList(c.audience, { today, withLastVisit: true, extraWhere: `AND ${LAST_VISIT} BETWEEN ? AND ?`, extraParams: [addDays(cutoff, -14), cutoff] });
      queued += enqueue(c.id, people.map((p) => [p, p.last_visit]));
    }
  }
  return queued;
}

function enqueue(campaignId, pairs) {
  let n = 0;
  tx(() => {
    for (const [p, period] of pairs) {
      n += Number(run(`INSERT OR IGNORE INTO campaign_sends (campaign_id, customer_id, email, token, period) VALUES (?, ?, ?, ?, ?)`,
        campaignId, p.id, p.email, randomToken(18), String(period)).changes);
    }
  });
  return n;
}

// ---------- sending ----------

export function sentLast24h(now = new Date()) {
  return get(`SELECT COUNT(*) AS n FROM email_log WHERE status = 'sent' AND created_at >= ?`, new Date(now.getTime() - 864e5).toISOString()).n;
}

export function sendingState(now = new Date()) {
  const m = getSettings().marketing;
  const limit = Math.max(0, Number(m.dailyLimit) - Number(m.reserve));
  const sent = sentLast24h(now);
  const hour = Number(nowHm(config.tz, now).slice(0, 2));
  const inWindow = hour >= Number(m.startHour) && hour < Number(m.endHour);
  return {
    configured: mailConfigured(),
    sentLast24h: sent,
    dailyLimit: Number(m.dailyLimit),
    reserve: Number(m.reserve),
    marketingBudget: Math.max(0, limit - sent),
    inWindow,
    startHour: Number(m.startHour),
    endHour: Number(m.endHour),
    backoffUntil: backoffUntil > now.getTime() ? new Date(backoffUntil).toISOString() : null,
  };
}

let backoffUntil = 0;
let busy = false;

// Sends the next few queued emails. Returns how many went out.
export async function sendBatch(now = new Date()) {
  const st = sendingState(now);
  if (!st.configured || !st.inWindow || st.marketingBudget <= 0 || backoffUntil > now.getTime()) return 0;
  const settings = getSettings();
  const max = Math.min(Math.max(1, Number(settings.marketing.perMinute) || 20), st.marketingBudget);
  // Automations first (birthdays are time-sensitive), then campaigns in the order they started.
  const batch = all(`
    SELECT s.*, c.kind FROM campaign_sends s JOIN campaigns c ON c.id = s.campaign_id
    WHERE s.status = 'queued' AND ((c.kind = 'campaign' AND c.status = 'sending') OR (c.kind <> 'campaign' AND c.status = 'active'))
    ORDER BY (c.kind = 'campaign'), c.started_at, s.id LIMIT ?`, max);
  let sent = 0;
  const touched = new Set();
  for (const s of batch) {
    touched.add(s.campaign_id);
    // Re-check: they may have unsubscribed (or been edited) since this was queued.
    const p = s.customer_id ? get(`SELECT c.* FROM customers c WHERE c.id = ? AND ${ELIGIBLE}`, s.customer_id) : null;
    if (!p || p.email.toLowerCase() !== s.email.toLowerCase()) {
      run(`UPDATE campaign_sends SET status = 'skipped', error = 'No longer subscribed' WHERE id = ?`, s.id);
      continue;
    }
    const c = readCampaign(s.campaign_id);
    const email = renderEmail(c, { recipient: p, token: s.token, settings });
    const r = await sendMail({ to: s.email, ...email, customerId: p.id, kind: c.kind === 'campaign' ? 'marketing' : `marketing_${c.kind}` });
    if (r.ok) {
      run(`UPDATE campaign_sends SET status = 'sent', sent_at = ?, attempts = attempts + 1, error = NULL WHERE id = ?`, nowIso(), s.id);
      sent++;
    } else if (r.recipient) {
      run(`UPDATE campaign_sends SET status = 'failed', attempts = attempts + 1, error = ? WHERE id = ?`, String(r.error).slice(0, 300), s.id);
      run(`UPDATE customers SET email_bounced_at = ? WHERE email = ? COLLATE NOCASE`, nowIso(), s.email);
    } else {
      // A problem with the server or login, not this address: leave it queued and wait a bit.
      const attempts = s.attempts + 1;
      run(`UPDATE campaign_sends SET attempts = ?, error = ?, status = ? WHERE id = ?`, attempts, String(r.error).slice(0, 300), attempts >= 5 ? 'failed' : 'queued', s.id);
      run(`UPDATE campaigns SET last_error = ? WHERE id = ?`, String(r.error || 'Sending failed').slice(0, 300), s.campaign_id);
      backoffUntil = now.getTime() + 10 * 60e3;
      break;
    }
  }
  for (const id of touched) finishIfDone(id);
  return sent;
}

export async function marketingTick(now = new Date()) {
  if (busy) return;
  busy = true;
  try {
    for (const c of all(`SELECT id FROM campaigns WHERE kind = 'campaign' AND status = 'scheduled' AND scheduled_at <= ?`, now.toISOString())) queueCampaign(c.id);
    runAutomations(now);
    await sendBatch(now);
  } catch (err) {
    console.error('marketing:', err.message);
  } finally {
    busy = false;
  }
}

export function startMarketing() {
  setInterval(() => marketingTick(), 60_000).unref();
  setTimeout(() => marketingTick(), 15_000).unref();
}

export function resetBackoff() { backoffUntil = 0; }

// ---------- tracking + unsubscribe (public links) ----------

export function sendByToken(token) {
  if (!/^[\w-]{10,64}$/.test(String(token || ''))) return null;
  return get(`SELECT s.*, c.name AS campaign_name FROM campaign_sends s JOIN campaigns c ON c.id = s.campaign_id WHERE s.token = ?`, token);
}

export function recordOpen(token) {
  run(`UPDATE campaign_sends SET opens = opens + 1, opened_at = COALESCE(opened_at, ?) WHERE token = ?`, nowIso(), token);
}

export function recordClick(token) {
  const now = nowIso();
  run(`UPDATE campaign_sends SET clicks = clicks + 1, clicked_at = COALESCE(clicked_at, ?), opened_at = COALESCE(opened_at, ?) WHERE token = ?`, now, now, token);
}

export function unsubscribe(token) {
  const s = sendByToken(token);
  if (!s) return null;
  const now = nowIso();
  tx(() => {
    run(`UPDATE customers SET marketing_opt_in = 0, unsubscribed_at = COALESCE(unsubscribed_at, ?), updated_at = ? WHERE email = ? COLLATE NOCASE`, now, now, s.email);
    run(`UPDATE campaign_sends SET unsubscribed_at = COALESCE(unsubscribed_at, ?) WHERE id = ?`, now, s.id);
    run(`UPDATE campaign_sends SET status = 'skipped', error = 'Unsubscribed' WHERE status = 'queued' AND email = ? COLLATE NOCASE`, s.email);
  });
  return s;
}

export function resubscribe(token) {
  const s = sendByToken(token);
  if (!s) return null;
  run(`UPDATE customers SET marketing_opt_in = 1, unsubscribed_at = NULL, updated_at = ? WHERE email = ? COLLATE NOCASE AND is_minor = 0`, nowIso(), s.email);
  run(`UPDATE campaign_sends SET unsubscribed_at = NULL WHERE id = ?`, s.id);
  return s;
}

export function isUnsubscribed(email) {
  return !!get(`SELECT 1 FROM customers WHERE email = ? COLLATE NOCASE AND unsubscribed_at IS NOT NULL LIMIT 1`, email);
}

// ---------- defaults for new campaigns / automations ----------

const BOOK = '{{book_url}}';
export const TEMPLATES = {
  campaign: {
    name: 'New campaign', subject: 'Something new at {{business}}',
    blocks: [
      { type: 'heading', text: 'Hi {{first_name|there}}!', size: 'large', align: 'left' },
      { type: 'text', text: "We've got something new we think you'll love.\n\nTell us what it is here, and why it's worth coming back for.\n\nSee you soon!", align: 'left' },
      { type: 'button', text: 'Book now', url: BOOK, align: 'left', style: 'solid' },
    ],
  },
  blank: { name: 'New campaign', subject: '', blocks: [{ type: 'heading', text: '', size: 'large', align: 'left' }, { type: 'text', text: '', align: 'left' }] },
  promo: {
    name: 'Promo code', subject: 'A little something for you, {{first_name|friend}}',
    blocks: [
      { type: 'heading', text: 'Your next escape is on us (well, 20% of it)', size: 'large', align: 'center' },
      { type: 'text', text: 'Thanks for being part of the {{business}} family. Here\'s a code for your next booking:', align: 'center' },
      { type: 'coupon', code: 'ESCAPE20', caption: 'Use this code when you book' },
      { type: 'button', text: 'Book a room', url: BOOK, align: 'center', style: 'solid' },
      { type: 'text', text: 'Valid until the end of the month. One per booking.', align: 'center' },
    ],
  },
  room: {
    name: 'Room spotlight', subject: 'Have you tried this one yet?',
    blocks: [
      { type: 'heading', text: 'Ready for a new challenge, {{first_name|friend}}?', size: 'large', align: 'left' },
      { type: 'text', text: 'If you haven\'t played it yet, this one is a fan favorite:', align: 'left' },
      { type: 'room', room_id: null, text: 'Describe the story and what makes it special.', button: '' },
    ],
  },
  announcement: {
    name: 'Announcement', subject: 'News from {{business}}',
    blocks: [
      { type: 'image', src: '', alt: '', link: '', width: 'full' },
      { type: 'heading', text: 'Big news!', size: 'large', align: 'left' },
      { type: 'text', text: 'Tell everyone what\'s happening.', align: 'left' },
      { type: 'callout', text: '**When:** Saturday, 10 am to 10 pm' },
      { type: 'button', text: 'Find out more', url: BOOK, align: 'left', style: 'solid' },
    ],
  },
  birthday: {
    name: 'Birthday email', subject: 'Happy birthday, {{first_name|friend}}! 🎉', options: { daysBefore: 7 },
    blocks: [
      { type: 'heading', text: 'Happy birthday, {{first_name|friend}}!', size: 'large', align: 'center' },
      { type: 'text', text: 'Everyone at {{business}} hopes you have a great one.\n\nCelebrate with your friends in one of our rooms. Mention this email when you book for a birthday treat.', align: 'center' },
      { type: 'button', text: 'Book a room', url: BOOK, align: 'center', style: 'solid' },
    ],
  },
  winback: {
    name: 'We miss you', subject: 'We miss you at {{business}}', options: { months: 6 },
    blocks: [
      { type: 'heading', text: "It's been a while, {{first_name|friend}}!", size: 'large', align: 'left' },
      { type: 'text', text: "It's been a while since your last escape. We'd love to see you again.\n\nHave you tried all our rooms? There may be a new challenge waiting for you.", align: 'left' },
      { type: 'button', text: 'Book your next escape', url: BOOK, align: 'left', style: 'solid' },
    ],
  },
};
export const LAYOUTS = [['campaign', 'Simple', 'A heading, a message and a button'], ['promo', 'Promo code', 'A coupon code to use when booking'],
  ['room', 'Room spotlight', 'Show off one room with its photo'], ['announcement', 'Announcement', 'A picture, news and the details'], ['blank', 'Blank', 'Start from scratch']];

export function createCampaign(kind = 'campaign', overrides = {}) {
  const t = (kind === 'campaign' && TEMPLATES[overrides.template]) || TEMPLATES[kind] || TEMPLATES.campaign;
  const name = overrides.name || t.name;
  return Number(run(`INSERT INTO campaigns (kind, name, subject, blocks, audience, options, status) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    kind, name, t.subject, JSON.stringify(t.blocks), JSON.stringify(normalizeAudience({})),
    JSON.stringify(t.options || {}), kind === 'campaign' ? 'draft' : 'off').lastInsertRowid);
}

// The two automations always exist (switched off until you turn them on).
export function ensureAutomations() {
  for (const kind of ['birthday', 'winback']) if (!get('SELECT 1 FROM campaigns WHERE kind = ?', kind)) createCampaign(kind);
}
