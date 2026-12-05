// Admin API. Everything except /login needs a session (see auth.js).

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { Router } from 'express';
import QRCode from 'qrcode';
import { config } from '../config.js';
import { all, get, run, tx, nowIso } from '../db.js';
import { getSettings, saveSettings, DEFAULTS, DEFAULT_QUESTIONS, CUSTOM_TYPES } from '../settings.js';
import { todayYmd, isYmd, isHm } from '../lib/time.js';
import { rateLimit, failureLimiter, encryptSecret } from '../lib/security.js';
import { mailConfigured, sendWaiverCopy, smtpConfig, sendTestEmail } from '../lib/mail.js';
import {
  login, logout, requireAdmin, listAdmins, createAdmin, updateAdmin, setAdminPassword, checkPassword, adminCount, signOutEverywhere, ROLES,
} from '../auth.js';
import { listWaivers, getWaiver, createWaiver, saveVersion, setDefault, deleteWaiver } from '../services/waivers.js';
import { GAME_LIST_SQL, gameDetail, addPlayer, removePlayer, movePlayer, slotsFor, addGamePhoto } from '../services/games.js';
import { CUSTOMER_FIELDS, customerStats } from '../services/customers.js';
import {
  syncCalendar, syncStatus, startBookingSync, webhookToken, regenerateWebhookToken, rematchRooms, sendInvite, cancelBooking, groupLink,
} from '../services/bookings.js';
import { importTargets, previewImport, runImport, recentImports } from '../services/importer.js';
import { ensureGameToken, gameRank, achievementsFor } from '../services/leaderboard.js';
import { gmEditLink, saveTips, tipsForGame, savePayments, tipPageUrl } from '../services/gamemasters.js';
import { statsReportAsync, clearStatsCache } from '../services/stats-runner.js';
import { socialSummary, postGame, gameSocial } from '../services/social.js';
import { gameInsights } from '../services/insights.js';
import { gameRatings } from '../services/reviews.js';
import { afterComplete, queueData, overdueCount, clearEmptyEarlier, sendQueueReport, reportRecipients } from '../services/queue.js';
import { socialAdmin } from './social.js';
import { discordAdmin } from './discord.js';
import { marketingAdmin } from './marketing.js';
import { saveOriginal, deletePhotoFiles, framedFile, thumbFile, plainFile, overlayKey, overlayPreview, photoAbs, overlaySettings, editorInfo, cleanBox, clearPhotoRenders, photoVersion, FILLS, FITS } from '../lib/photos.js';
import { sendResults, resultsRecipients, buildResultsEmail } from '../services/results.js';
import { clearIconCache } from '../lib/icons.js';
import { WORDING, LEGACY, allWording, cleanWording } from '../wording.js';
import {
  googleStatus, saveCredentials, authUrl, handleCallback, disconnect, createSession, sessionStatus, pickedItems, downloadItem, deleteSession,
} from '../services/google.js';

export const adminApi = Router();

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const num = (v) => (v === '' || v === null || v === undefined ? null : Number(v));
const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);

// ---------- auth ----------

// Wrong passwords are limited three ways (right ones never count):
//   same computer + username   5 in 15 minutes   someone fumbling their own password gets a few goes
//   same computer, any names   20 in 15 minutes  one computer trying many accounts
//   same username, anywhere    30 in an hour     many computers guessing one account's password
// Kept in memory, so a restart (e.g. a deploy) clears them.
const LOGIN_LIMITS = [
  { name: 'pair', key: (ip, user) => `${ip}|${user}`, limiter: failureLimiter({ windowMs: 15 * 60e3, max: 5 }), wait: 'Wait 15 minutes and try again' },
  { name: 'ip', key: (ip) => ip, limiter: failureLimiter({ windowMs: 15 * 60e3, max: 20 }), wait: 'Wait 15 minutes and try again' },
  { name: 'user', key: (ip, user) => user, limiter: failureLimiter({ windowMs: 60 * 60e3, max: 30 }), wait: 'This login is paused for up to an hour' },
];

adminApi.post('/login', rateLimit({ windowMs: 60_000, max: 30 }), async (req, res) => {
  const user = String(req.body?.username || '').trim().toLowerCase();
  const ip = req.ip || 'unknown';
  const hit = LOGIN_LIMITS.find((l) => l.limiter.blocked(l.key(ip, user)));
  if (hit) return res.status(429).json({ error: `Too many wrong passwords. ${hit.wait}, or ask an admin to reset your password.` });
  const admin = await login(res, req.body?.username, req.body?.password);
  if (!admin) {
    for (const l of LOGIN_LIMITS) {
      l.limiter.fail(l.key(ip, user));
      if (l.limiter.blocked(l.key(ip, user))) console.warn(`[security] Login paused (${l.name}): too many wrong passwords for "${user.slice(0, 40).replace(/[^\x20-\x7e]/g, '?')}" from ${ip}`);
    }
    return res.status(401).json({ error: 'Wrong username or password.' });
  }
  LOGIN_LIMITS[0].limiter.clear(LOGIN_LIMITS[0].key(ip, user));
  res.json({ admin });
});

adminApi.post('/logout', (req, res) => {
  logout(req, res);
  res.json({ ok: true });
});

adminApi.use(requireAdmin);

// What a staff login may do: run games and look after customers. Everything else
// (setup, stats, marketing, imports, exports, logins) is admin-only. Checked here on
// the server; the admin pages also hide what staff can't use.
const STAFF_ROUTES = [
  ['GET', /^\/(me|today|queue|queue-count|games|rooms|gamemasters|referrals|settings|customers|signatures|qr\.svg)$/],
  ['POST', /^\/queue\/clear-empty$/],
  ['GET', /^\/games\/\d+$/],
  ['POST', /^\/games$/],
  ['PUT', /^\/games\/\d+$/],
  ['DELETE', /^\/games\/\d+$/],
  ['POST', /^\/games\/\d+\/(players|photos|results|remove|social)$/],
  ['DELETE', /^\/games\/\d+\/players\/\d+$/],
  ['POST', /^\/games\/\d+\/players\/\d+\/move$/],
  ['PUT', /^\/photos\/\d+$/],
  ['DELETE', /^\/photos\/\d+$/],
  ['GET', /^\/photos\/\d+\/image$/],
  ['GET', /^\/photos\/\d+\/edit$/],
  ['PUT', /^\/photos\/\d+\/edit$/],
  ['GET', /^\/customers\/\d+$/],
  ['PUT', /^\/customers\/\d+$/],
  ['GET', /^\/signatures\/[\w-]+\/pdf$/],
  ['POST', /^\/signatures\/[\w-]+\/(assign|email)$/],
  ['POST', /^\/bookings\/\d+\/invite$/],
  ['POST', /^\/google\/sessions$/],
  ['GET', /^\/google\/sessions\/[^/]+$/],
  ['POST', /^\/google\/sessions\/[^/]+\/import$/],
  ['PUT', /^\/account\/password$/],
];

export function staffAllowed(method, urlPath) {
  const m = method === 'HEAD' ? 'GET' : method;
  return STAFF_ROUTES.some(([verb, re]) => verb === m && re.test(urlPath));
}

adminApi.use((req, res, next) => {
  if (req.admin.role === 'admin' || staffAllowed(req.method, req.path)) return next();
  res.status(403).json({ error: 'Only admins can do that. Ask an admin if you need it.' });
});

adminApi.get('/me', (req, res) => res.json({ admin: req.admin, baseUrl: config.baseUrl, today: todayYmd(), business: getSettings().business.name, testMode: config.testMode }));

// Server health for the admin and the stress test: memory, and how long requests had to wait
// for the server (event-loop delay) since the last reset.
const loopDelay = monitorEventLoopDelay({ resolution: 10 });
loopDelay.enable();
adminApi.get('/metrics', (req, res) => {
  const m = process.memoryUsage();
  const ms = (ns) => Math.round(ns / 1e5) / 10;
  const out = {
    testMode: config.testMode,
    uptimeSeconds: Math.round(process.uptime()),
    memoryMB: { rss: Math.round(m.rss / 1e6), heap: Math.round(m.heapUsed / 1e6), external: Math.round(m.external / 1e6) },
    eventLoopMs: { p50: ms(loopDelay.percentile(50)), p99: ms(loopDelay.percentile(99)), max: ms(loopDelay.max) },
  };
  if (req.query.reset) loopDelay.reset();
  res.json(out);
});

// Anyone logged in can change their own password (needs the current one).
adminApi.put('/account/password', rateLimit({ windowMs: 60_000, max: 5, message: 'Too many tries. Wait a minute.' }), async (req, res) => {
  const current = String(req.body?.current || ''), password = String(req.body?.password || '');
  if (!(await checkPassword(req.admin.id, current))) throw bad('Your current password is wrong.');
  if (password.length < 10) throw bad('Passwords need at least 10 characters.');
  if (password === current) throw bad('Choose a password different from your current one.');
  await setAdminPassword(req.admin.id, password, req); // signs out your other devices, keeps this one
  res.json({ ok: true });
});

// ---------- uploads (room images, logo) ----------

function saveUpload(dataUrl) {
  const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw bad('Please choose a PNG, JPG or WebP image.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 4 * 1024 * 1024) throw bad('Images must be under 4 MB.');
  const rel = `uploads/${crypto.randomBytes(8).toString('hex')}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
  fs.mkdirSync(path.join(config.dataDir, 'uploads'), { recursive: true });
  fs.writeFileSync(path.join(config.dataDir, rel), buf);
  return rel;
}

// ---------- dashboard / today ----------

adminApi.get('/today', (req, res) => {
  const date = isYmd(req.query.date) ? req.query.date : todayYmd();
  const rooms = all('SELECT id, name FROM rooms WHERE active = 1 ORDER BY sort, name');
  const games = all(`${GAME_LIST_SQL} WHERE g.date = ? ORDER BY g.time`, date);
  const schedule = rooms.map((r) => ({
    room: r,
    slots: slotsFor(r.id, date).map((t) => ({ time: t, game: games.find((g) => g.room_id === r.id && g.time === t) || null })),
  }));
  const unassigned = get(`SELECT COUNT(*) AS n FROM signatures WHERE game_id IS NULL AND substr(signed_at, 1, 10) >= ?`, date).n;
  const signedToday = get(`SELECT COUNT(*) AS n FROM signatures s JOIN games g ON g.id = s.game_id WHERE g.date = ?`, date).n;
  res.json({ date, schedule, unassigned, signedToday });
});

// ---------- rooms + time slots ----------

adminApi.get('/rooms', (req, res) => {
  res.json(all(`SELECT r.*, (SELECT COUNT(*) FROM time_slots t WHERE t.room_id = r.id) AS slot_count FROM rooms r ORDER BY r.sort, r.name`));
});

function roomBody(b) {
  const name = str(b.name, 80);
  if (!name) throw bad('Room name is required.');
  return { name, capacity: Math.max(1, Math.min(100, Number(b.capacity) || 10)), waiver_id: num(b.waiver_id), active: b.active === false ? 0 : 1, sort: Number(b.sort) || 0 };
}

adminApi.post('/rooms', (req, res) => {
  const r = roomBody(req.body);
  const id = Number(run('INSERT INTO rooms (name, capacity, waiver_id, active, sort) VALUES (?, ?, ?, ?, ?)', r.name, r.capacity, r.waiver_id, r.active, r.sort).lastInsertRowid);
  res.json({ id });
});

adminApi.put('/rooms/:id', (req, res) => {
  const r = roomBody(req.body);
  run('UPDATE rooms SET name = ?, capacity = ?, waiver_id = ?, active = ?, sort = ? WHERE id = ?', r.name, r.capacity, r.waiver_id, r.active, r.sort, req.params.id);
  res.json({ ok: true });
});

adminApi.post('/rooms/:id/image', (req, res) => {
  const rel = saveUpload(req.body?.dataUrl);
  run('UPDATE rooms SET image = ? WHERE id = ?', rel, req.params.id);
  res.json({ image: rel });
});

adminApi.delete('/rooms/:id', (req, res) => {
  const used = get('SELECT COUNT(*) AS n FROM games WHERE room_id = ?', req.params.id).n;
  if (used) {
    run('UPDATE rooms SET active = 0 WHERE id = ?', req.params.id);
    return res.json({ ok: true, archived: true });
  }
  run('DELETE FROM rooms WHERE id = ?', req.params.id);
  res.json({ ok: true });
});

adminApi.get('/rooms/:id/slots', (req, res) => {
  const days = [[], [], [], [], [], [], []];
  for (const s of all('SELECT weekday, time FROM time_slots WHERE room_id = ? ORDER BY time', req.params.id)) days[s.weekday].push(s.time);
  res.json({ days });
});

// Body: { days: [[times for Sun], [Mon], ...] } — replaces all slots for the room.
adminApi.put('/rooms/:id/slots', (req, res) => {
  const days = req.body?.days;
  if (!Array.isArray(days) || days.length !== 7) throw bad('Expected 7 days of times.');
  tx(() => {
    run('DELETE FROM time_slots WHERE room_id = ?', req.params.id);
    days.forEach((times, wd) => {
      for (const t of new Set(times)) {
        if (!isHm(t)) throw bad(`"${t}" is not a valid time.`);
        run('INSERT INTO time_slots (room_id, weekday, time) VALUES (?, ?, ?)', req.params.id, wd, t);
      }
    });
  });
  res.json({ ok: true });
});

// ---------- waivers ----------

adminApi.get('/waivers', (req, res) => res.json(listWaivers()));

adminApi.get('/waivers/:id', (req, res) => {
  const w = getWaiver(req.params.id);
  if (!w) throw bad('Waiver not found.', 404);
  res.json(w);
});

adminApi.get('/waiver-versions/:id', (req, res) => {
  const v = get('SELECT * FROM waiver_versions WHERE id = ?', req.params.id);
  if (!v) throw bad('Version not found.', 404);
  res.json(v);
});

adminApi.post('/waivers', (req, res) => {
  const b = req.body || {};
  const name = str(b.name, 80);
  if (!name) throw bad('Waiver name is required.');
  const id = createWaiver({ name, body: b.body, guardian_text: b.guardian_text, esign_text: b.esign_text }, req.admin.username);
  res.json({ id });
});

adminApi.put('/waivers/:id', (req, res) => {
  const b = req.body || {};
  if (!get('SELECT 1 FROM waivers WHERE id = ?', req.params.id)) throw bad('Waiver not found.', 404);
  if (b.name !== undefined) {
    const name = str(b.name, 80);
    if (!name) throw bad('Waiver name is required.');
    run('UPDATE waivers SET name = ? WHERE id = ?', name, req.params.id);
  }
  const versionId = saveVersion(Number(req.params.id), { body: b.body, guardian_text: b.guardian_text, esign_text: b.esign_text }, req.admin.username);
  res.json({ ok: true, versionId });
});

adminApi.post('/waivers/:id/default', (req, res) => {
  setDefault(Number(req.params.id));
  res.json({ ok: true });
});

adminApi.delete('/waivers/:id', (req, res) => {
  deleteWaiver(Number(req.params.id));
  res.json({ ok: true });
});

// ---------- settings ----------

// Settings as the browser sees them: the stored SMTP password never leaves the server.
function publicSettings(s = getSettings()) {
  const { smtpPassEnc, ...email } = s.email;
  const { clientSecretEnc, refreshTokenEnc, ...google } = s.google;
  const { appSecretEnc, pageTokenEnc, ...social } = s.social;
  const { botTokenEnc, ...discord } = s.discord;
  return {
    ...s,
    email: { ...email, passSet: Boolean(smtpPassEnc) },
    google: { ...google, secretSet: Boolean(clientSecretEnc), connected: Boolean(refreshTokenEnc) },
    social: { ...social, secretSet: Boolean(appSecretEnc), connected: Boolean(pageTokenEnc) },
    discord: { ...discord, botTokenSet: Boolean(botTokenEnc) },
  };
}

adminApi.get('/settings', (req, res) => {
  res.json({ settings: publicSettings(), mailConfigured: mailConfigured(), baseUrl: config.baseUrl });
});

// ---------- email (sending service) ----------

adminApi.get('/settings/email', (req, res) => {
  const c = smtpConfig();
  res.json({
    email: publicSettings().email,
    configured: mailConfigured(),
    source: c.source, // 'admin' (this page), 'server' (SMTP_* env vars) or null
    serverHasSmtp: Boolean(config.smtp.host),
  });
});

adminApi.put('/settings/email', (req, res) => {
  const b = req.body || {};
  const cur = getSettings().email;
  const host = str(b.smtpHost, 200).toLowerCase();
  if (host && !/^[a-z0-9.-]+$/.test(host)) throw bad('The SMTP server should look like smtp-relay.brevo.com');
  const from = str(b.fromAddress, 200).toLowerCase();
  if (from && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(from)) throw bad('The From address should be an email address.');
  if (host && !from) throw bad('Add the From address (the address your emails come from).');
  const user = str(b.smtpUser, 200);
  if (/brevo\.com$|sendinblue\.com$/.test(host) && user && !user.includes('@')) {
    throw bad('For Brevo, the username is the "Login" shown in Brevo under SMTP & API → SMTP. It looks like 1a2b3c001@smtp-brevo.com (or your Brevo account email).');
  }
  if (typeof b.smtpPass === 'string' && /^xkeysib-/.test(b.smtpPass.trim())) {
    throw bad('That is a Brevo API key (xkeysib-…). Use an SMTP key instead: Brevo → SMTP & API → SMTP → Generate a new SMTP key (starts with xsmtpsib-).');
  }
  const replyTo = str(b.replyTo, 200);
  if (replyTo && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(replyTo)) throw bad('The reply-to address should be an email address.');
  let passEnc = cur.smtpPassEnc;
  if (b.clearPass || !host) passEnc = '';
  else if (typeof b.smtpPass === 'string' && b.smtpPass.trim()) passEnc = encryptSecret(b.smtpPass.trim());
  saveSettings({
    email: {
      smtpHost: host,
      smtpPort: Math.max(1, Math.min(65535, Number(b.smtpPort) || 587)),
      smtpSecure: Boolean(b.smtpSecure),
      smtpUser: user,
      smtpPassEnc: passEnc,
      fromAddress: from,
      fromName: str(b.fromName, 100) || getSettings().business.name,
      replyTo,
      ...(b.copySubject !== undefined ? { copySubject: str(b.copySubject, 200) || DEFAULTS.email.copySubject } : {}),
    },
  });
  res.json({ ok: true, configured: mailConfigured() });
});

adminApi.post('/settings/email/test', rateLimit({ windowMs: 60_000, max: 5, message: 'Too many test emails. Wait a minute.' }), async (req, res) => {
  const to = str(req.body?.to, 200);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(to)) throw bad('Enter the address to send the test to.');
  const r = await sendTestEmail(to);
  if (!r.ok) throw bad(r.error);
  res.json({ ok: true });
});

adminApi.put('/settings', (req, res) => {
  const b = req.body || {};
  if (b.email) delete b.email.smtpPassEnc; // only set through PUT /settings/email
  delete b.google; // only through the /google routes
  delete b.social; // only through the /social routes
  delete b.discord; // only through the /discord routes
  if (b.leaderboard) {
    const l = b.leaderboard;
    if (l.title !== undefined) l.title = str(l.title, 60) || 'Leaderboard';
    if (l.defaultPeriod !== undefined && !['week', 'month', 'year', 'all'].includes(l.defaultPeriod)) l.defaultPeriod = 'year';
    if (l.topCount !== undefined) l.topCount = Math.max(3, Math.min(25, Number(l.topCount) || 10));
    if (l.cluePenaltySeconds !== undefined) l.cluePenaltySeconds = Math.max(0, Math.min(600, Number(l.cluePenaltySeconds) || 0));
    if (l.speedSeconds !== undefined) l.speedSeconds = Math.max(60, Math.min(7200, Number(l.speedSeconds) || 2700));
    if (l.tvSeconds !== undefined) l.tvSeconds = Math.max(5, Math.min(120, Number(l.tvSeconds) || 15));
  }
  if (b.colors) {
    for (const [k, v] of Object.entries(b.colors)) if (!/^#[0-9a-f]{6}$/i.test(String(v))) throw bad(`The ${k} colour must look like #6a3dc8.`);
  }
  if (b.branding) {
    const x = b.branding;
    for (const k of ['iconBg', 'emailHeader', 'emailHeaderText', 'emailAccent', 'emailBackground']) {
      if (x[k] === '' || x[k] === undefined) { if (x[k] === '') x[k] = null; continue; }
      if (x[k] !== null && !/^#[0-9a-f]{6}$/i.test(String(x[k]))) throw bad('Colours must look like #6a3dc8.');
    }
    if (x.iconMode !== undefined && !['letter', 'logo', 'upload'].includes(x.iconMode)) throw bad('Choose how the tab icon is made.');
    if (x.iconLetter !== undefined) x.iconLetter = str(x.iconLetter, 2);
    if (x.emailFont !== undefined && !['modern', 'classic', 'friendly', 'mono'].includes(x.emailFont)) x.emailFont = 'modern';
    if (x.emailFooter !== undefined) x.emailFooter = str(x.emailFooter, 200);
    for (const k of ['emailLogo', 'emailRounded']) if (x[k] !== undefined) x[k] = Boolean(x[k]);
    delete x.iconFile; // set through POST /settings/icon
    clearIconCache();
  }
  if (b.flyer) {
    const x = b.flyer;
    const HEX = /^#[0-9a-f]{6}$/i;
    for (const k of ['background', 'text', 'qrDark', 'qrLight']) if (x[k] !== undefined && !HEX.test(String(x[k]))) throw bad('Colours must look like #6a3dc8.');
    for (const k of ['accent', 'headerBg', 'headerText']) {
      if (x[k] === undefined) continue;
      if (x[k] === '' || x[k] === null) x[k] = null;
      else if (!HEX.test(String(x[k]))) throw bad('Colours must look like #6a3dc8.');
    }
    const lens = { headline: 80, lead: 200, step1: 60, step2: 60, step3: 60, footer: 160 };
    for (const [k, max] of Object.entries(lens)) if (x[k] !== undefined) x[k] = str(x[k], max);
    for (const k of ['showSteps', 'showHeader', 'showUrl']) if (x[k] !== undefined) x[k] = Boolean(x[k]);
    if (x.link !== undefined && !['kiosk', 'live', 'ahead'].includes(x.link)) x.link = 'kiosk';
    if (x.font !== undefined && !['modern', 'classic', 'friendly', 'mono'].includes(x.font)) x.font = 'modern';
    if (x.paper !== undefined && !['letter', 'a4'].includes(x.paper)) x.paper = 'letter';
  }
  if (b.text) {
    if (typeof b.text !== 'object' || Array.isArray(b.text)) throw bad('Wording must be a list of lines.');
    b.text = cleanWording(b.text);
    // A line that used to live on another page: editing it here retires the old setting.
    for (const [key, [section, field]] of Object.entries(LEGACY)) {
      if (key in b.text) b[section] = { ...(b[section] || {}), [field]: DEFAULTS[section][field] };
    }
  }
  if (b.queue) {
    const q = b.queue;
    const clamp = (v, lo, hi, d) => Math.min(hi, Math.max(lo, Math.round(Number(v)))) || d;
    if (q.gameMinutes !== undefined) q.gameMinutes = clamp(q.gameMinutes, 15, 240, 60);
    if (q.graceMinutes !== undefined) q.graceMinutes = Math.min(180, Math.max(0, Math.round(Number(q.graceMinutes) || 0)));
    if (q.reportHour !== undefined) q.reportHour = Math.min(23, Math.max(0, Math.round(Number(q.reportHour) || 0)));
    if (q.reportEnabled !== undefined) q.reportEnabled = Boolean(q.reportEnabled);
    if (q.reportTo !== undefined) {
      q.reportTo = str(q.reportTo, 300);
      if (q.reportTo && !reportRecipients(q).length) throw bad('Enter the email address(es) for the end-of-day report.');
    }
  }
  if (b.overlay) {
    const o = b.overlay;
    for (const k of ['barColor', 'textColor', 'accentColor']) if (o[k] !== undefined && !/^#[0-9a-f]{6}$/i.test(o[k])) throw bad('Colours must look like #6a3dc8.');
    if (o.style !== undefined && !['banner', 'frame', 'none'].includes(o.style)) throw bad('Unknown border style.');
    if (o.borderWidth !== undefined) o.borderWidth = Math.max(0, Math.min(10, Number(o.borderWidth) || 0));
    if (o.barHeight !== undefined) o.barHeight = Math.max(8, Math.min(30, Number(o.barHeight) || 15));
    for (const k of ['escapedText', 'failedText']) if (o[k] !== undefined) o[k] = str(o[k], 40);
    if (o.fit !== undefined && !FITS.includes(o.fit)) o.fit = 'crop';
    if (o.fill !== undefined && !FILLS.includes(o.fill)) o.fill = 'blur';
    delete o.frameImage; // set through POST /settings/overlay-frame
  }
  if (b.results) {
    const r = b.results;
    for (const k of ['subject', 'escapedMessage', 'failedMessage', 'closing', 'reviewAsk', 'gmTipsHeading', 'defaultTipsHeading', 'tipHeading', 'gmCardHeading']) if (r[k] !== undefined) r[k] = str(r[k], 500);
    for (const k of ['showTipLinks', 'showGmCard', 'reviewOnComplete']) if (r[k] !== undefined) r[k] = Boolean(r[k]);
    if (r.reviewMode !== undefined && !['rating', 'links', 'off'].includes(r.reviewMode)) r.reviewMode = 'rating';
    if (r.belowThreshold !== undefined && !['feedback_link', 'feedback', 'thanks'].includes(r.belowThreshold)) r.belowThreshold = 'feedback_link';
    if (r.reviewThreshold !== undefined) r.reviewThreshold = Math.min(5, Math.max(1, Math.round(Number(r.reviewThreshold) || 5)));
    for (const k of ['ratingQuestion', 'reviewPrompt', 'feedbackPrompt']) if (r[k] !== undefined) r[k] = str(r[k], 300);
    if (r.feedbackNotifyTo !== undefined) r.feedbackNotifyTo = str(r.feedbackNotifyTo, 300);
    if (r.defaultTips !== undefined) r.defaultTips = String(r.defaultTips || '').replace(/\r\n/g, '\n').trim().slice(0, 1200);
    if (r.reviewLinks) {
      r.reviewLinks = Object.fromEntries(['google', 'tripadvisor', 'yelp', 'facebook'].map((k) => {
        const u = str(r.reviewLinks[k], 500);
        if (u && !/^https?:\/\//.test(u)) throw bad(`The ${k} review link should start with https://`);
        return [k, u];
      }));
    }
    if (r.bookUrl !== undefined && r.bookUrl && !/^https?:\/\//.test(r.bookUrl)) throw bad('The booking link should start with https://');
  }
  if (b.questions) {
    if (!Array.isArray(b.questions)) throw bad('Questions must be a list.');
    const builtinKeys = new Set(DEFAULT_QUESTIONS.map((q) => q.key));
    b.questions = b.questions.map((q) => {
      const key = /^[\w-]{1,60}$/.test(q.key || '') ? q.key : `custom_${crypto.randomBytes(4).toString('hex')}`;
      const builtin = builtinKeys.has(key);
      const type = builtin ? undefined : (CUSTOM_TYPES.includes(q.type) ? q.type : 'text');
      return {
        key,
        type,
        label: str(q.label, 300),
        help: str(q.help, 300) || undefined,
        mode: q.mode === 'birthdate' ? 'birthdate' : 'age_check',
        options: Array.isArray(q.options) ? [...new Set(q.options.map((o) => str(o, 100)).filter(Boolean))] : undefined,
        default: typeof q.default === 'boolean' ? q.default : undefined,
        active: Boolean(q.active),
        required: Boolean(q.required),
      };
    });
    const seen = new Set();
    for (const q of b.questions) {
      if (!q.label) throw bad('Every question needs some text.');
      if (seen.has(q.key)) throw bad('Two questions have the same key.');
      seen.add(q.key);
      const type = q.type || DEFAULT_QUESTIONS.find((d) => d.key === q.key)?.type;
      if (type === 'select' && q.active && !(q.options || []).length) throw bad(`"${q.label}" needs at least one choice.`);
    }
  }
  if (b.waiver) {
    const w = b.waiver;
    if (w.adultAge !== undefined) w.adultAge = Math.max(13, Math.min(25, Number(w.adultAge) || 18));
    if (w.maxMinors !== undefined) w.maxMinors = Math.max(1, Math.min(30, Number(w.maxMinors) || 19));
    if (w.advanceDays !== undefined) w.advanceDays = Math.max(1, Math.min(365, Number(w.advanceDays) || 90));
    if (w.kioskResetSeconds !== undefined) w.kioskResetSeconds = Math.max(10, Math.min(600, Number(w.kioskResetSeconds) || 45));
  }
  if (b.colors) for (const [k, v] of Object.entries(b.colors)) if (!/^#[0-9a-f]{6}$/i.test(v)) throw bad(`Colour "${k}" must look like #6a3dc8.`);
  res.json({ settings: publicSettings(saveSettings(b)) });
});

adminApi.post('/settings/logo', (req, res) => {
  const rel = req.body?.remove ? null : saveUpload(req.body?.dataUrl);
  saveSettings({ business: { logo: rel } });
  clearIconCache();
  res.json({ logo: rel });
});

// The tab / home-screen icon, when "upload an icon" is chosen.
adminApi.post('/settings/icon', (req, res) => {
  const rel = req.body?.remove ? null : saveUpload(req.body?.dataUrl);
  saveSettings({ branding: { iconFile: rel, ...(rel ? { iconMode: 'upload' } : {}) } });
  clearIconCache();
  res.json({ icon: rel });
});

// Sample results email with the look being edited (not saved yet), for the Personalization preview.
adminApi.post('/settings/email-preview', (req, res) => {
  const current = getSettings();
  const draft = { ...current, branding: { ...current.branding, ...(req.body?.branding || {}) }, business: { ...current.business, ...(req.body?.business || {}) } };
  const game = { team_name: 'The Lockpicks', room_name: all('SELECT name FROM rooms WHERE active = 1 ORDER BY sort LIMIT 1')[0]?.name || 'Haunted Mansion',
    date: todayYmd(), time: '19:00', escaped: 1, escape_seconds: 2892, clues: 2 };
  const photo = `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="1200" height="800" fill="#d9d9e0"/><text x="600" y="420" font-family="Arial" font-size="56" fill="#71717a" text-anchor="middle">Team photo</text></svg>`).toString('base64')}`;
  const email = buildResultsEmail(game, ['p1'], { firstName: 'Alex' }, draft, {
    gameUrl: config.baseUrl, rank: { position: 3, total: 41, label: 'This year' },
    achievements: [{ icon: '🔓', name: 'First Escape' }], tips: { heading: 'A note from your game master', text: 'You were so close on the last lock. Come back for revenge!' },
    photoSrc: () => photo, assetBase: '',
  });
  res.json({ subject: email.subject, html: email.html });
});

// ---------- simple lists: referral sources, gamemasters ----------

for (const [route, table] of [['referrals', 'referral_sources'], ['gamemasters', 'gamemasters']]) {
  const hasSort = table === 'referral_sources';
  // (never send game masters' private edit tokens: staff can read this list too)
  adminApi.get(`/${route}`, (req, res) => res.json(all(`SELECT * FROM ${table} ORDER BY active DESC, ${hasSort ? 'sort, ' : ''}name`).map(({ edit_token: _, ...row }) => row)));
  adminApi.post(`/${route}`, (req, res) => {
    const name = str(req.body?.name, 80);
    if (!name) throw bad('Name is required.');
    res.json({ id: Number(run(`INSERT INTO ${table} (name) VALUES (?)`, name).lastInsertRowid) });
  });
  adminApi.put(`/${route}/:id`, (req, res) => {
    const name = str(req.body?.name, 80);
    if (!name) throw bad('Name is required.');
    run(`UPDATE ${table} SET name = ?, active = ? WHERE id = ?`, name, req.body?.active === false ? 0 : 1, req.params.id);
    res.json({ ok: true });
  });
}

// ---------- stats ----------

adminApi.get('/stats', async (req, res) => {
  const from = isYmd(req.query.from) ? req.query.from : undefined;
  const to = isYmd(req.query.to) ? req.query.to : undefined;
  res.json(await statsReportAsync({ from, to }));
});

// ---------- game master tips ----------

adminApi.put('/gamemasters/:id/tips', (req, res) => {
  if (!get('SELECT 1 FROM gamemasters WHERE id = ?', req.params.id)) throw bad('Game master not found.', 404);
  if (req.body?.tips !== undefined) saveTips(Number(req.params.id), req.body.tips);
  savePayments(Number(req.params.id), { venmo: req.body?.venmo, cashapp: req.body?.cashapp, paypal: req.body?.paypal });
  const gm = get('SELECT tip_token FROM gamemasters WHERE id = ?', req.params.id);
  res.json({ ok: true, tipPage: gm?.tip_token ? tipPageUrl(gm.tip_token) : null });
});

// Their private edit link. regenerate: true makes the old link stop working.
adminApi.post('/gamemasters/:id/link', (req, res) => {
  const url = gmEditLink(Number(req.params.id), { regenerate: Boolean(req.body?.regenerate) });
  if (!url) throw bad('Game master not found.', 404);
  res.json({ url });
});

// ---------- games + queue ----------

adminApi.get('/games', (req, res) => {
  const where = [], params = [];
  if (isYmd(req.query.from)) { where.push('g.date >= ?'); params.push(req.query.from); }
  if (isYmd(req.query.to)) { where.push('g.date <= ?'); params.push(req.query.to); }
  if (req.query.room) { where.push('g.room_id = ?'); params.push(Number(req.query.room)); }
  if (req.query.status === 'cancelled') where.push('g.cancelled_at IS NOT NULL');
  else if (['open', 'completed'].includes(req.query.status)) { where.push('g.status = ? AND g.cancelled_at IS NULL'); params.push(req.query.status); }
  if (req.query.q) { where.push('g.team_name LIKE ?'); params.push(`%${req.query.q}%`); }
  const sql = `${GAME_LIST_SQL} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY g.date DESC, g.time DESC LIMIT 300`;
  res.json(all(sql, ...params));
});

// One day's open games (today unless ?date=); on today, every earlier game still not completed too.
adminApi.get('/queue', (req, res) => {
  const date = isYmd(req.query.date) ? req.query.date : todayYmd();
  const s = getSettings();
  const mail = mailConfigured();
  res.json({
    ...queueData(date), googleConnected: googleStatus().connected, social: socialSummary(),
    // The Queue's checkboxes by Complete start like this.
    send: {
      email: mail && Boolean(s.results.autoSendOnComplete), mail,
      social: socialSummary().autoPost, socialAvailable: socialSummary().connected,
      review: mail && s.results.reviewMode !== 'off' && s.results.reviewOnComplete !== false, reviewAvailable: mail && s.results.reviewMode !== 'off',
    },
  });
});

// For the number on the Queue menu (polled by every admin page).
adminApi.get('/queue-count', (req, res) => res.json({ overdue: overdueCount() }));

adminApi.post('/queue/clear-empty', (req, res) => res.json(clearEmptyEarlier()));

adminApi.post('/queue/report', async (req, res) => {
  const r = await sendQueueReport(new Date(), { force: true });
  if (!r.sent) throw bad(r.reason);
  res.json(r);
});

adminApi.post('/games', (req, res) => {
  const { room_id, date, time } = req.body || {};
  if (!get('SELECT 1 FROM rooms WHERE id = ?', room_id)) throw bad('Choose a room.');
  if (!isYmd(date) || !isHm(time)) throw bad('Choose a date and time.');
  const existing = get('SELECT id FROM games WHERE room_id = ? AND date = ? AND time = ?', room_id, date, time);
  if (existing) return res.json({ id: existing.id, existing: true });
  res.json({ id: Number(run('INSERT INTO games (room_id, date, time) VALUES (?, ?, ?)', room_id, date, time).lastInsertRowid) });
});

adminApi.get('/games/:id', (req, res) => {
  const g = gameDetail(req.params.id);
  if (!g) throw bad('Game not found.', 404);
  const b = get('SELECT * FROM bookings WHERE game_id = ? AND cancelled = 0', g.id);
  g.booking = b ? {
    id: b.id, source: b.source, item_name: b.item_name, customer_name: b.customer_name, customer_email: b.customer_email,
    customer_phone: b.customer_phone, players: b.players, ref: b.ref, invited_at: b.invited_at, invite_error: b.invite_error,
    groupLink: groupLink(b),
  } : null;
  g.mailConfigured = mailConfigured();
  g.photoList = all('SELECT id, file, edit, use_border, selected, sort, source, width, height, created_at FROM photos WHERE game_id = ? ORDER BY sort, id', g.id)
    .map(({ file, edit, ...p }) => ({ ...p, edited: Boolean(edit), v: photoVersion({ edit }) }));
  g.overlayKey = overlayKey(g);
  g.borderStyle = overlaySettings(g.room_id).overlay.style;
  g.recipients = resultsRecipients(g.id).map(({ name, email, reason }) => ({ name, email, reason }));
  g.googleConnected = googleStatus().connected;
  g.autoSend = getSettings().results.autoSendOnComplete;
  if (g.status === 'completed') {
    g.publicUrl = `${config.baseUrl}/g/${ensureGameToken(g.id)}`;
    g.rank = getSettings().leaderboard.enabled ? gameRank(g, 'year') : null;
  }
  g.tips = tipsForGame(g);
  g.social = gameSocial(g);
  g.insights = gameInsights(g);
  g.ratings = gameRatings(g.id);
  g.completedBy = g.completed_by ? get('SELECT name, username FROM admins WHERE id = ?', g.completed_by) || null : null;
  // Other games around the same date, for "move player".
  g.nearby = all(`${GAME_LIST_SQL} WHERE g.date BETWEEN date(?, '-3 days') AND date(?, '+3 days') AND g.id != ? ORDER BY g.date, g.time`, g.date, g.date, g.id);
  res.json(g);
});

adminApi.put('/games/:id', (req, res) => {
  const b = req.body || {};
  const g = get('SELECT * FROM games WHERE id = ?', req.params.id);
  if (!g) throw bad('Game not found.', 404);
  const next = {
    room_id: b.room_id !== undefined ? num(b.room_id) : g.room_id,
    date: b.date !== undefined ? b.date : g.date,
    time: b.time !== undefined ? b.time : g.time,
    team_name: b.team_name !== undefined ? str(b.team_name, 40) : g.team_name,
    escaped: b.escaped !== undefined ? (b.escaped === null ? null : b.escaped ? 1 : 0) : g.escaped,
    escape_seconds: b.escape_seconds !== undefined ? num(b.escape_seconds) : g.escape_seconds,
    clues: b.clues !== undefined ? num(b.clues) : g.clues,
    gamemaster_id: b.gamemaster_id !== undefined ? num(b.gamemaster_id) : g.gamemaster_id,
    player_count_override: b.player_count_override !== undefined ? num(b.player_count_override) : g.player_count_override,
    notes: b.notes !== undefined ? str(b.notes, 5000) : g.notes,
    status: ['open', 'completed'].includes(b.status) ? b.status : g.status,
    leaderboard_hidden: b.leaderboard_hidden !== undefined ? (b.leaderboard_hidden ? 1 : 0) : g.leaderboard_hidden,
  };
  if (!isYmd(next.date) || !isHm(next.time)) throw bad('Choose a valid date and time.');
  const clash = get('SELECT id FROM games WHERE room_id = ? AND date = ? AND time = ? AND id != ?', next.room_id, next.date, next.time, g.id);
  if (clash) throw bad('There is already a game in that room at that date and time. Move the players into it instead.');
  const completedAt = next.status === 'completed' ? (g.completed_at || nowIso()) : null;
  // "Cancelled" is kept in cancelled_at (status stays open); choosing Open or Completed un-cancels.
  const cancelledAt = b.status === 'cancelled' && g.status !== 'completed' ? (g.cancelled_at || nowIso()) : b.status === undefined ? g.cancelled_at : null;
  const completedBy = next.status === 'completed' ? (g.status === 'completed' ? g.completed_by : req.admin.id) : null;
  run(`UPDATE games SET room_id = ?, date = ?, time = ?, team_name = ?, escaped = ?, escape_seconds = ?, clues = ?, gamemaster_id = ?,
         player_count_override = ?, notes = ?, status = ?, completed_at = ?, leaderboard_hidden = ?, cancelled_at = ?, completed_by = ? WHERE id = ?`,
    next.room_id, next.date, next.time, next.team_name, next.escaped, next.escape_seconds, next.clues, next.gamemaster_id,
    next.player_count_override, next.notes, next.status, completedAt, next.leaderboard_hidden, cancelledAt, completedBy, g.id);
  // Completing a game: results email, review request and social post, as ticked in the Queue
  // (or as set in Setup when completed from elsewhere).
  if (g.status !== 'completed' && next.status === 'completed') {
    const send = b.send && typeof b.send === 'object' ? { email: b.send.email, social: b.send.social, review: b.send.review } : {};
    return res.json({ ok: true, ...afterComplete(g.id, send) });
  }
  res.json({ ok: true, autoSent: null, autoPosted: null });
});

// From the queue: an empty walk-in slot is deleted; a game with signed waivers or a booking is
// cancelled instead (kept, out of the queue and stats), so waivers keep their game and the booking
// sync doesn't bring it back. A new waiver signed for it reopens it.
adminApi.post('/games/:id/remove', (req, res) => {
  const g = get(`${GAME_LIST_SQL} WHERE g.id = ?`, req.params.id);
  if (!g) throw bad('Game not found.', 404);
  if (g.status === 'completed') throw bad('This game is already completed. Change it on the game page.');
  const hasBooking = g.booking_ref || get('SELECT 1 FROM bookings WHERE game_id = ? AND cancelled = 0', g.id);
  if (!g.players && !hasBooking) {
    for (const p of all('SELECT * FROM photos WHERE game_id = ?', g.id)) deletePhotoFiles(p);
    run('DELETE FROM games WHERE id = ?', g.id);
    return res.json({ ok: true, deleted: true });
  }
  run('UPDATE games SET cancelled_at = ? WHERE id = ?', nowIso(), g.id);
  res.json({ ok: true, cancelled: true });
});

adminApi.delete('/games/:id', (req, res) => {
  const n = get('SELECT COUNT(*) AS n FROM game_players WHERE game_id = ?', req.params.id).n;
  if (n) throw bad('Move or remove the players first. Their waivers stay on their customer records either way.');
  for (const p of all('SELECT * FROM photos WHERE game_id = ?', req.params.id)) deletePhotoFiles(p);
  run('DELETE FROM games WHERE id = ?', req.params.id);
  res.json({ ok: true });
});

// ---------- team photos ----------

function decodeImage(dataUrl) {
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw bad('Please choose a JPG or PNG photo.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 6 * 1024 * 1024) throw bad('That photo is too large.');
  return buf;
}

const addPhoto = addGamePhoto;

adminApi.post('/games/:id/photos', async (req, res) => {
  const game = get('SELECT id FROM games WHERE id = ?', req.params.id);
  if (!game) throw bad('Game not found.', 404);
  res.json({ id: await addPhoto(game.id, decodeImage(req.body?.dataUrl)) });
});

adminApi.put('/photos/:id', (req, res) => {
  const p = get('SELECT * FROM photos WHERE id = ?', req.params.id);
  if (!p) throw bad('Photo not found.', 404);
  const b = req.body || {};
  run('UPDATE photos SET use_border = ?, selected = ?, sort = ? WHERE id = ?',
    b.use_border !== undefined ? (b.use_border ? 1 : 0) : p.use_border,
    b.selected !== undefined ? (b.selected ? 1 : 0) : p.selected,
    b.sort !== undefined ? Number(b.sort) || 0 : p.sort, p.id);
  res.json({ ok: true });
});

adminApi.delete('/photos/:id', (req, res) => {
  const p = get('SELECT * FROM photos WHERE id = ?', req.params.id);
  if (!p) throw bad('Photo not found.', 404);
  deletePhotoFiles(p);
  run('DELETE FROM photos WHERE id = ?', p.id);
  res.json({ ok: true });
});

// ?border=1 for the bordered version, ?size=thumb for a 480px preview, ?original=1 for the photo
// as it was added (for the photo editor).
adminApi.get('/photos/:id/image', async (req, res) => {
  const p = get('SELECT * FROM photos WHERE id = ?', req.params.id);
  if (!p) throw bad('Photo not found.', 404);
  const game = get(`${GAME_LIST_SQL} WHERE g.id = ?`, p.game_id);
  const border = req.query.border === '1' && overlaySettings(game?.room_id).overlay.style !== 'none';
  const rel = req.query.original === '1' ? p.file
    : req.query.size === 'thumb' ? await thumbFile(p, game, border) : border ? await framedFile(p, game) : await plainFile(p);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  if (req.query.download === '1') res.setHeader('Content-Disposition', `attachment; filename="team-photo-${p.id}.jpg"`);
  res.sendFile(photoAbs(rel));
});

// The photo editor: where the photo sits in its frame. PUT { box, fill } saves an edit,
// { reset: true } goes back to the automatic fit.
adminApi.get('/photos/:id/edit', async (req, res) => {
  const p = get('SELECT * FROM photos WHERE id = ?', req.params.id);
  if (!p) throw bad('Photo not found.', 404);
  res.json(await editorInfo(p, get(`${GAME_LIST_SQL} WHERE g.id = ?`, p.game_id)));
});

adminApi.put('/photos/:id/edit', (req, res) => {
  const p = get('SELECT * FROM photos WHERE id = ?', req.params.id);
  if (!p) throw bad('Photo not found.', 404);
  const b = req.body || {};
  let edit = null;
  if (!b.reset) {
    const box = cleanBox(b.box);
    if (!box) throw bad("That leaves too little of the photo showing. Zoom in a bit and try again.");
    edit = JSON.stringify({ box, fill: FILLS.includes(b.fill) ? b.fill : 'blur' });
  }
  clearPhotoRenders(p);
  run('UPDATE photos SET edit = ? WHERE id = ?', edit, p.id);
  res.json({ ok: true, edited: Boolean(edit), v: photoVersion({ edit }) });
});

// Post this game's shared photos to Instagram / Facebook now. again: true posts again.
adminApi.post('/games/:id/social', async (req, res) => {
  const info = await postGame(Number(req.params.id), { force: Boolean(req.body?.again) });
  res.json({ ok: true, info });
});

adminApi.post('/games/:id/results', async (req, res) => {
  const r = await sendResults(Number(req.params.id));
  if (!r.ok) throw bad(r.reason || `Not sent: ${(r.failed || []).join('; ')}`);
  res.json(r);
});

adminApi.get('/overlay-preview', async (req, res) => {
  // ?room=<id>: that room's own frame (and its newest photo if it has one).
  const room = req.query.room ? get('SELECT id, name FROM rooms WHERE id = ?', Number(req.query.room)) : get('SELECT id, name FROM rooms WHERE active = 1 ORDER BY sort LIMIT 1');
  const sample = { team_name: 'The Fearless Penguins', room_name: room?.name || 'Haunted Mansion', room_id: req.query.room ? room?.id : null, date: todayYmd(), escaped: req.query.failed === '1' ? 0 : 1, escape_seconds: 3134 };
  const latest = (req.query.room && get('SELECT p.* FROM photos p JOIN games g ON g.id = p.game_id WHERE g.room_id = ? ORDER BY p.id DESC LIMIT 1', room?.id)) || get('SELECT * FROM photos ORDER BY id DESC LIMIT 1');
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('Cache-Control', 'no-store');
  res.send(await overlayPreview(sample, latest));
});

// A room's own photo frame: { custom: false } goes back to the default look.
adminApi.put('/rooms/:id/overlay', (req, res) => {
  const room = get('SELECT id, overlay FROM rooms WHERE id = ?', req.params.id);
  if (!room) throw bad('Room not found.', 404);
  const b = req.body || {};
  if (!b.custom) { run(`UPDATE rooms SET overlay = '' WHERE id = ?`, room.id); return res.json({ ok: true }); }
  let current = {};
  try { current = room.overlay ? JSON.parse(room.overlay) : {}; } catch { /* start fresh */ }
  const next = { ...current };
  if (b.style !== undefined) { if (!['banner', 'frame', 'none'].includes(b.style)) throw bad('Unknown border style.'); next.style = b.style; }
  for (const k of ['barColor', 'textColor', 'accentColor']) {
    if (b[k] === undefined) continue;
    if (!/^#[0-9a-f]{6}$/i.test(String(b[k]))) throw bad('Colours must look like #6a3dc8.');
    next[k] = b[k];
  }
  if (b.frameText !== undefined) next.frameText = Boolean(b.frameText);
  next.custom = true;
  run('UPDATE rooms SET overlay = ? WHERE id = ?', JSON.stringify(next), room.id);
  res.json({ ok: true });
});

adminApi.post('/rooms/:id/overlay-frame', (req, res) => {
  const room = get('SELECT id, overlay FROM rooms WHERE id = ?', req.params.id);
  if (!room) throw bad('Room not found.', 404);
  let current = {};
  try { current = room.overlay ? JSON.parse(room.overlay) : {}; } catch { /* start fresh */ }
  const rel = req.body?.remove ? null : saveUpload(req.body?.dataUrl);
  const next = { ...current, custom: true, frameImage: rel, ...(rel ? { style: 'frame' } : {}) };
  run('UPDATE rooms SET overlay = ? WHERE id = ?', JSON.stringify(next), room.id);
  res.json({ frameImage: rel });
});

adminApi.post('/settings/overlay-frame', (req, res) => {
  const rel = req.body?.remove ? null : saveUpload(req.body?.dataUrl);
  saveSettings({ overlay: { frameImage: rel } });
  res.json({ frameImage: rel });
});

// ---------- Google Photos ----------

adminApi.get('/google/status', (req, res) => res.json(googleStatus()));

adminApi.put('/google/credentials', (req, res) => {
  saveCredentials(req.body || {});
  res.json(googleStatus());
});

adminApi.get('/google/connect', (req, res) => {
  res.redirect(authUrl(req.admin.id));
});

adminApi.get('/google/callback', async (req, res) => {
  try {
    await handleCallback({ code: req.query.code, state: req.query.state, error: req.query.error });
    res.redirect('/admin#/setup/photos?google=connected');
  } catch (err) {
    res.redirect(`/admin#/setup/photos?google_error=${encodeURIComponent(err.message)}`);
  }
});

adminApi.post('/google/disconnect', (req, res) => {
  disconnect();
  res.json(googleStatus());
});

adminApi.post('/google/sessions', async (req, res) => {
  res.json(await createSession());
});

adminApi.get('/google/sessions/:sid', async (req, res) => {
  res.json(await sessionStatus(req.params.sid));
});

adminApi.post('/google/sessions/:sid/import', async (req, res) => {
  const game = get('SELECT id FROM games WHERE id = ?', Number(req.body?.gameId));
  if (!game) throw bad('Game not found.', 404);
  const items = await pickedItems(req.params.sid);
  let added = 0;
  const errors = [];
  for (const it of items.slice(0, 30)) {
    if (get('SELECT 1 FROM photos WHERE game_id = ? AND source_id = ?', game.id, it.id)) continue;
    try {
      await addPhoto(game.id, await downloadItem(it), 'google', it.id);
      added++;
    } catch (err) {
      errors.push(err.message);
    }
  }
  await deleteSession(req.params.sid);
  res.json({ added, picked: items.length, errors });
});

adminApi.post('/games/:id/players', (req, res) => {
  const c = get('SELECT id FROM customers WHERE id = ?', req.body?.customerId);
  if (!c) throw bad('Customer not found.', 404);
  const sig = get(`SELECT id FROM signatures WHERE customer_id = ? OR EXISTS (SELECT 1 FROM json_each(signatures.minors) j WHERE json_extract(j.value, '$.id') = ?) ORDER BY signed_at DESC LIMIT 1`, c.id, c.id);
  addPlayer(Number(req.params.id), c.id, sig?.id ?? null);
  res.json({ ok: true });
});

adminApi.delete('/games/:id/players/:cid', (req, res) => {
  removePlayer(Number(req.params.id), Number(req.params.cid));
  res.json({ ok: true });
});

adminApi.post('/games/:id/players/:cid/move', (req, res) => {
  movePlayer(Number(req.params.id), Number(req.params.cid), Number(req.body?.toGameId));
  res.json({ ok: true });
});

// ---------- customers ----------

function customerWhere(q) {
  const where = [], params = [];
  if (q.q) {
    const term = `%${String(q.q).trim()}%`;
    where.push(`(c.first_name || ' ' || c.last_name LIKE ? OR c.email LIKE ? OR c.phone LIKE ?)`);
    params.push(term, term, term);
  }
  if (isYmd(q.from) || isYmd(q.to)) {
    const from = isYmd(q.from) ? q.from : '0000-01-01', to = isYmd(q.to) ? q.to : '9999-12-31';
    where.push(`(EXISTS (SELECT 1 FROM game_players gp JOIN games g ON g.id = gp.game_id WHERE gp.customer_id = c.id AND g.date BETWEEN ? AND ?)
      OR EXISTS (SELECT 1 FROM signatures s WHERE s.customer_id = c.id AND substr(s.signed_at, 1, 10) BETWEEN ? AND ?))`);
    params.push(from, to, from, to);
  }
  if (q.marketing === '1') where.push('c.marketing_opt_in = 1');
  if (q.adults === '1') where.push('c.is_minor = 0');
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

adminApi.get('/customers', (req, res) => {
  const { sql, params } = customerWhere(req.query);
  const page = Math.max(0, Number(req.query.page) || 0);
  const rows = all(`
    SELECT c.id, c.first_name, c.last_name, c.email, c.phone, c.is_minor, c.marketing_opt_in, c.created_at,
      (SELECT MAX(g.date) FROM game_players gp JOIN games g ON g.id = gp.game_id WHERE gp.customer_id = c.id) AS last_game
    FROM customers c ${sql} ORDER BY c.updated_at DESC LIMIT 51 OFFSET ?`, ...params, page * 50);
  res.json({ rows: rows.slice(0, 50), more: rows.length > 50, total: get(`SELECT COUNT(*) AS n FROM customers c ${sql}`, ...params).n });
});

const csvCell = (v) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // stop spreadsheet formula injection
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

adminApi.get('/customers/export.csv', (req, res) => {
  const { sql, params } = customerWhere(req.query);
  const rows = all(`
    SELECT c.id, c.first_name, c.last_name, c.email, c.phone, c.emergency_phone, c.birthdate, c.gender, c.postal_code, c.state, c.country,
      c.instagram, c.rooms_played, rs.name AS referral, c.marketing_opt_in, c.photo_opt_in, c.social_opt_out, c.is_minor, c.prior_games, c.prior_escapes, c.prior_last_game,
      gu.first_name || ' ' || gu.last_name AS guardian, c.created_at,
      (SELECT COUNT(*) FROM game_players gp WHERE gp.customer_id = c.id) AS games,
      (SELECT MAX(g.date) FROM game_players gp JOIN games g ON g.id = gp.game_id WHERE gp.customer_id = c.id) AS last_game
    FROM customers c
    LEFT JOIN referral_sources rs ON rs.id = c.referral_source_id
    LEFT JOIN customers gu ON gu.id = c.guardian_id
    ${sql} ORDER BY c.id`, ...params);
  const cols = ['id', 'first_name', 'last_name', 'email', 'phone', 'emergency_phone', 'birthdate', 'gender', 'postal_code', 'state', 'country',
    'instagram', 'rooms_played', 'referral', 'marketing_opt_in', 'photo_opt_in', 'social_opt_out', 'is_minor', 'guardian', 'games', 'last_game', 'prior_games', 'prior_escapes', 'prior_last_game', 'created_at'];
  const csv = [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="customers-${todayYmd()}.csv"`);
  res.send('﻿' + csv);
});

adminApi.get('/customers/:id', (req, res) => {
  const c = get(`SELECT c.*, rs.name AS referral FROM customers c LEFT JOIN referral_sources rs ON rs.id = c.referral_source_id WHERE c.id = ?`, req.params.id);
  if (!c) throw bad('Customer not found.', 404);
  c.guardian = c.guardian_id ? get('SELECT id, first_name, last_name FROM customers WHERE id = ?', c.guardian_id) : null;
  c.minors = all('SELECT id, first_name, last_name, birthdate FROM customers WHERE guardian_id = ? AND is_minor = 1 ORDER BY first_name', c.id);
  c.games = all(`${GAME_LIST_SQL} JOIN game_players gp2 ON gp2.game_id = g.id WHERE gp2.customer_id = ? ORDER BY g.date DESC, g.time DESC`, c.id);
  // Waivers they signed, plus waivers a guardian signed for them.
  c.signatures = all(`
    SELECT s.id, s.uid, s.signed_at, s.customer_id, s.game_id, s.returning_checkin, s.answers, g.date, g.time, r.name AS room_name,
      sc.first_name || ' ' || sc.last_name AS signed_by
    FROM signatures s
    LEFT JOIN games g ON g.id = s.game_id
    LEFT JOIN rooms r ON r.id = g.room_id
    JOIN customers sc ON sc.id = s.customer_id
    WHERE s.customer_id = ? OR EXISTS (SELECT 1 FROM json_each(s.minors) j WHERE json_extract(j.value, '$.id') = ?)
    ORDER BY s.signed_at DESC`, c.id, c.id).map((s) => ({ ...s, answers: JSON.parse(s.answers || '[]') }));
  c.emails = all('SELECT * FROM email_log WHERE customer_id = ? ORDER BY id DESC LIMIT 100', c.id);
  c.stats = customerStats(c.id);
  c.achievements = c.is_minor ? null : achievementsFor(c.id);
  c.pastRooms = all('SELECT r.name, p.result FROM past_rooms p JOIN rooms r ON r.id = p.room_id WHERE p.customer_id = ? ORDER BY r.sort, r.name', c.id);
  res.json(c);
});

adminApi.put('/customers/:id', (req, res) => {
  const b = req.body || {};
  const c = get('SELECT * FROM customers WHERE id = ?', req.params.id);
  if (!c) throw bad('Customer not found.', 404);
  const editable = ['first_name', 'last_name', ...CUSTOMER_FIELDS, 'notes'];
  const sets = [], params = [];
  for (const f of editable) {
    if (b[f] === undefined) continue;
    let v = b[f];
    if (['marketing_opt_in', 'photo_opt_in', 'social_opt_out'].includes(f)) v = v ? 1 : 0;
    else if (f === 'referral_source_id') v = num(v);
    else if (f === 'email') v = str(v).toLowerCase() || null;
    else if (f === 'notes') v = str(v, 10000);
    else v = str(v) || null;
    if ((f === 'first_name' || f === 'last_name') && !v) throw bad('First and last name are required.');
    if (f === 'birthdate' && v && !isYmd(v)) throw bad('Birthdate must be a date.');
    // Someone who clicked unsubscribe stays unsubscribed unless an admin deliberately turns emails back on.
    if (f === 'marketing_opt_in' && c.unsubscribed_at) {
      if (!v || req.admin.role !== 'admin') continue;
      sets.push('unsubscribed_at = NULL');
    }
    if (f === 'email' && v !== c.email) sets.push('email_bounced_at = NULL');
    sets.push(`${f} = ?`);
    params.push(v);
  }
  if (sets.length) run(`UPDATE customers SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`, ...params, nowIso(), c.id); // "x = NULL" entries take no parameter
  res.json({ ok: true });
});

// ---------- signatures ----------

adminApi.get('/signatures', (req, res) => {
  const where = [], params = [];
  if (req.query.unassigned === '1') where.push('s.game_id IS NULL');
  if (isYmd(req.query.from)) { where.push('substr(s.signed_at, 1, 10) >= ?'); params.push(req.query.from); }
  if (isYmd(req.query.to)) { where.push('substr(s.signed_at, 1, 10) <= ?'); params.push(req.query.to); }
  if (req.query.q) {
    const t = `%${req.query.q}%`;
    where.push(`(c.first_name || ' ' || c.last_name LIKE ? OR c.email LIKE ? OR s.minors LIKE ?)`);
    params.push(t, t, t);
  }
  res.json(all(`
    SELECT s.id, s.uid, s.signed_at, s.game_id, s.returning_checkin, s.minors, s.email_copy,
      c.id AS customer_id, c.first_name, c.last_name, c.email, g.date, g.time, r.name AS room_name
    FROM signatures s JOIN customers c ON c.id = s.customer_id
    LEFT JOIN games g ON g.id = s.game_id LEFT JOIN rooms r ON r.id = g.room_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY s.signed_at DESC LIMIT 300`, ...params).map((s) => ({ ...s, minors: JSON.parse(s.minors) })));
});

adminApi.get('/signatures/:uid/pdf', (req, res) => {
  const s = get('SELECT uid, pdf_path FROM signatures WHERE uid = ?', req.params.uid);
  if (!s?.pdf_path) throw bad('PDF not found.', 404);
  const file = path.join(config.dataDir, s.pdf_path);
  if (!fs.existsSync(file)) throw bad('PDF file is missing.', 404);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="waiver-${s.uid}.pdf"`);
  res.sendFile(file);
});

adminApi.post('/signatures/:uid/email', async (req, res) => {
  const s = get('SELECT s.*, c.email, c.first_name FROM signatures s JOIN customers c ON c.id = s.customer_id WHERE s.uid = ?', req.params.uid);
  if (!s) throw bad('Waiver not found.', 404);
  if (!s.email) throw bad('This customer has no email address.');
  const pdf = fs.readFileSync(path.join(config.dataDir, s.pdf_path));
  const r = await sendWaiverCopy({ to: s.email, customerId: s.customer_id, firstName: s.first_name, pdf, uid: s.uid });
  if (r.skipped) throw bad('Email sending is not set up yet (SMTP settings).');
  if (!r.ok) throw bad(`Email failed: ${r.error}`);
  res.json({ ok: true });
});

// Put a waiver-only signature (or one with the wrong game) into a game.
adminApi.post('/signatures/:uid/assign', (req, res) => {
  const s = get('SELECT * FROM signatures WHERE uid = ?', req.params.uid);
  if (!s) throw bad('Waiver not found.', 404);
  const gameId = Number(req.body?.gameId);
  if (!get('SELECT 1 FROM games WHERE id = ?', gameId)) throw bad('Game not found.', 404);
  tx(() => {
    if (s.game_id) run('DELETE FROM game_players WHERE game_id = ? AND signature_id = ?', s.game_id, s.id);
    run('UPDATE signatures SET game_id = ? WHERE id = ?', gameId, s.id);
    if (s.guardian_present !== 0) addPlayer(gameId, s.customer_id, s.id);
    for (const m of JSON.parse(s.minors)) addPlayer(gameId, m.id, s.id);
  });
  res.json({ ok: true });
});

// ---------- customer import (CSV) ----------

adminApi.get('/import', (req, res) => res.json({ targets: importTargets(), sources: recentImports() }));

adminApi.post('/import/preview', (req, res) => {
  const targets = importTargets();
  const mapping = Array.isArray(req.body?.mapping) ? req.body.mapping.map((t) => (t in targets ? t : '')) : null;
  res.json(previewImport(String(req.body?.csv || ''), mapping));
});

adminApi.post('/import/run', (req, res) => {
  const targets = importTargets();
  const mapping = Array.isArray(req.body?.mapping) ? req.body.mapping.map((t) => (t in targets ? t : '')) : null;
  const result = runImport(String(req.body?.csv || ''), mapping, { includeNoEmail: Boolean(req.body?.includeNoEmail) });
  clearStatsCache();
  res.json(result);
});

// ---------- bookings (Resova sync) ----------

adminApi.get('/bookings', (req, res) => {
  const today = todayYmd();
  const s = getSettings().bookings;
  res.json({
    settings: s,
    envCalendar: Boolean(process.env.BOOKINGS_ICAL_URL) && !s.icalUrl,
    webhookUrls: { resova: `${config.baseUrl}/hooks/resova/${webhookToken()}`, generic: `${config.baseUrl}/hooks/bookings/${webhookToken()}` },
    status: syncStatus(),
    mailConfigured: mailConfigured(),
    rooms: all('SELECT id, name, booking_names FROM rooms WHERE active = 1 ORDER BY sort, name'),
    unmatched: all('SELECT * FROM bookings WHERE room_id IS NULL AND cancelled = 0 AND date >= ? ORDER BY date, time LIMIT 50', today),
    upcoming: all(`
      SELECT b.*, r.name AS room_name, (SELECT COUNT(*) FROM game_players gp WHERE gp.game_id = b.game_id) AS signed
      FROM bookings b LEFT JOIN rooms r ON r.id = b.room_id
      WHERE b.date >= ? ORDER BY b.date, b.time LIMIT 200`, today),
  });
});

adminApi.put('/bookings/settings', (req, res) => {
  const b = req.body || {};
  const patch = {};
  if (b.icalUrl !== undefined) {
    const u = str(b.icalUrl, 1000);
    if (u && !/^(https?|webcal):\/\//i.test(u)) throw bad('The calendar address should start with https://');
    patch.icalUrl = u;
  }
  for (const k of ['onlyBookedTimes', 'autoInvite']) if (b[k] !== undefined) patch[k] = Boolean(b[k]);
  if (b.syncMinutes !== undefined) patch.syncMinutes = Math.max(2, Math.min(240, Number(b.syncMinutes) || 10));
  if (b.daysAhead !== undefined) patch.daysAhead = Math.max(7, Math.min(365, Number(b.daysAhead) || 60));
  if (b.inviteSubject !== undefined) patch.inviteSubject = str(b.inviteSubject, 200);
  if (b.inviteMessage !== undefined) patch.inviteMessage = String(b.inviteMessage || '').slice(0, 5000);
  saveSettings({ bookings: patch });
  startBookingSync();
  res.json({ ok: true });
});

adminApi.post('/bookings/sync', async (req, res) => {
  res.json({ status: await syncCalendar() });
});

adminApi.post('/bookings/webhook-token', (req, res) => {
  regenerateWebhookToken();
  res.json({ ok: true });
});

adminApi.put('/rooms/:id/booking-names', (req, res) => {
  const names = String(req.body?.booking_names || '').split(',').map((s) => s.trim()).filter(Boolean).join(', ').slice(0, 500);
  run('UPDATE rooms SET booking_names = ? WHERE id = ?', names, req.params.id);
  res.json({ ok: true, matched: rematchRooms() });
});

adminApi.post('/bookings/:id/invite', async (req, res) => {
  const r = await sendInvite(Number(req.params.id));
  if (!r.ok) throw bad(`Email failed: ${r.error || 'not sent'}`);
  res.json({ ok: true });
});

adminApi.post('/bookings/:id/cancel', (req, res) => {
  cancelBooking(Number(req.params.id));
  res.json({ ok: true });
});

// ---------- admins ----------

adminApi.get('/admins', (req, res) => res.json(listAdmins()));

function gmIdFrom(v) {
  const id = num(v);
  if (id === null) return null;
  if (!get('SELECT 1 FROM gamemasters WHERE id = ?', id)) throw bad('Choose a game master from the list.');
  return id;
}

adminApi.post('/admins', (req, res) => {
  const username = str(req.body?.username, 40), password = String(req.body?.password || '');
  const role = ROLES.includes(req.body?.role) ? req.body.role : 'staff';
  if (!/^[\w.@-]{3,40}$/.test(username)) throw bad('Usernames are 3-40 letters, numbers, dots, dashes or @.');
  if (password.length < 10) throw bad('Passwords need at least 10 characters.');
  if (get('SELECT 1 FROM admins WHERE username = ?', username)) throw bad('That username is taken.');
  res.json({ id: createAdmin({ username, name: str(req.body?.name, 80), password, role, gamemaster_id: gmIdFrom(req.body?.gamemaster_id) }) });
});

adminApi.put('/admins/:id', (req, res) => {
  const id = Number(req.params.id);
  const a = get('SELECT * FROM admins WHERE id = ?', id);
  if (!a) throw bad('Login not found.', 404);
  const role = req.body?.role === undefined ? a.role : req.body.role;
  if (!ROLES.includes(role)) throw bad('Choose Admin or Staff.');
  if (a.role === 'admin' && role !== 'admin') {
    if (id === req.admin.id) throw bad("You can't take away your own admin access. Ask another admin.");
    if (adminCount() <= 1) throw bad('There must be at least one admin.');
  }
  updateAdmin(id, {
    name: req.body?.name === undefined ? undefined : str(req.body.name, 80),
    role,
    gamemaster_id: req.body?.gamemaster_id === undefined ? undefined : gmIdFrom(req.body.gamemaster_id),
  });
  if (a.role !== role) signOutEverywhere(id); // new permissions apply from their next login
  res.json({ ok: true });
});

adminApi.put('/admins/:id/password', async (req, res) => {
  const id = Number(req.params.id);
  if (!get('SELECT 1 FROM admins WHERE id = ?', id)) throw bad('Login not found.', 404);
  const password = String(req.body?.password || '');
  if (password.length < 10) throw bad('Passwords need at least 10 characters.');
  await setAdminPassword(id, password, id === req.admin.id ? req : null);
  res.json({ ok: true });
});

adminApi.delete('/admins/:id', (req, res) => {
  const id = Number(req.params.id);
  const a = get('SELECT * FROM admins WHERE id = ?', id);
  if (!a) throw bad('Login not found.', 404);
  if (id === req.admin.id) throw bad("You can't delete your own login.");
  if (a.role === 'admin' && adminCount() <= 1) throw bad('There must be at least one admin.');
  run('DELETE FROM admins WHERE id = ?', id);
  res.json({ ok: true });
});

// ---------- links / QR ----------

adminApi.get('/qr.svg', async (req, res) => {
  const text = String(req.query.text || config.baseUrl).slice(0, 500);
  const hex = (v, d) => (/^#?[0-9a-f]{6}$/i.test(String(v || '')) ? `#${String(v).replace('#', '')}` : d);
  const margin = Math.max(0, Math.min(4, Number.parseInt(req.query.margin, 10) || 1));
  res.setHeader('Content-Type', 'image/svg+xml');
  res.send(await QRCode.toString(text, { type: 'svg', margin, errorCorrectionLevel: 'M', color: { dark: hex(req.query.dark, '#000000'), light: hex(req.query.light, '#ffffff') } }));
});

// Setup → Wording: every guest-facing line, its default and what's saved.
adminApi.get('/wording', (req, res) => {
  res.json({
    groups: WORDING.map((g) => ({ ...g, items: g.items.map(([key, label, def, o = {}]) => ({ key: `${g.id}.${key}`, label, default: def, ...o })) })),
    values: allWording(),
  });
});

// ---------- email marketing (admin only: not in STAFF_ROUTES) ----------

adminApi.post('/marketing/image', (req, res) => res.json({ image: saveUpload(req.body?.image) }));
adminApi.use('/marketing', marketingAdmin);

// ---------- Instagram / Facebook (admin only: not in STAFF_ROUTES) ----------

adminApi.use('/social', socialAdmin);

// ---------- Discord bot (admin only) ----------

adminApi.use('/discord', discordAdmin);
