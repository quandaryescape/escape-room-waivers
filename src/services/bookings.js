// Bookings from the booking system (Resova today). Two ways in:
//  - the Google Calendar Resova writes bookings to (read through its secret iCal address), and
//  - webhooks (Resova's, or any other system's), which also carry the booker's email and phone.
// Rooms are private, so a booking is one room at one date/time and gets its own game.
// Swapping booking software later means sending its bookings to the generic webhook (or writing
// one more small parser here); nothing else changes.

import crypto from 'node:crypto';
import ical from 'node-ical';
import { config } from '../config.js';
import { all, get, run, tx, nowIso } from '../db.js';
import { getSettings, getValue, setValue } from '../settings.js';
import { todayYmd, nowHm, addDays, isYmd, isHm, fmtDate, fmtTime } from '../lib/time.js';
import { signToken } from '../lib/security.js';
import { sendMail, mailConfigured } from '../lib/mail.js';
import { wrapEmail, textToHtml } from '../lib/email-layout.js';
import { findOrCreateGame, playerCount } from './games.js';

const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const pick = (o, ...keys) => {
  for (const k of keys) {
    const v = k.split('.').reduce((x, p) => (x == null ? undefined : x[p]), o);
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
};
// Like pick, but only plain strings/numbers (Resova nests objects under some keys).
const pickStr = (o, ...keys) => {
  for (const k of keys) {
    const v = pick(o, k);
    if (typeof v === 'string' || typeof v === 'number') return String(v).trim();
  }
  return '';
};
const norm = (s) => str(s).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();

// ---------- room matching ----------

// Finds the room whose name (or one of its "also called" names) appears in the booking's item name.
export function matchRoom(itemName) {
  const hay = ` ${norm(itemName)} `;
  if (!hay.trim()) return null;
  let best = null, bestLen = 0;
  for (const r of all('SELECT id, name, booking_names FROM rooms WHERE active = 1')) {
    const names = [r.name, ...str(r.booking_names).split(',')].map(norm).filter(Boolean);
    for (const n of names) if (hay.includes(` ${n} `) && n.length > bestLen) { best = r; bestLen = n.length; }
  }
  return best;
}

const slotKey = (roomId, item, date, time) => (roomId ? `slot:${roomId}:${date}:${time}` : `item:${norm(item)}:${date}:${time}`);

// ---------- games ----------

function linkGame(b) {
  if (!b.room_id || b.cancelled) return;
  const g = findOrCreateGame(b.room_id, b.date, b.time);
  run('UPDATE games SET booking_ref = ?, booking_source = ?, booked_by = ?, booked_players = ? WHERE id = ?',
    b.ref || null, b.source, b.customer_name || null, b.players ?? null, g.id);
  if (b.game_id !== g.id) run('UPDATE bookings SET game_id = ? WHERE id = ?', g.id, b.id);
}

// Detach a cancelled/moved booking from its game. An empty, unfinished game is removed.
function unlinkGame(b) {
  if (!b.game_id) return;
  run('UPDATE games SET booking_ref = NULL, booking_source = NULL, booked_by = NULL, booked_players = NULL WHERE id = ?', b.game_id);
  const g = get('SELECT status FROM games WHERE id = ?', b.game_id);
  if (g && g.status === 'open' && !playerCount(b.game_id)) run('DELETE FROM games WHERE id = ?', b.game_id);
  run('UPDATE bookings SET game_id = NULL WHERE id = ?', b.id);
}

// ---------- saving bookings ----------

// b: { item_name, date, time, customer_name, customer_email, customer_phone, players, ref, resova_id,
//      calendar_uid, status, cancelled }. Returns { booking, created } or null if it isn't usable.
export function upsertBooking(b, { source }) {
  if (!isYmd(b.date) || !isHm(b.time)) return null;
  const room = matchRoom(b.item_name);
  const key = slotKey(room?.id, b.item_name, b.date, b.time);
  const cancelled = b.cancelled ? 1 : 0;

  return tx(() => {
    // Resova sends updates with the same booking id; if the time or room changed, move it.
    let row = b.resova_id ? get('SELECT * FROM bookings WHERE resova_id = ?', b.resova_id) : null;
    if (row && row.ext_key !== key) {
      const clash = get('SELECT * FROM bookings WHERE ext_key = ?', key);
      if (clash) {
        if (clash.resova_id && clash.resova_id !== b.resova_id) {
          row = clash; // a different booking already holds that slot; just update it
        } else {
          unlinkGame(clash);
          run('DELETE FROM bookings WHERE id = ?', clash.id);
        }
      }
      if (row.ext_key !== key) {
        unlinkGame(row);
        run('UPDATE bookings SET ext_key = ?, room_id = ?, date = ?, time = ?, game_id = NULL WHERE id = ?', key, room?.id ?? null, b.date, b.time, row.id);
      }
    }
    if (!row) row = get('SELECT * FROM bookings WHERE ext_key = ?', key);

    let created = false;
    if (!row) {
      const id = Number(run(
        `INSERT INTO bookings (ext_key, source, item_name, room_id, date, time, customer_name, customer_email, customer_phone,
           players, ref, resova_id, calendar_uid, status, cancelled, token)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        key, source, str(b.item_name), room?.id ?? null, b.date, b.time, str(b.customer_name), str(b.customer_email).toLowerCase() || null,
        str(b.customer_phone) || null, b.players ?? null, str(b.ref) || null, str(b.resova_id) || null, str(b.calendar_uid) || null,
        str(b.status), cancelled, crypto.randomBytes(9).toString('base64url'),
      ).lastInsertRowid);
      row = get('SELECT * FROM bookings WHERE id = ?', id);
      created = true;
    } else {
      // Newer details win, but never blank out what we already know (the calendar has no email).
      run(`UPDATE bookings SET source = ?, item_name = COALESCE(NULLIF(?, ''), item_name), room_id = ?,
             customer_name = COALESCE(NULLIF(?, ''), customer_name), customer_email = COALESCE(NULLIF(?, ''), customer_email),
             customer_phone = COALESCE(NULLIF(?, ''), customer_phone), players = COALESCE(?, players), ref = COALESCE(NULLIF(?, ''), ref),
             resova_id = COALESCE(NULLIF(?, ''), resova_id), calendar_uid = COALESCE(NULLIF(?, ''), calendar_uid),
             status = COALESCE(NULLIF(?, ''), status), cancelled = ?, updated_at = ? WHERE id = ?`,
        source, str(b.item_name), room?.id ?? null, str(b.customer_name), str(b.customer_email).toLowerCase(), str(b.customer_phone),
        b.players ?? null, str(b.ref), str(b.resova_id), str(b.calendar_uid), str(b.status), cancelled, nowIso(), row.id);
      row = get('SELECT * FROM bookings WHERE id = ?', row.id);
    }

    if (row.cancelled) unlinkGame(row);
    else linkGame(row);
    return { booking: get('SELECT * FROM bookings WHERE id = ?', row.id), created };
  });
}

export function cancelBooking(id) {
  const row = get('SELECT * FROM bookings WHERE id = ?', id);
  if (!row) return;
  tx(() => {
    run(`UPDATE bookings SET cancelled = 1, updated_at = ? WHERE id = ?`, nowIso(), id);
    unlinkGame(row);
  });
}

// Bookings that arrived before a room name was set up get matched again.
export function rematchRooms() {
  let n = 0;
  for (const b of all('SELECT * FROM bookings WHERE room_id IS NULL AND cancelled = 0 AND date >= ?', addDays(todayYmd(), -1))) {
    const room = matchRoom(b.item_name);
    if (!room) continue;
    const key = slotKey(room.id, b.item_name, b.date, b.time);
    if (get('SELECT 1 FROM bookings WHERE ext_key = ?', key)) continue;
    run('UPDATE bookings SET room_id = ?, ext_key = ? WHERE id = ?', room.id, key, b.id);
    linkGame(get('SELECT * FROM bookings WHERE id = ?', b.id));
    n++;
  }
  return n;
}

// ---------- Resova (and generic) webhooks ----------

// Turns a Resova booking (plus its transaction, if we have it), or a flat object from another
// system, into our shape.
export function normalizeWebhookBooking(b, txn = {}) {
  const customer = pick(txn, 'customer') || pick(b, 'customer') || {};
  const first = pickStr(customer, 'first_name', 'firstname');
  const last = pickStr(customer, 'last_name', 'lastname');
  const date = pickStr(b, 'booking_date', 'date', 'time.date', 'start_date').slice(0, 10);
  let time = pickStr(b, 'booking_time', 'time.start_time', 'time.time', 'start_time', 'time');
  const m = /^(\d{1,2}):(\d{2})/.exec(time);
  time = m ? `${m[1].padStart(2, '0')}:${m[2]}` : '';
  const status = pickStr(b, 'status', 'booking_status').toLowerCase();
  return {
    resova_id: pickStr(b, 'id', 'booking_id', 'bookingId'),
    ref: pickStr(txn, 'reference', 'ref', 'id') || pickStr(b, 'reference', 'ref', 'transaction_id', 'transaction.id'),
    item_name: pickStr(b, 'item.name', 'item_name', 'item', 'room', 'game', 'experience', 'activity'),
    customer_name: pickStr(b, 'customer_name', 'customer.name', 'name') || `${first} ${last}`.trim(),
    customer_email: pickStr(customer, 'email') || pickStr(b, 'customer_email', 'email'),
    customer_phone: pickStr(customer, 'mobile', 'telephone', 'phone') || pickStr(b, 'customer_phone', 'phone'),
    date,
    time,
    players: Number(pick(b, 'total_quantity', 'players', 'guests', 'quantity', 'people', 'participants_count')) || null,
    status,
    cancelled: /cancel/.test(status),
  };
}

// Accepts whatever a webhook sends: a transaction with bookings[], a single booking,
// { data: ... } wrappers, or a flat payload from Make.com / another booking system.
export function ingestWebhook(payload, source = 'webhook') {
  const event = pickStr(payload, 'event', 'type', 'event_type', 'action').toLowerCase();
  let body = payload;
  for (let i = 0; i < 3 && body && typeof body === 'object' && !Array.isArray(body); i++) {
    const inner = pick(body, 'data', 'payload', 'transaction', 'booking', 'object');
    if (inner && typeof inner === 'object') body = inner; else break;
  }
  const items = Array.isArray(body) ? body : [body];
  const results = [];
  for (const it of items) {
    if (!it || typeof it !== 'object') continue;
    const list = Array.isArray(it.bookings) && it.bookings.length
      ? it.bookings.map((b) => normalizeWebhookBooking(b, it))
      : [normalizeWebhookBooking(it, pick(payload, 'transaction') || {})];
    for (const nb of list) {
      if (/cancel/.test(event)) nb.cancelled = true;
      // Test pings and payloads without a date/time aren't bookings.
      if (!nb.date || !nb.time) continue;
      const r = upsertBooking(nb, { source });
      if (r) results.push(r);
    }
  }
  for (const r of results) if (r.created || !r.booking.invited_at) maybeAutoInvite(r.booking);
  return { event, bookings: results.length, created: results.filter((r) => r.created).length };
}

// ---------- Resova calendars ----------

// Two calendar formats are understood:
//
// 1. Resova's own iCal feed (https://<you>.resova.us/...):
//      title "Haunted Mansion" or "The Vault: Pat Smith"
//      description "Private Booking,\nPat Smith,\n6 Players"
//      URL "https://<admin>.resova.us/transaction/8012" (the booking's transaction number)
//    Blocked-out times are "Haunted Mansion - All Blocked" / "No bookings made" and are ignored.
//
// 2. The Google Calendar copy Resova can write to:
//      title "Booking - Haunted Mansion: Pat Smith"
//      description "Booking ref: #7962  Customer: Pat Smith  ===  Tickets (1 per player) x7  ===  Transaction total: ..."
//    Room blocks ("Block - The Vault") are ignored.
const propText = (v) => str(v?.val ?? v);

export function parseCalendarEvent(ev) {
  const title = propText(ev.summary);
  if (!title || /\ball blocked\b/i.test(title) || /^\s*block(ed)?\b/i.test(title)) return null;
  const desc = propText(ev.description).replace(/<[^>]+>/g, ' ');
  if (/^\s*no bookings? made\b/i.test(desc)) return null;
  const start = ev.start instanceof Date ? ev.start : new Date(ev.start);
  if (Number.isNaN(start.getTime()) || ev.datetype === 'date') return null;

  let item, customer, ref, players;
  if (/^\s*booking\b/i.test(title)) {
    item = title.match(/^\s*booking\s*[-–:]\s*([^:]+?)\s*(?::|$)/i)?.[1] || title;
    customer = title.match(/:\s*(.+)$/)?.[1]?.trim() || desc.match(/customer:\s*([^=\n]+?)\s*(?:=|$)/im)?.[1]?.trim() || '';
    ref = desc.match(/booking ref:\s*#?\s*([\w-]+)/i)?.[1] || '';
    players = [...desc.matchAll(/(?:ticket|player)[^=\n]*?\bx\s*(\d+)/gi)].reduce((n, m) => n + Number(m[1]), 0) || null;
  } else {
    ref = propText(ev.url).match(/\/transactions?\/(\w+)/i)?.[1] || '';
    const lines = desc.split(/\r?\n|\\n/).map((l) => l.replace(/[,;]\s*$/, '').trim()).filter(Boolean);
    const countLine = lines.find((l) => /^\d+\s+[A-Za-z]+$/.test(l));
    players = countLine ? Number(countLine.match(/^\d+/)[0]) : null;
    // Only events that point at a Resova transaction (or list a head count) are bookings.
    if (!ref && !players) return null;
    item = title.split(':')[0].trim();
    customer = lines.find((l) => l !== countLine && !/\b(booking|ticket|package|group|private|public)\b/i.test(l))
      || title.split(':').slice(1).join(':').trim() || '';
  }
  return {
    calendar_uid: `${str(ev.uid)}:${start.getTime()}`,
    item_name: item,
    customer_name: customer,
    ref,
    players: players || null,
    date: todayYmd(config.tz, start),
    time: nowHm(config.tz, start),
    status: str(ev.status).toLowerCase() === 'cancelled' ? 'cancelled' : 'confirmed',
    cancelled: str(ev.status).toLowerCase() === 'cancelled',
  };
}

// Reads the calendar (iCal text) and saves bookings in [from, to]. Bookings we saw in the calendar
// before that are now missing were cancelled or moved in Resova.
export function ingestCalendar(icsText, { from, to }) {
  const data = ical.sync.parseICS(icsText);
  const seen = new Set();
  let count = 0, created = 0;
  const createdRows = [];
  for (const ev of Object.values(data)) {
    if (!ev || ev.type !== 'VEVENT') continue;
    const b = parseCalendarEvent(ev);
    if (!b || b.date < from || b.date > to) continue;
    if (b.cancelled) continue; // treated as missing below
    const r = upsertBooking(b, { source: 'calendar' });
    if (!r) continue;
    seen.add(r.booking.id);
    count++;
    if (r.created) { created++; createdRows.push(r.booking); }
  }
  let cancelled = 0;
  for (const b of all('SELECT id FROM bookings WHERE calendar_uid IS NOT NULL AND cancelled = 0 AND date BETWEEN ? AND ?', from, to)) {
    if (!seen.has(b.id)) { cancelBooking(b.id); cancelled++; }
  }
  return { bookings: count, created, cancelled };
}

export function calendarUrl() {
  return getSettings().bookings.icalUrl || process.env.BOOKINGS_ICAL_URL || '';
}

let syncing = null;
export function syncCalendar() {
  if (syncing) return syncing;
  syncing = (async () => {
    const url = calendarUrl();
    if (!url) return setStatus(false, 'No calendar address set up yet.');
    try {
      const res = await fetch(url.replace(/^webcal:/i, 'https:'), { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`The calendar address answered ${res.status}. Check it's the secret iCal address.`);
      const text = await res.text();
      if (!text.includes('BEGIN:VCALENDAR')) throw new Error("That address didn't return a calendar. Use Resova's iCal link or Google's \"Secret address in iCal format\".");
      const today = todayYmd();
      const r = ingestCalendar(text, { from: addDays(today, -1), to: addDays(today, getSettings().bookings.daysAhead) });
      return setStatus(true, `${r.bookings} bookings in the calendar, ${r.created} new${r.cancelled ? `, ${r.cancelled} cancelled` : ''}.`);
    } catch (err) {
      return setStatus(false, err.name === 'TimeoutError' ? 'The calendar took too long to answer.' : err.message);
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

function setStatus(ok, message) {
  const s = { ok, message, at: nowIso() };
  setValue('booking_sync', s);
  return s;
}

export const syncStatus = () => getValue('booking_sync') || null;

let timer = null;
export function startBookingSync() {
  clearInterval(timer);
  if (config.testMode) return; // a test copy doesn't poll the real booking calendar
  const minutes = Math.max(2, Number(getSettings().bookings.syncMinutes) || 10);
  timer = setInterval(() => { if (calendarUrl()) syncCalendar(); }, minutes * 60_000);
  timer.unref();
  setTimeout(() => { if (calendarUrl()) syncCalendar(); }, 5_000).unref();
}

// ---------- webhook secret ----------

export function webhookToken() {
  let t = getValue('hook_token');
  if (!t) { t = crypto.randomBytes(18).toString('base64url'); setValue('hook_token', t); }
  return t;
}
export function regenerateWebhookToken() {
  setValue('hook_token', crypto.randomBytes(18).toString('base64url'));
  return webhookToken();
}

// ---------- waiver links + invite email ----------

export const groupLink = (b) => `${config.baseUrl}/b/${b.token}`;

// The booker's own link pre-fills their details if they've been here before (matched by the
// booking's email + name). Only sent to the booker's inbox, so the email itself is the proof.
export function personalLink(b) {
  if (!b.customer_email) return { url: groupLink(b), customerId: null };
  const parts = str(b.customer_name).split(/\s+/);
  const last = parts.length > 1 ? parts[parts.length - 1] : '';
  const c = (last && get(`SELECT id FROM customers WHERE is_minor = 0 AND email = ? COLLATE NOCASE AND last_name = ? COLLATE NOCASE ORDER BY updated_at DESC LIMIT 1`, b.customer_email, last))
    || get(`SELECT id FROM customers WHERE is_minor = 0 AND email = ? COLLATE NOCASE AND (SELECT COUNT(*) FROM customers c2 WHERE c2.is_minor = 0 AND c2.email = customers.email COLLATE NOCASE) = 1`, b.customer_email);
  if (!c) return { url: groupLink(b), customerId: null };
  // Valid until two days after the game.
  const until = Date.parse(`${addDays(b.date, 2)}T12:00:00Z`);
  const ttl = Math.max(86400, Math.round((until - Date.now()) / 1000));
  return { url: `${groupLink(b)}?me=${encodeURIComponent(signToken({ cid: c.id, b: b.id }, ttl))}`, customerId: c.id };
}

export async function sendInvite(bookingId) {
  const b = get('SELECT b.*, r.name AS room_name FROM bookings b LEFT JOIN rooms r ON r.id = b.room_id WHERE b.id = ?', bookingId);
  if (!b) throw Object.assign(new Error('Booking not found.'), { status: 404 });
  if (!b.customer_email) throw Object.assign(new Error("This booking has no email address (calendar bookings don't include one; the Resova webhook does)."), { status: 400 });
  if (!mailConfigured()) throw Object.assign(new Error('Email sending is not set up yet (SMTP settings).'), { status: 400 });
  const s = getSettings();
  const me = personalLink(b);
  const vars = {
    name: str(b.customer_name).split(/\s+/)[0] || 'there',
    room: b.room_name || b.item_name,
    date: fmtDate(b.date),
    time: fmtTime(b.time),
    business: s.business.name,
    myLink: me.url,
    groupLink: groupLink(b),
  };
  const fill = (t) => str(t).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
  const text = fill(s.bookings.inviteMessage);
  const esc = (x) => String(x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const html = wrapEmail({ title: fill(s.bookings.inviteSubject), content: textToHtml(text) });
  const r = await sendMail({ to: b.customer_email, subject: fill(s.bookings.inviteSubject), text, html, customerId: me.customerId, kind: 'booking_invite' });
  if (r.ok) run('UPDATE bookings SET invited_at = ?, invite_error = NULL WHERE id = ?', nowIso(), b.id);
  else run('UPDATE bookings SET invite_error = ? WHERE id = ?', r.error || 'not sent', b.id);
  return r;
}

function maybeAutoInvite(b) {
  const s = getSettings().bookings;
  if (!s.autoInvite || !mailConfigured() || b.cancelled || !b.customer_email || b.invited_at) return;
  if (b.date < todayYmd()) return;
  sendInvite(b.id).catch((err) => console.error('invite failed', err.message));
}

// ---------- reading ----------

export function bookingByToken(token) {
  return get(`SELECT b.*, r.name AS room_name FROM bookings b LEFT JOIN rooms r ON r.id = b.room_id WHERE b.token = ?`, str(token));
}

// For the waiver page: each time slot with whether it's booked and how many have signed.
export function slotsWithBookings(roomId, ymd, slotTimes) {
  const bookings = all('SELECT time, players FROM bookings WHERE room_id = ? AND date = ? AND cancelled = 0', roomId, ymd);
  const games = all(`SELECT time, (SELECT COUNT(*) FROM game_players gp WHERE gp.game_id = g.id) AS signed FROM games g WHERE room_id = ? AND date = ?`, roomId, ymd);
  return [...new Set([...slotTimes, ...bookings.map((b) => b.time)])].sort().map((time) => {
    const b = bookings.find((x) => x.time === time);
    return { time, booked: Boolean(b), players: b?.players ?? null, signed: games.find((g) => g.time === time)?.signed || 0 };
  });
}
