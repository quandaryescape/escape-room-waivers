// Customer import from a CSV export (Escape Games Global's "Export Users", or any spreadsheet).
// Columns are matched to customer fields by their header names, the admin can adjust the matching,
// and rows are merged into existing customers by email + name, so importing twice is safe.

import { all, get, run, tx, nowIso } from '../db.js';
import { ROOMS_PLAYED_OPTIONS } from '../settings.js';

// ---------- CSV ----------

// RFC 4180-ish: quoted fields, "" escapes, commas/newlines inside quotes, BOM, and ; or tab files.
export function parseCsv(text) {
  let s = String(text || '').replace(/^﻿/, '');
  const firstLine = s.slice(0, s.search(/\r?\n|$/));
  const delim = [',', ';', '\t'].map((d) => [d, firstLine.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [], field = '', inQuotes = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else if (c === '\r' && s[i + 1] === '\n') {
        // keep line breaks inside a field as plain \n
      } else field += c;
    } else if (c === '"' && field === '') inQuotes = true;
    else if (c === delim) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((v) => v.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((v) => v.trim() !== '')) rows.push(row);
  const headers = (rows.shift() || []).map((h) => h.trim());
  return { headers, rows: rows.map((r) => headers.map((_, i) => (r[i] ?? '').trim())) };
}

// ---------- column matching ----------

export const TARGETS = {
  '': 'Ignore',
  first_name: 'First name',
  last_name: 'Last name',
  full_name: 'Full name (split into first/last)',
  email: 'Email',
  phone: 'Phone',
  emergency_phone: 'Emergency phone',
  birthdate: 'Birthdate',
  gender: 'Gender',
  postal_code: 'ZIP / postal code',
  state: 'State',
  country: 'Country',
  instagram: 'Instagram',
  rooms_played: 'Escape rooms played (experience)',
  referral: 'How they heard about us',
  marketing_opt_in: 'Wants marketing emails (yes/no)',
  created_at: 'Customer since (date)',
  prior_games: 'Past games played (count)',
  prior_escapes: 'Past escapes (count)',
  prior_last_game: 'Last game date (before this system)',
  notes: 'Add to notes',
};

// Fields plus one "Past games in <room>" target per room (room:<id>), for exports with a column per room.
export function importTargets() {
  const out = { ...TARGETS };
  for (const r of all('SELECT id, name FROM rooms ORDER BY sort, name')) out[`room:${r.id}`] = `Past games in ${r.name}`;
  return out;
}

const normHeader = (h) => String(h).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const SYNONYMS = [
  ['first_name', /^(first|first ?name|given ?name|fname|forename)$/],
  ['last_name', /^(last|last ?name|surname|family ?name|lname)$/],
  ['full_name', /^(name|full ?name|customer|customer ?name)$/],
  ['email', /^e ?mail( ?address| ?addr)?$/],
  ['emergency_phone', /emergency/],
  ['phone', /^(phone|phone ?number|mobile|cell|telephone|tel)$/],
  ['birthdate', /^(birthday|birth ?date|date ?of ?birth|dob|bday)$/],
  ['gender', /^(gender|sex)$/],
  ['postal_code', /^(zip|zip ?code|postal|postal ?code|post ?code|postcode)$/],
  ['state', /^(state|province|region)$/],
  ['country', /^(country)$/],
  ['instagram', /^(instagram|instagram ?username|ig)$/],
  ['rooms_played', /^(rooms? ?played|escape ?rooms? ?played|experience)$/],
  ['referral', /^(referral|referral ?source|referred ?by|source|how ?did ?you ?hear.*)$/],
  ['marketing_opt_in', /(marketing|opt.?in|subscribed|newsletter|email ?consent|accepts ?email|mailing)/],
  ['created_at', /^(created|created ?at|date ?created|date ?added|signed ?up|sign.?up ?date|first ?(visit|seen|played)|joined|registered)/],
  ['prior_games', /^(total ?attempted|total ?games|games ?played|attempts|visits|total ?visits)$/],
  ['prior_escapes', /^(total ?escapes|escapes|wins|total ?wins)$/],
  ['prior_last_game', /^((most ?recent|last) ?(game|visit|played)( ?date)?)$/],
];

export function suggestMapping(headers) {
  const used = new Set();
  const rooms = all('SELECT id, name FROM rooms').map((r) => ({ id: r.id, key: normHeader(r.name) }));
  return headers.map((h) => {
    const k = normHeader(h);
    const room = rooms.find((r) => r.key === k);
    if (room && !used.has(`room:${room.id}`)) { used.add(`room:${room.id}`); return `room:${room.id}`; }
    const hit = SYNONYMS.find(([t, re]) => re.test(k) && !used.has(t));
    if (!hit) return '';
    used.add(hit[0]);
    return hit[0];
  });
}

// ---------- value cleanup ----------

const clean = (s) => String(s ?? '').trim().replace(/\s+/g, ' ');
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// Accepts 2026-11-25, 11/25/2026, 11/25/26, 25.11.2026, "Nov 25, 2026", with or without a time.
export function parseDate(v) {
  const s = clean(v);
  if (!s) return null;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  let y, mo, d;
  if (m) [y, mo, d] = [m[1], m[2], m[3]].map(Number);
  else if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/.exec(s))) {
    [mo, d, y] = [m[1], m[2], m[3]].map(Number);
    if (y < 100) y += y > (new Date().getFullYear() % 100) ? 1900 : 2000;
  } else if ((m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(s))) [d, mo, y] = [m[1], m[2], m[3]].map(Number);
  else {
    const t = Date.parse(s);
    if (Number.isNaN(t)) return null;
    const dt = new Date(t);
    [y, mo, d] = [dt.getFullYear(), dt.getMonth() + 1, dt.getDate()];
  }
  if (!(y > 1900 && y < 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const yes = (v) => /^(1|y|yes|true|t|opted ?in|subscribed|on|x)$/i.test(clean(v));

function normGender(v) {
  const s = clean(v).toLowerCase();
  if (!s || /^(unknown|n\/?a|none|-)$/.test(s)) return null; // not answered
  if (/^(m|male|man)$/.test(s)) return 'Male';
  if (/^(f|female|woman)$/.test(s)) return 'Female';
  if (/non.?binary|^nb$|^enby$/.test(s)) return 'Nonbinary';
  if (/prefer|not ?say|decline/.test(s)) return 'Prefer not to say';
  return 'Other';
}

// "2 - 5 rooms" / "first time" -> our choice wording; "0" or blank = not answered.
function normRoomsPlayed(v) {
  const s = clean(v).toLowerCase().replace(/\s+/g, '');
  if (!s || s === '0') return null;
  if (/first/.test(s)) return ROOMS_PLAYED_OPTIONS[0];
  return ROOMS_PLAYED_OPTIONS.find((o) => o.toLowerCase().replace(/\s+/g, '') === s) || null;
}

const count = (v) => { const n = Number.parseInt(clean(v), 10); return Number.isFinite(n) && n > 0 ? Math.min(n, 999) : 0; };

// Turns one CSV row into customer fields using the mapping. Returns null if there's no name.
export function rowToCustomer(row, headers, mapping) {
  const c = { notes: [], rooms: {} };
  mapping.forEach((target, i) => {
    const v = clean(row[i]);
    if (!target || !v) return;
    if (target.startsWith('room:')) {
      // A per-room column: anything filled in means they played it; "escaped"/"won" says how it went.
      if (/^(0|no|false|n)$/i.test(v)) return;
      c.rooms[Number(target.slice(5))] = /escap|won|win|success/i.test(v) ? 'escaped' : /fail|lost/i.test(v) ? 'failed' : 'played';
      return;
    }
    switch (target) {
      case 'rooms_played': c.rooms_played = normRoomsPlayed(v); break;
      case 'referral': c.referral = v.slice(0, 80); break;
      case 'prior_games': c.prior_games = count(v); break;
      case 'prior_escapes': c.prior_escapes = count(v); break;
      case 'prior_last_game': c.prior_last_game = parseDate(v); break;
      case 'full_name': {
        const parts = v.split(' ');
        if (!c.first_name) c.first_name = parts.length > 1 ? parts.slice(0, -1).join(' ') : parts[0];
        if (!c.last_name && parts.length > 1) c.last_name = parts[parts.length - 1];
        break;
      }
      case 'email': if (EMAIL_RE.test(v)) c.email = v.toLowerCase(); break;
      case 'birthdate': c.birthdate = parseDate(v); break;
      case 'created_at': { const d = parseDate(v); if (d) c.created_at = `${d}T12:00:00.000Z`; break; }
      case 'gender': c.gender = normGender(v); break;
      case 'marketing_opt_in': c.marketing_opt_in = yes(v) ? 1 : 0; break;
      case 'notes': c.notes.push(`${headers[i]}: ${v}`); break;
      default: c[target] = v.slice(0, 200);
    }
  });
  if (!c.first_name && !c.last_name) return null;
  c.first_name = c.first_name || '';
  c.last_name = c.last_name || '';
  // Per-room "played" columns don't say who escaped which room. When the totals settle it
  // (escaped every game, or none), fill that in; otherwise leave it as "played".
  const escapedAll = c.prior_games > 0 && c.prior_escapes >= c.prior_games;
  const escapedNone = c.prior_games > 0 && !c.prior_escapes;
  for (const [id, res] of Object.entries(c.rooms)) {
    if (res === 'played') c.rooms[id] = escapedAll ? 'escaped' : escapedNone ? 'failed' : 'played';
  }
  if (c.prior_escapes > c.prior_games) c.prior_games = c.prior_escapes;
  return c;
}

// ---------- preview + import ----------

const FIELDS = ['email', 'phone', 'emergency_phone', 'birthdate', 'gender', 'postal_code', 'state', 'country', 'instagram', 'marketing_opt_in', 'rooms_played', 'referral_source_id'];
const RESULT_RANK = { played: 1, failed: 2, escaped: 3 };

// Referral answers become choices in Setup → Lists (hidden from the waiver if they're new).
const referralCache = new Map();
function referralId(name) {
  if (!name) return null;
  const k = name.toLowerCase();
  if (referralCache.has(k)) return referralCache.get(k);
  let r = get('SELECT id FROM referral_sources WHERE name = ? COLLATE NOCASE', name);
  if (!r) r = { id: Number(run('INSERT INTO referral_sources (name, active, sort) VALUES (?, 0, 999)', name).lastInsertRowid) };
  referralCache.set(k, r.id);
  return r.id;
}

function saveHistory(customerId, c, existing = null) {
  const sets = [], params = [];
  if (c.prior_games && c.prior_games > (existing?.prior_games || 0)) { sets.push('prior_games = ?'); params.push(c.prior_games); }
  if (c.prior_escapes && c.prior_escapes > (existing?.prior_escapes || 0)) { sets.push('prior_escapes = ?'); params.push(c.prior_escapes); }
  if (c.prior_last_game && c.prior_last_game > (existing?.prior_last_game || '')) { sets.push('prior_last_game = ?'); params.push(c.prior_last_game); }
  if (sets.length) run(`UPDATE customers SET ${sets.join(', ')} WHERE id = ?`, ...params, customerId);
  let changed = sets.length > 0;
  for (const [roomId, result] of Object.entries(c.rooms)) {
    const cur = get('SELECT result FROM past_rooms WHERE customer_id = ? AND room_id = ?', customerId, Number(roomId));
    if (!cur) { run('INSERT INTO past_rooms (customer_id, room_id, result) VALUES (?, ?, ?)', customerId, Number(roomId), result); changed = true; }
    else if (RESULT_RANK[result] > RESULT_RANK[cur.result]) { run('UPDATE past_rooms SET result = ? WHERE customer_id = ? AND room_id = ?', result, customerId, Number(roomId)); changed = true; }
  }
  return changed;
}

function findExisting(c) {
  if (!c.email) return null;
  return get(`SELECT * FROM customers WHERE is_minor = 0 AND email = ? COLLATE NOCASE AND first_name = ? COLLATE NOCASE AND last_name = ? COLLATE NOCASE LIMIT 1`, c.email, c.first_name, c.last_name);
}

export function previewImport(text, mapping = null) {
  const { headers, rows } = parseCsv(text);
  if (!headers.length) throw Object.assign(new Error("That file doesn't look like a CSV with a header row."), { status: 400 });
  const map = mapping || suggestMapping(headers);
  let usable = 0, withEmail = 0, existing = 0, noName = 0, withHistory = 0, pastGames = 0, roomResults = 0;
  const seen = new Set();
  let dupInFile = 0;
  for (const r of rows) {
    const c = rowToCustomer(r, headers, map);
    if (!c) { noName++; continue; }
    usable++;
    if (c.prior_games || Object.keys(c.rooms).length) { withHistory++; pastGames += c.prior_games || 0; roomResults += Object.keys(c.rooms).length; }
    if (c.email) {
      withEmail++;
      const k = `${c.email}|${c.first_name.toLowerCase()}|${c.last_name.toLowerCase()}`;
      if (seen.has(k)) dupInFile++; else seen.add(k);
      if (findExisting(c)) existing++;
    }
  }
  return {
    headers,
    mapping: map,
    targets: importTargets(),
    sample: rows.slice(0, 5),
    stats: { rows: rows.length, usable, withEmail, withoutEmail: usable - withEmail, noName, dupInFile, existing, withHistory, pastGames, roomResults },
  };
}

// Merges each row into the customer list. Existing customers only get blanks filled in (what they
// typed on our waiver is newer), plus notes added once. Rows without an email are skipped unless
// includeNoEmail (they can't be found by check-in anyway).
export function runImport(text, mapping, { includeNoEmail = false, source = 'egg-import' } = {}) {
  const { headers, rows } = parseCsv(text);
  if (!Array.isArray(mapping) || mapping.length !== headers.length) throw Object.assign(new Error('The column matching does not fit this file. Upload it again.'), { status: 400 });
  if (!mapping.includes('email')) throw Object.assign(new Error('Match one column to Email.'), { status: 400 });
  if (!mapping.some((t) => ['first_name', 'last_name', 'full_name'].includes(t))) throw Object.assign(new Error('Match the name column(s).'), { status: 400 });
  const targets = importTargets();
  const bad = mapping.find((t) => !(t in targets));
  if (bad !== undefined) throw Object.assign(new Error(`Unknown column destination "${bad}".`), { status: 400 });
  const counts = { created: 0, updated: 0, unchanged: 0, skippedNoEmail: 0, skippedNoName: 0, withHistory: 0 };
  const now = nowIso();
  referralCache.clear();
  tx(() => {
    for (const r of rows) {
      const c = rowToCustomer(r, headers, mapping);
      if (!c) { counts.skippedNoName++; continue; }
      if (!c.email && !includeNoEmail) { counts.skippedNoEmail++; continue; }
      if (c.referral) c.referral_source_id = referralId(c.referral);
      if (c.prior_games || Object.keys(c.rooms).length) counts.withHistory++;
      const note = c.notes.length ? `Imported: ${c.notes.join('; ')}` : '';
      const ex = findExisting(c);
      if (ex) {
        const sets = [], params = [];
        for (const f of FIELDS) {
          if (c[f] === undefined || c[f] === null || c[f] === '') continue;
          if (ex[f] === null || ex[f] === '' || (f === 'marketing_opt_in' && !ex[f] && c[f] && !ex.unsubscribed_at)) { sets.push(`${f} = ?`); params.push(c[f]); }
        }
        if (note && !String(ex.notes || '').includes(note)) { sets.push('notes = ?'); params.push(ex.notes ? `${ex.notes}\n${note}` : note); }
        if (c.created_at && c.created_at < ex.created_at) { sets.push('created_at = ?'); params.push(c.created_at); }
        if (sets.length) run(`UPDATE customers SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`, ...params, now, ex.id);
        const histChanged = saveHistory(ex.id, c, ex);
        if (sets.length || histChanged) counts.updated++; else counts.unchanged++;
        continue;
      }
      const id = Number(run(`INSERT INTO customers (first_name, last_name, email, phone, emergency_phone, birthdate, gender, postal_code, state, country, instagram,
             rooms_played, referral_source_id, marketing_opt_in, notes, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        c.first_name, c.last_name, c.email || null, c.phone || null, c.emergency_phone || null, c.birthdate || null, c.gender || null, c.postal_code || null,
        c.state || null, c.country || null, c.instagram || null, c.rooms_played || null, c.referral_source_id || null, c.marketing_opt_in ?? 0,
        note, source, c.created_at || now, now).lastInsertRowid);
      saveHistory(id, c);
      counts.created++;
    }
  });
  return counts;
}

export const importedCount = () => get(`SELECT COUNT(*) AS n FROM customers WHERE source = 'egg-import'`).n;
export const recentImports = () => all(`SELECT source, COUNT(*) AS n, MAX(updated_at) AS at FROM customers WHERE source <> 'waiver' GROUP BY source`);
