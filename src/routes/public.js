import sharp from 'sharp';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
// API used by the public waiver page. No login; rate limited where it matters.

import { Router } from 'express';
import { all, get, run } from '../db.js';
import { getSettings } from '../settings.js';
import { wordingFor } from '../wording.js';
import { todayYmd, isYmd, addDays } from '../lib/time.js';
import { rateLimit, signToken, verifyToken } from '../lib/security.js';
import { slotsWithBookings, bookingByToken } from '../services/bookings.js';
import QRCode from 'qrcode';
import { config } from '../config.js';
import { ratingByToken, recordRating, recordFeedback, recordSiteClick, afterRating } from '../services/reviews.js';
import { GAME_LIST_SQL } from '../services/games.js';
import { PERIODS, topTeams, roomStats, recentEscapes, publicGame, photosPublic } from '../services/leaderboard.js';
import { thumbFile, emailFile, photoAbs, overlaySettings } from '../lib/photos.js';
import { gmByToken, saveTips, MAX_TIPS, tipLinks, tipPageUrl, savePayments, gmByTipToken, saveProfile, gmProfile, PROFILE_LIMITS } from '../services/gamemasters.js';
import { slotsFor } from '../services/games.js';
import { liveGames } from '../services/live.js';
import { waiverForRoom } from '../services/waivers.js';
import { lookupReturning } from '../services/customers.js';
import { signWaiver, setTeamName, genderOptions } from '../services/signing.js';

export const publicApi = Router();

// Rate limits: everyone on the venue Wi-Fi shares one internet address, so busy routes also count per email.
const byEmail = (req) => `${req.ip}|${String(req.body?.email || req.body?.signer?.email || '').trim().toLowerCase()}`;


const uploadUrl = (p) => (p ? `/${p.replace(/^\/+/, '')}` : null);

publicApi.get('/config', (req, res) => {
  const s = getSettings();
  const ws = s.waiver;
  res.json({
    business: { name: s.business.name, website: s.business.website, logo: uploadUrl(s.business.logo) },
    colors: s.colors,
    waiver: {
      minorsEnabled: ws.minorsEnabled,
      adultAge: ws.adultAge,
      maxMinors: ws.maxMinors,
      requireMinorBirthdate: ws.requireMinorBirthdate,
      returningCheckin: ws.returningCheckin,
      askTeamName: ws.askTeamName,
      emailRequired: ws.emailRequired,
      advanceDays: ws.advanceDays,
      kioskResetSeconds: ws.kioskResetSeconds,
    },
    text: wordingFor('waiver', s),
    genderOptions: genderOptions(ws.genderOptions),
    questions: s.questions.filter((q) => q.active).map(({ key, type, label, help, mode, options, required, default: def, builtin }) => ({
      key, type, label, help, mode, options, required, default: def, builtin,
    })),
    referralSources: all('SELECT id, name FROM referral_sources WHERE active = 1 ORDER BY sort, name'),
    rooms: all('SELECT id, name, image FROM rooms WHERE active = 1 ORDER BY sort, name').map((r) => ({ ...r, image: uploadUrl(r.image) })),
    today: todayYmd(),
    testMode: config.testMode,
  });
});

publicApi.get('/slots', (req, res) => {
  const roomId = Number(req.query.room);
  const date = String(req.query.date || '');
  if (!roomId || !isYmd(date)) return res.status(400).json({ error: 'Room and date are required.' });
  let slots = slotsWithBookings(roomId, date, slotsFor(roomId, date));
  // Optionally show only booked times, so guests can't pick the wrong one. Falls back to every
  // time if the day has no bookings (walk-ins, or sync not working) or the guest asks for all.
  const filtered = getSettings().bookings.onlyBookedTimes && req.query.all !== '1' && slots.some((s) => s.booked);
  if (filtered) slots = slots.filter((s) => s.booked);
  res.json({ slots, filtered });
});

// The live page (/live): today's games around now, to tap instead of choosing room then time.
publicApi.get('/live', (req, res) => {
  const live = liveGames();
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ...live, games: live.games.map((g) => ({ ...g, image: uploadUrl(g.image) })) });
});

// ---------- leaderboard + public game pages ----------

const boardCache = new Map();
publicApi.get('/leaderboard', (req, res) => {
  const s = getSettings();
  const lb = s.leaderboard;
  if (!lb.enabled) return res.status(404).json({ error: 'The leaderboard is turned off.' });
  const period = PERIODS[req.query.period] ? req.query.period : lb.defaultPeriod;
  res.setHeader('Cache-Control', 'public, max-age=30');
  const hit = boardCache.get(period);
  if (hit && Date.now() - hit.at < 30_000) return res.json(hit.data);
  const rooms = all('SELECT id, name, image FROM rooms WHERE active = 1 ORDER BY sort, name');
  const data = {
    title: lb.title,
    business: { name: s.business.name, logo: uploadUrl(s.business.logo), website: s.business.website },
    colors: s.colors,
    text: wordingFor('board', s),
    periods: PERIODS,
    period,
    tvSeconds: lb.tvSeconds,
    cluePenaltySeconds: lb.cluePenaltySeconds,
    boards: rooms.map((r) => ({ room: { ...r, image: uploadUrl(r.image) }, stats: roomStats(r.id, period), top: topTeams(r.id, period, lb.topCount) })),
    recent: lb.showRecent ? recentEscapes(8) : [],
  };
  boardCache.set(period, { at: Date.now(), data });
  res.json(data);
});

publicApi.get('/games/:token', (req, res) => {
  const g = publicGame(req.params.token);
  if (!g) return res.status(404).json({ error: "We couldn't find that game." });
  const s = getSettings();
  if (!s.leaderboard.enabled) { g.rank = null; g.rankAllTime = null; }
  res.json({ ...g, business: { name: s.business.name, logo: uploadUrl(s.business.logo), website: s.business.website }, colors: s.colors, text: wordingFor('game', s), leaderboard: s.leaderboard.enabled, bookUrl: s.results.bookUrl });
});

publicApi.get('/games/:token/photos/:id', async (req, res) => {
  const game = get(`${GAME_LIST_SQL} WHERE g.public_token = ?`, String(req.params.token));
  const photo = game && get('SELECT * FROM photos WHERE id = ? AND game_id = ? AND selected = 1', Number(req.params.id), game.id);
  if (!photo || game.status !== 'completed' || !photosPublic(game.id)) return res.status(404).end();
  const border = Boolean(photo.use_border) && overlaySettings(game.room_id).overlay.style !== 'none';
  const rel = req.query.size === 'thumb' ? await thumbFile(photo, game, border) : await emailFile(photo, game);
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.sendFile(photoAbs(rel));
});

// Game master's own tips page (/gm/<token>): their private link from the admin.
publicApi.get('/gm/:token', (req, res) => {
  const gm = gmByToken(req.params.token);
  if (!gm) return res.status(404).json({ error: 'This link is no longer valid. Ask a manager for a new one.' });
  const s = getSettings();
  const full = get('SELECT * FROM gamemasters WHERE id = ?', gm.id);
  res.json({
    name: gm.name, tips: gm.tips, maxLength: MAX_TIPS,
    venmo: full.venmo || '', cashapp: full.cashapp || '', paypal: full.paypal || '',
    photo: full.photo ? `/${full.photo}` : null, tagline: full.tagline || '', bio: full.bio || '', fun_fact: full.fun_fact || '',
    favorite_room_id: full.favorite_room_id || '', instagram: full.instagram || '', limits: PROFILE_LIMITS,
    rooms: all('SELECT id, name FROM rooms WHERE active = 1 ORDER BY sort, name'),
    cardHeading: s.results.gmCardHeading || 'Your game master',
    tipPage: full.tip_token ? tipPageUrl(full.tip_token) : null, tipLinks: tipLinks(full),
    heading: (s.results.gmTipsHeading || '').replace('{gm}', gm.name),
    business: { name: s.business.name, logo: uploadUrl(s.business.logo) }, colors: s.colors,
  });
});

publicApi.post('/gm/:token', rateLimit({ windowMs: 60_000, max: 20 }), (req, res) => {
  const gm = gmByToken(req.params.token);
  if (!gm) return res.status(404).json({ error: 'This link is no longer valid. Ask a manager for a new one.' });
  if (req.body?.tips !== undefined) saveTips(gm.id, req.body.tips);
  savePayments(gm.id, { venmo: req.body?.venmo, cashapp: req.body?.cashapp, paypal: req.body?.paypal });
  const b = req.body || {};
  saveProfile(gm.id, { tagline: b.tagline, bio: b.bio, fun_fact: b.fun_fact, favorite_room_id: b.favorite_room_id, instagram: b.instagram });
  const full = get('SELECT venmo, cashapp, paypal, tip_token FROM gamemasters WHERE id = ?', gm.id);
  res.json({ ok: true, tipPage: full.tip_token ? tipPageUrl(full.tip_token) : null, tipLinks: tipLinks(full) });
});

// A game master's own photo for their card (square, shrunk, EXIF removed). remove: true deletes it.
publicApi.post('/gm/:token/photo', rateLimit({ windowMs: 60_000, max: 10 }), async (req, res, next) => {
  try {
    const gm = gmByToken(req.params.token);
    if (!gm) return res.status(404).json({ error: 'This link is no longer valid. Ask a manager for a new one.' });
    const old = get('SELECT photo FROM gamemasters WHERE id = ?', gm.id)?.photo;
    let rel = null;
    if (!req.body?.remove) {
      const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body?.dataUrl || ''));
      if (!m) return res.status(400).json({ error: 'Choose a JPG or PNG photo.' });
      const buf = Buffer.from(m[2], 'base64');
      if (buf.length > 6 * 1024 * 1024) return res.status(400).json({ error: 'That photo is too large.' });
      rel = `uploads/gm-${gm.id}-${crypto.randomBytes(5).toString('hex')}.jpg`;
      fs.mkdirSync(path.join(config.dataDir, 'uploads'), { recursive: true });
      await sharp(buf).rotate().resize(480, 480, { fit: 'cover', position: 'attention' }).jpeg({ quality: 84, mozjpeg: true }).toFile(path.join(config.dataDir, rel));
    }
    run('UPDATE gamemasters SET photo = ? WHERE id = ?', rel, gm.id);
    if (old && old !== rel) fs.rmSync(path.join(config.dataDir, old), { force: true });
    res.json({ photo: rel ? `/${rel}` : null });
  } catch (err) { next(err); }
});

// The rate page (/r/<token>): who's rating, then record stars / feedback / which review site they used.
publicApi.get('/rate/:token', (req, res) => {
  const r = ratingByToken(req.params.token);
  if (!r) return res.status(404).json({ error: 'This rating link isn\'t valid.' });
  const s = getSettings();
  res.json({
    stars: r.stars, feedbackSent: Boolean(r.feedback), room: r.room_name, team: r.team_name, date: r.date,
    question: s.results.ratingQuestion || 'How was your game?', after: r.stars ? afterRating(r.stars) : null,
    business: { name: s.business.name, logo: uploadUrl(s.business.logo) }, colors: s.colors, text: wordingFor('rate', s),
  });
});
publicApi.post('/rate/:token', rateLimit({ windowMs: 60_000, max: 30 }), (req, res) => res.json(recordRating(req.params.token, req.body?.stars)));
publicApi.post('/rate/:token/feedback', rateLimit({ windowMs: 60_000, max: 10 }), async (req, res, next) => {
  try { res.json(await recordFeedback(req.params.token, req.body?.text)); } catch (err) { next(err); }
});
publicApi.post('/rate/:token/click', rateLimit({ windowMs: 60_000, max: 30 }), (req, res) => { recordSiteClick(req.params.token, String(req.body?.site || '')); res.json({ ok: true }); });

// A game master's public tip page data (/tip/<token>).
publicApi.get('/tip/:token', (req, res) => {
  const gm = gmByTipToken(req.params.token);
  const links = tipLinks(gm);
  if (!gm || !links.length) return res.status(404).json({ error: 'This tip page isn\'t set up.' });
  const s = getSettings();
  res.json({ name: gm.name, links, page: tipPageUrl(gm.tip_token), profile: gmProfile(gm.id, { base: '' }), business: { name: s.business.name, logo: uploadUrl(s.business.logo) }, colors: s.colors, heading: s.results.gmCardHeading || 'Your game master', text: wordingFor('tip', s) });
});

// QR code for the waiver page (shown on the lobby TV leaderboard).
publicApi.get('/qr.svg', async (req, res) => {
  res.setHeader('Content-Type', 'image/svg+xml');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.send(await QRCode.toString(`${config.baseUrl}/`, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }));
});

// A booking's own waiver link (/b/<token>): which game it's for. Only the booker's first name is shown.
publicApi.get('/booking/:token', (req, res) => {
  const b = bookingByToken(req.params.token);
  if (!b || b.cancelled || !b.room_id) return res.status(404).json({ error: "We couldn't find that booking. It may have been changed or cancelled. You can still sign below." });
  if (b.date < addDays(todayYmd(), -1)) return res.status(410).json({ error: 'That booking has already happened.' });
  res.json({
    roomId: b.room_id, room: b.room_name, date: b.date, time: b.time,
    firstName: String(b.customer_name || '').split(/\s+/)[0] || '',
    players: b.players,
    signed: b.game_id ? get('SELECT COUNT(*) AS n FROM game_players WHERE game_id = ?', b.game_id).n : 0,
  });
});

// The booker's personal link (?me=...) from the invite email pre-fills their details.
publicApi.post('/booking-me', rateLimit({ windowMs: 60_000, max: 120 }), rateLimit({ windowMs: 60_000, max: 6, key: byEmail }), (req, res) => {
  const t = verifyToken(req.body?.token);
  if (!t?.cid) return res.json({ match: null });
  const c = get('SELECT email, last_name FROM customers WHERE id = ? AND is_minor = 0', t.cid);
  const m = c ? lookupReturning(c.email, c.last_name).find((x) => x.customer.id === t.cid) : null;
  res.json({ match: m ? { ...m, checkinToken: signToken({ cid: t.cid }, 30 * 60) } : null });
});

publicApi.get('/waiver', (req, res) => {
  const v = waiverForRoom(Number(req.query.room) || null);
  if (!v) return res.status(404).json({ error: 'No waiver has been set up yet.' });
  res.json({ versionId: v.id, body: v.body, guardianText: v.guardian_text, esignText: v.esign_text });
});

// Returning check-in: email + last name.
// Per internet address the limits are high (a whole venue on one Wi-Fi), per email they're tight.
publicApi.post('/lookup', rateLimit({ windowMs: 60_000, max: 150 }), rateLimit({ windowMs: 60_000, max: 6, key: byEmail }), (req, res) => {
  if (!getSettings().waiver.returningCheckin) return res.json({ matches: [] });
  const matches = lookupReturning(req.body?.email, req.body?.lastName).map((m) => ({
    ...m,
    // Lets the sign step update this exact record. Valid long enough to finish the form.
    checkinToken: signToken({ cid: m.customer.id }, 30 * 60),
  }));
  res.json({ matches });
});

publicApi.post('/sign', rateLimit({ windowMs: 60_000, max: 300 }), rateLimit({ windowMs: 60_000, max: 10, key: byEmail }), async (req, res, next) => {
  try {
    const result = await signWaiver(req.body || {}, { ip: req.ip, userAgent: req.get('user-agent') });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

publicApi.post('/team-name', rateLimit({ windowMs: 60_000, max: 300 }), (req, res) => {
  res.json({ teamName: setTeamName(req.body?.token, req.body?.teamName) });
});
