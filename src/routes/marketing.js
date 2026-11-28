// Email marketing routes.
//   marketingAdmin – mounted inside the admin API (after the login + staff guard, so admin-only)
//   marketingPublic – open/click tracking and the unsubscribe page, linked from the emails

import express, { Router } from 'express';
import { all, get, run, nowIso } from '../db.js';
import { config } from '../config.js';
import { getSettings, saveSettings } from '../settings.js';
import { mailConfigured, sendMail } from '../lib/mail.js';
import {
  KINDS, normalizeAudience, audienceSummary, renderEmail, readCampaign, campaignStats, queueCampaign, createCampaign,
  ensureAutomations, sendingState, resetBackoff, runAutomations, isHttpUrl, sendByToken, recordOpen, recordClick,
  clickSig, unsubscribe, resubscribe, marketingTick, cleanBlocks, campaignBlocks, LAYOUTS,
} from '../services/marketing.js';

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const marketingAdmin = Router();

function listRow(c) {
  return {
    id: c.id, kind: c.kind, name: c.name, subject: c.subject, status: c.status, scheduled_at: c.scheduled_at,
    started_at: c.started_at, finished_at: c.finished_at, updated_at: c.updated_at, last_error: c.last_error,
    stats: campaignStats(c.id),
  };
}

marketingAdmin.get('/', (req, res) => {
  ensureAutomations();
  const s = getSettings();
  const rows = all(`SELECT * FROM campaigns ORDER BY CASE status WHEN 'sending' THEN 0 WHEN 'scheduled' THEN 1 WHEN 'paused' THEN 2 WHEN 'draft' THEN 3 ELSE 4 END, updated_at DESC`);
  res.json({
    campaigns: rows.filter((c) => c.kind === 'campaign').map(listRow),
    automations: rows.filter((c) => c.kind !== 'campaign').map((c) => ({ ...listRow(c), options: readCampaign(c.id).options })),
    audience: audienceSummary({}),
    sending: sendingState(),
    settings: { ...s.marketing, address: s.business.address || '' },
    layouts: LAYOUTS,
    mailConfigured: mailConfigured(),
  });
});

marketingAdmin.put('/settings', (req, res) => {
  const b = req.body || {};
  const int = (v, lo, hi, name) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < lo || n > hi) throw bad(`${name} must be a whole number from ${lo} to ${hi}.`);
    return n;
  };
  const m = {};
  if (b.dailyLimit !== undefined) m.dailyLimit = int(b.dailyLimit, 1, 100000, 'Daily limit');
  if (b.reserve !== undefined) m.reserve = int(b.reserve, 0, 100000, 'Kept back');
  if (b.perMinute !== undefined) m.perMinute = int(b.perMinute, 1, 200, 'Per minute');
  if (b.startHour !== undefined) m.startHour = int(b.startHour, 0, 23, 'Start hour');
  if (b.endHour !== undefined) m.endHour = int(b.endHour, 1, 24, 'End hour');
  if (b.footer !== undefined) m.footer = str(b.footer, 400);
  const start = m.startHour ?? getSettings().marketing.startHour, end = m.endHour ?? getSettings().marketing.endHour;
  if (end <= start) throw bad('The sending window must end after it starts.');
  saveSettings({ marketing: m, ...(b.address !== undefined ? { business: { address: str(b.address, 300) } } : {}) });
  resetBackoff();
  res.json({ ok: true });
});

marketingAdmin.post('/audience', (req, res) => res.json(audienceSummary(req.body?.audience)));

marketingAdmin.post('/campaigns', (req, res) => {
  res.json({ id: createCampaign('campaign', { name: str(req.body?.name, 120) || undefined, template: str(req.body?.template, 20) || undefined }) });
});

marketingAdmin.get('/campaigns/:id', (req, res) => {
  const c = readCampaign(Number(req.params.id));
  if (!c) throw bad('Campaign not found.', 404);
  const recent = all(`SELECT s.id, s.email, s.status, s.error, s.sent_at, s.opened_at, s.clicked_at, s.unsubscribed_at, s.customer_id,
      cu.first_name, cu.last_name
    FROM campaign_sends s LEFT JOIN customers cu ON cu.id = s.customer_id
    WHERE s.campaign_id = ? AND s.status <> 'queued' ORDER BY COALESCE(s.sent_at, s.queued_at) DESC LIMIT 50`, c.id);
  res.json({ campaign: c, stats: campaignStats(c.id), recent, sending: sendingState(), audience: audienceSummary(c.audience) });
});

const EDITABLE_CAMPAIGN = ['draft', 'scheduled', 'paused'];

function cleanCampaign(b, existing) {
  const out = {};
  for (const [k, max] of [['name', 120], ['subject', 200], ['preheader', 200], ['heading', 200], ['button_text', 60]]) if (b[k] !== undefined) out[k] = str(b[k], max);
  if (b.body !== undefined) out.body = String(b.body ?? '').replace(/\r\n/g, '\n').slice(0, 20000);
  if (b.button_url !== undefined) {
    const u = str(b.button_url, 500);
    if (u && !isHttpUrl(u) && !/\{\{\s*\w+\s*\}\}/.test(u)) throw bad('The button link must start with https://');
    out.button_url = u;
  }
  if (b.image !== undefined) {
    if (b.image && !/^uploads\/[\w.-]+$/.test(b.image)) throw bad('Upload the image again.');
    out.image = b.image || null;
  }
  if (b.audience !== undefined) out.audience = JSON.stringify(normalizeAudience(b.audience));
  if (b.blocks !== undefined) out.blocks = JSON.stringify(cleanBlocks(b.blocks));
  if (b.options !== undefined && existing.kind !== 'campaign') {
    const o = { ...existing.options };
    if (existing.kind === 'birthday') o.daysBefore = Math.min(30, Math.max(0, Math.round(Number(b.options.daysBefore) || 0)));
    if (existing.kind === 'winback') o.months = Math.min(60, Math.max(1, Math.round(Number(b.options.months) || 6)));
    out.options = JSON.stringify(o);
  }
  if (out.name === '') throw bad('Give it a name.');
  return out;
}

marketingAdmin.put('/campaigns/:id', (req, res) => {
  const c = readCampaign(Number(req.params.id));
  if (!c) throw bad('Campaign not found.', 404);
  if (c.kind === 'campaign' && !EDITABLE_CAMPAIGN.includes(c.status)) throw bad('This campaign has already been sent. Duplicate it to send a new version.');
  const out = cleanCampaign(req.body || {}, c);
  const cols = Object.keys(out);
  if (cols.length) run(`UPDATE campaigns SET ${cols.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...cols.map((k) => out[k]), nowIso(), c.id);
  res.json({ ok: true });
});

marketingAdmin.post('/campaigns/:id/duplicate', (req, res) => {
  const c = readCampaign(Number(req.params.id));
  if (!c || c.kind !== 'campaign') throw bad('Campaign not found.', 404);
  const id = Number(run(`INSERT INTO campaigns (kind, name, subject, preheader, heading, body, button_text, button_url, image, audience, blocks)
    VALUES ('campaign', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, `${c.name} (copy)`.slice(0, 120), c.subject, c.preheader, c.heading, c.body,
  c.button_text, c.button_url, c.image, JSON.stringify(c.audience), JSON.stringify(c.blocks)).lastInsertRowid);
  res.json({ id });
});

marketingAdmin.delete('/campaigns/:id', (req, res) => {
  const c = readCampaign(Number(req.params.id));
  if (!c) throw bad('Campaign not found.', 404);
  if (c.kind !== 'campaign') throw bad('Automations can be switched off but not deleted.');
  if (c.status === 'sending') throw bad('Pause or cancel it first.');
  run('DELETE FROM campaigns WHERE id = ?', c.id);
  res.json({ ok: true });
});

// Preview of unsaved edits, shown in a frame on the editor.
marketingAdmin.post('/preview', (req, res) => {
  const c = readCampaign(Number(req.body?.id)) || { kind: 'campaign', options: {} };
  const draft = { ...c, ...cleanCampaign(req.body || {}, c) };
  const sample = { first_name: str(req.body?.sampleName, 40) || 'Alex', last_name: '' };
  const email = renderEmail(draft, { recipient: sample, preview: true });
  res.json({ subject: email.subject, html: email.html, text: email.text });
});

marketingAdmin.post('/campaigns/:id/test', async (req, res) => {
  const c = readCampaign(Number(req.params.id));
  if (!c) throw bad('Campaign not found.', 404);
  if (!mailConfigured()) throw bad('Email sending isn\'t set up yet (Setup → Email).');
  const to = str(req.body?.to, 200);
  if (!EMAIL_RE.test(to)) throw bad('Enter the email address to send the test to.');
  const email = renderEmail(c, { recipient: { first_name: str(req.body?.name, 40) || 'Alex' } });
  const r = await sendMail({ to, subject: `[Test] ${email.subject}`, html: email.html, text: email.text, kind: 'marketing_test' });
  if (!r.ok) throw bad(r.skipped ? 'Email sending isn\'t set up yet.' : `The test didn't send: ${String(r.error).slice(0, 200)}`);
  res.json({ ok: true });
});

function readyToSend(c) {
  const s = getSettings();
  if (!mailConfigured()) throw bad('Email sending isn\'t set up yet (Setup → Email).');
  if (!s.business.address) throw bad('Add your postal address under Marketing → Settings first. The law (CAN-SPAM) requires it in marketing emails.');
  if (!c.subject.trim()) throw bad('Add a subject line.');
  const blocks = campaignBlocks(c);
  if (!blocks.some((x) => (x.text || x.code || x.src || x.room_id || '').toString().trim())) throw bad('Write the email first.');
}

// when: 'now' or an ISO date-time in the future.
marketingAdmin.post('/campaigns/:id/send', (req, res) => {
  const c = readCampaign(Number(req.params.id));
  if (!c || c.kind !== 'campaign') throw bad('Campaign not found.', 404);
  if (!['draft', 'scheduled', 'paused'].includes(c.status)) throw bad('This campaign has already been sent.');
  readyToSend(c);
  if (!audienceSummary(c.audience).count) throw bad('Nobody matches this audience. Loosen the filters.');
  const when = req.body?.when;
  if (when && when !== 'now') {
    const t = new Date(when);
    if (Number.isNaN(t.getTime())) throw bad('Choose a date and time.');
    if (t.getTime() < Date.now() + 60e3) throw bad('Choose a time in the future, or send now.');
    if (t.getTime() > Date.now() + 365 * 864e5) throw bad('Choose a time within the next year.');
    run(`UPDATE campaigns SET status = 'scheduled', scheduled_at = ?, updated_at = ? WHERE id = ?`, t.toISOString(), nowIso(), c.id);
    return res.json({ ok: true, scheduled: t.toISOString() });
  }
  const queued = c.status === 'paused'
    ? (run(`UPDATE campaigns SET status = 'sending', last_error = NULL, updated_at = ? WHERE id = ?`, nowIso(), c.id), campaignStats(c.id).queued)
    : queueCampaign(c.id);
  resetBackoff();
  marketingTick().catch(() => {});
  res.json({ ok: true, queued });
});

marketingAdmin.post('/campaigns/:id/pause', (req, res) => {
  const c = readCampaign(Number(req.params.id));
  if (!c || c.kind !== 'campaign') throw bad('Campaign not found.', 404);
  if (c.status !== 'sending') throw bad('Only a campaign that is sending can be paused.');
  run(`UPDATE campaigns SET status = 'paused', updated_at = ? WHERE id = ?`, nowIso(), c.id);
  res.json({ ok: true });
});

// Cancel: a scheduled campaign goes back to draft; a sending/paused one stops for good.
marketingAdmin.post('/campaigns/:id/cancel', (req, res) => {
  const c = readCampaign(Number(req.params.id));
  if (!c || c.kind !== 'campaign') throw bad('Campaign not found.', 404);
  if (c.status === 'scheduled') run(`UPDATE campaigns SET status = 'draft', scheduled_at = NULL, updated_at = ? WHERE id = ?`, nowIso(), c.id);
  else if (['sending', 'paused'].includes(c.status)) {
    run(`UPDATE campaign_sends SET status = 'skipped', error = 'Campaign cancelled' WHERE campaign_id = ? AND status = 'queued'`, c.id);
    run(`UPDATE campaigns SET status = 'cancelled', finished_at = ?, updated_at = ? WHERE id = ?`, nowIso(), nowIso(), c.id);
  } else throw bad('Nothing to cancel.');
  res.json({ ok: true });
});

// Automations: on/off.
marketingAdmin.post('/campaigns/:id/automation', (req, res) => {
  const c = readCampaign(Number(req.params.id));
  if (!c || c.kind === 'campaign') throw bad('Automation not found.', 404);
  const on = Boolean(req.body?.active);
  if (on) readyToSend(c);
  run(`UPDATE campaigns SET status = ?, started_at = COALESCE(started_at, ?), updated_at = ? WHERE id = ?`, on ? 'active' : 'off', nowIso(), nowIso(), c.id);
  if (!on) run(`UPDATE campaign_sends SET status = 'skipped', error = 'Automation switched off' WHERE campaign_id = ? AND status = 'queued'`, c.id);
  res.json({ ok: true });
});

// How many people an automation would email today / roughly per month.
marketingAdmin.get('/campaigns/:id/automation-preview', (req, res) => {
  const c = readCampaign(Number(req.params.id));
  if (!c || c.kind === 'campaign') throw bad('Automation not found.', 404);
  const today = all(`SELECT COUNT(*) AS n FROM campaign_sends WHERE campaign_id = ? AND substr(queued_at, 1, 10) = substr(?, 1, 10)`, c.id, nowIso())[0].n;
  res.json({ queuedToday: today, stats: campaignStats(c.id) });
});

marketingAdmin.post('/run-automations', (req, res) => {
  res.json({ queued: runAutomations(new Date(), { force: true }) });
});

// ---------- public: tracking + unsubscribe ----------

export const marketingPublic = Router();

const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

marketingPublic.get('/m/o/:file', (req, res) => {
  const token = String(req.params.file).replace(/\.gif$/, '');
  if (sendByToken(token)) recordOpen(token);
  res.set({ 'Content-Type': 'image/gif', 'Cache-Control': 'no-store, max-age=0' });
  res.send(GIF);
});

marketingPublic.get('/m/c/:token', (req, res) => {
  const url = String(req.query.u || ''), sig = String(req.query.s || '');
  const ok = isHttpUrl(url) && sig === clickSig(req.params.token, url);
  if (ok && sendByToken(req.params.token)) recordClick(req.params.token);
  res.redirect(302, ok ? url : (getSettings().business.website || '/'));
});

function page(title, inner) {
  const s = getSettings();
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)} - ${esc(s.business.name)}</title><link rel="stylesheet" href="/legal.css"></head>
<body><header>${esc(s.business.name)}</header><main class="narrow">${inner}</main></body></html>`;
}
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const mask = (email) => email.replace(/^(.)(.*)(@.*)$/, (m, a, b, d) => `${a}${'•'.repeat(Math.min(6, b.length))}${d}`);

marketingPublic.get('/u/:token', (req, res) => {
  const s = sendByToken(req.params.token);
  const name = getSettings().business.name;
  if (!s) {
    return res.status(req.params.token === 'preview' ? 200 : 404).send(page('Unsubscribe', req.params.token === 'preview'
      ? '<h1>Unsubscribe</h1><p>This is where people unsubscribe. In a real email the link is personal, so one click unsubscribes them.</p>'
      : '<h1>Link not recognised</h1><p class="muted">This unsubscribe link isn\'t valid any more. Reply to any of our emails and we\'ll take you off the list.</p>'));
  }
  const gone = !!get('SELECT 1 FROM customers WHERE email = ? COLLATE NOCASE AND unsubscribed_at IS NOT NULL LIMIT 1', s.email);
  res.send(page('Unsubscribe', gone
    ? `<h1>You're unsubscribed</h1><p>${esc(mask(s.email))} won't get marketing emails from ${esc(name)} any more.</p>
       <form method="post" action="/u/${esc(s.token)}/resubscribe"><button class="btn-light" type="submit">Oops, resubscribe me</button></form>`
    : `<h1>Unsubscribe?</h1><p>Stop marketing emails from ${esc(name)} to <b>${esc(mask(s.email))}</b>.</p>
       <form method="post" action="/u/${esc(s.token)}"><button type="submit">Unsubscribe</button></form>
       <p class="muted small">You'll still get emails you ask for, like your signed waiver and team photos.</p>`));
});

// One-click unsubscribe (List-Unsubscribe-Post from mail apps) and the button above.
marketingPublic.post('/u/:token', express.urlencoded({ extended: false, limit: '2kb' }), (req, res) => {
  const s = unsubscribe(req.params.token);
  if (!s) return res.status(404).send(page('Unsubscribe', '<h1>Link not recognised</h1>'));
  if (req.body?.['List-Unsubscribe'] === 'One-Click') return res.status(200).send('Unsubscribed');
  res.redirect(303, `/u/${encodeURIComponent(s.token)}`);
});

marketingPublic.post('/u/:token/resubscribe', (req, res) => {
  const s = resubscribe(req.params.token);
  if (!s) return res.status(404).send(page('Resubscribe', '<h1>Link not recognised</h1>'));
  res.send(page('Resubscribed', `<h1>You're back on the list</h1><p>Thanks! ${esc(mask(s.email))} will get our emails again.</p>`));
});

export { KINDS };
