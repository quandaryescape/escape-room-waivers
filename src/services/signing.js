// The public "sign the waiver" action: validate everything, save the signer, minors, game and
// signature in one transaction, then build the PDF and (optionally) email a copy.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { get, run, tx, nowIso } from '../db.js';
import { getSettings } from '../settings.js';
import { todayYmd, addDays, isYmd, ageOn, fmtDate, fmtTime, fmtStamp } from '../lib/time.js';
import { signToken, verifyToken } from '../lib/security.js';
import { buildWaiverPdf } from '../lib/pdf.js';
import { sendWaiverCopy } from '../lib/mail.js';
import { normalizeHandle } from './social.js';
import { upsertAdult, upsertMinor, customerStats, ON_FILE_FIELDS } from './customers.js';
import { slotsFor, findOrCreateGame, addPlayer, playerCount } from './games.js';
import { waiverForRoom } from './waivers.js';
import { achievementsFor } from './leaderboard.js';

const bad = (msg, field) => Object.assign(new Error(msg), { status: 400, field });
const str = (v, max = 200) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function genderOptions(mode) {
  return mode === 'simple' ? ['Male', 'Female', 'Prefer not to say'] : ['Male', 'Female', 'Nonbinary', 'Other', 'Prefer not to say'];
}

// Check each active question's answer. Returns { fields (customer columns), answers (for the record) }.
export function readAnswers(input, settings, today) {
  const fields = {}, answers = [];
  const yes = (v) => v === true || v === 'yes' || v === 'true' || v === 1 || v === '1';
  for (const q of settings.questions.filter((q) => q.active)) {
    const raw = input[q.key];
    const empty = raw === undefined || raw === null || raw === '' || (q.type === 'checkbox' && !yes(raw) && q.required);
    let display = '';
    switch (q.type) {
      case 'birthday': {
        if (q.mode === 'birthdate') {
          if (!isYmd(raw)) throw bad('Please enter your birthdate.', q.key);
          if (ageOn(raw, today) < settings.waiver.adultAge) throw bad(`You must be ${settings.waiver.adultAge} or older to sign. A parent or guardian needs to sign for you.`, q.key);
          if (ageOn(raw, today) > 120) throw bad('Please check your birthdate.', q.key);
          fields.birthdate = raw;
          display = raw;
        } else {
          if (!yes(raw)) throw bad(`You must be ${settings.waiver.adultAge} or older to sign. A parent or guardian needs to sign for you.`, q.key);
          display = 'Yes';
          answers.push({ key: q.key, label: `${settings.waiver.adultAge} or older`, value: display });
          continue;
        }
        break;
      }
      case 'gender': {
        if (empty) { if (q.required) throw bad('Please choose a gender option.', q.key); break; }
        if (!genderOptions(settings.waiver.genderOptions).includes(raw)) throw bad('Please choose a gender option.', q.key);
        fields.gender = raw; display = raw;
        break;
      }
      case 'referral': {
        if (empty) { if (q.required) throw bad(`Please answer "${q.label}".`, q.key); break; }
        const src = get('SELECT id, name FROM referral_sources WHERE id = ? AND active = 1', Number(raw));
        if (!src) throw bad(`Please answer "${q.label}".`, q.key);
        fields.referral_source_id = src.id; display = src.name;
        break;
      }
      case 'select': {
        if (empty) { if (q.required) throw bad(`Please answer "${q.label}".`, q.key); break; }
        if (!(q.options || []).includes(raw)) throw bad(`Please answer "${q.label}".`, q.key);
        display = raw;
        break;
      }
      case 'yesno': {
        if (empty) { if (q.required) throw bad(`Please answer "${q.label}".`, q.key); break; }
        if (raw !== 'yes' && raw !== 'no') throw bad(`Please answer "${q.label}".`, q.key);
        display = raw === 'yes' ? 'Yes' : 'No';
        break;
      }
      case 'marketing':
      case 'checkbox':
      case 'attest': {
        const v = yes(raw);
        if ((q.type === 'attest' || q.required) && !v) throw bad(`Please check "${q.label}".`, q.key);
        display = v ? 'Yes' : 'No';
        if (q.key === 'marketing') fields.marketing_opt_in = v ? 1 : 0;
        if (q.key === 'team_photo') fields.photo_opt_in = v ? 1 : 0;
        if (q.key === 'social_opt_out') fields.social_opt_out = v ? 1 : 0;
        break;
      }
      case 'tel':
      case 'text':
      case 'textarea':
      default: {
        const v = q.type === 'textarea'
          ? String(raw ?? '').trim().replace(/\r\n/g, '\n').slice(0, 1000)
          : str(raw, q.type === 'tel' ? 30 : 200);
        if (!v) { if (q.required) throw bad(`Please fill in "${q.label}".`, q.key); break; }
        if (q.type === 'tel' && v.replace(/\D/g, '').length < 7) throw bad(`Please check "${q.label}".`, q.key);
        if (q.key === 'instagram' && q.builtin) {
          const handle = normalizeHandle(v);
          if (!handle) throw bad('Please check your Instagram handle: letters, numbers, dots and underscores only.', q.key);
          display = `@${handle}`;
          fields.instagram = handle;
          break;
        }
        display = v;
        break;
      }
    }
    if (display === '') continue;
    // Builtin text/select questions map straight to a customer column of the same name.
    if (q.builtin && ['phone', 'emergency_phone', 'postal_code', 'country', 'state', 'rooms_played'].includes(q.key)) {
      fields[q.key] = display;
    }
    answers.push({ key: q.key, label: q.label, value: display });
  }
  return { fields, answers };
}

// The check-in never sends a returning guest's personal details to the form (customers.js), so
// a blank answer to one of those questions means "keep what's on file": fill it in from their record,
// so it's checked, saved and printed on the PDF like a typed answer.
function withOnFile(answers, c, settings) {
  if (!c) return answers;
  const out = { ...answers };
  const blank = (v) => v === undefined || v === null || v === '';
  const optedOut = [true, 'yes', 'true', 1, '1'].includes(answers.social_opt_out);
  for (const q of settings.questions.filter((x) => x.active && x.builtin)) {
    const col = q.type === 'birthday' ? (q.mode === 'birthdate' ? 'birthdate' : null) : (ON_FILE_FIELDS.includes(q.key) ? q.key : null);
    if (!col || !blank(out[q.key]) || blank(c[col])) continue;
    if (col === 'instagram' && optedOut) continue; // opted out of social media: no tagging
    if (col === 'gender' && !genderOptions(settings.waiver.genderOptions).includes(c.gender)) continue; // options changed: ask again
    out[q.key] = c[col];
  }
  return out;
}

function readSignature(dataUrl) {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw bad('Please sign in the box.', 'signature');
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length < 200 || buf.length > 600_000 || buf[0] !== 0x89) throw bad('Please sign in the box.', 'signature');
  return buf;
}

export async function signWaiver(input, meta = {}) {
  const settings = getSettings();
  const ws = settings.waiver;
  const today = todayYmd();

  // --- signer ---
  const signer = input.signer || {};
  const first = str(signer.first_name, 80), last = str(signer.last_name, 80);
  if (!first) throw bad('Please enter your first name.', 'first_name');
  if (!last) throw bad('Please enter your last name.', 'last_name');
  const email = str(signer.email, 200).toLowerCase();
  if (email && !EMAIL_RE.test(email)) throw bad('Please check your email address.', 'email');
  if (!email && ws.emailRequired) throw bad('Please enter your email address.', 'email');

  // --- returning check-in token (from /lookup) lets us update that exact customer ---
  let checkinId = null, onFile = null;
  const tok = input.checkinToken ? verifyToken(input.checkinToken) : null;
  if (tok?.cid) {
    const c = get('SELECT * FROM customers WHERE id = ? AND is_minor = 0', tok.cid);
    if (c && c.last_name.toLowerCase() === last.toLowerCase()) { checkinId = c.id; onFile = c; }
  }
  const { fields, answers } = readAnswers(withOnFile(input.answers || {}, onFile, settings), settings, today);

  if (input.consent !== true) throw bad('Please check the box to agree to the terms.', 'consent');
  const signaturePng = readSignature(input.signature);

  // --- minors ---
  let minors = [];
  if (input.withMinors) {
    if (!ws.minorsEnabled) throw bad('Minors cannot be signed for on this waiver.');
    minors = (Array.isArray(input.minors) ? input.minors : []).map((m) => {
      // Kids already on file come back from the check-in as a first name and last initial: use
      // the saved names and birthdate (a birthdate typed now still wins).
      const known = checkinId && Number(m.id)
        ? get('SELECT id, first_name, last_name, birthdate FROM customers WHERE id = ? AND guardian_id = ? AND is_minor = 1', Number(m.id), checkinId)
        : null;
      if (known) return { ...known, birthdate: m.birthdate || known.birthdate || null };
      return { id: null, first_name: str(m.first_name, 80), last_name: str(m.last_name, 80), birthdate: m.birthdate || null };
    });
    if (!minors.length) throw bad('Please add the minors you are signing for.', 'minors');
    if (minors.length > ws.maxMinors) throw bad(`You can sign for up to ${ws.maxMinors} minors at once.`, 'minors');
    minors.forEach((m, i) => {
      if (!m.first_name || !m.last_name) throw bad(`Please enter minor #${i + 1}'s first and last name.`, 'minors');
      if (m.birthdate && !isYmd(m.birthdate)) throw bad(`Please check minor #${i + 1}'s birthdate.`, 'minors');
      if (!m.birthdate && ws.requireMinorBirthdate) throw bad(`Please enter ${m.first_name}'s birthdate.`, 'minors');
      if (m.birthdate && ageOn(m.birthdate, today) >= ws.adultAge) {
        throw bad(`${m.first_name} is ${ws.adultAge} or older and needs to sign their own waiver.`, 'minors');
      }
    });
    if (typeof input.guardianPresent !== 'boolean') throw bad('Please tell us if you are playing in this game too.', 'guardianPresent');
  }

  // --- game ---
  let roomId = null, date = null, time = null;
  if (!input.justSign) {
    roomId = Number(input.roomId);
    const room = get('SELECT id FROM rooms WHERE id = ? AND active = 1', roomId);
    if (!room) throw bad('Please choose your room.', 'room');
    date = input.date;
    if (!isYmd(date) || date < addDays(today, -1) || date > addDays(today, ws.advanceDays)) throw bad('Please choose a valid date.', 'date');
    time = input.time;
    if (!slotsFor(roomId, date).includes(time)) throw bad('Please choose your game time.', 'time');
  }

  // --- waiver version: the one the signer was shown, if it belongs to the right waiver ---
  const current = waiverForRoom(roomId);
  if (!current) throw bad('No waiver has been set up yet.');
  let version = current;
  if (input.waiverVersionId && Number(input.waiverVersionId) !== current.id) {
    const shown = get('SELECT * FROM waiver_versions WHERE id = ? AND waiver_id = ?', Number(input.waiverVersionId), current.waiver_id);
    if (shown) version = shown;
  }

  const signedAt = nowIso();
  const uid = crypto.randomBytes(9).toString('base64url');

  const saved = tx(() => {
    const customerId = upsertAdult({ first_name: first, last_name: last, email, ...fields }, { customerId: checkinId });
    const minorRows = minors.map((m) => {
      const id = upsertMinor(customerId, m);
      return { id, first_name: m.first_name, last_name: m.last_name, birthdate: m.birthdate };
    });
    const game = roomId ? findOrCreateGame(roomId, date, time) : null;
    // A game cancelled from the queue comes back when someone signs for it.
    if (game?.cancelled_at) { run('UPDATE games SET cancelled_at = NULL WHERE id = ?', game.id); game.cancelled_at = null; }
    const signatureId = Number(run(
      `INSERT INTO signatures (uid, customer_id, game_id, waiver_version_id, signer, minors, answers, guardian_present,
         signature_png, email_copy, returning_checkin, ip, user_agent, signed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      uid, customerId, game?.id ?? null, version.id,
      JSON.stringify({ first_name: first, last_name: last, email, ...fields }),
      JSON.stringify(minorRows), JSON.stringify(answers),
      input.withMinors ? (input.guardianPresent ? 1 : 0) : null,
      signaturePng, input.emailCopy ? 1 : 0, checkinId ? 1 : 0,
      str(meta.ip, 64), str(meta.userAgent, 400), signedAt,
    ).lastInsertRowid);
    if (game) {
      if (!input.withMinors || input.guardianPresent) addPlayer(game.id, customerId, signatureId);
      for (const m of minorRows) addPlayer(game.id, m.id, signatureId);
    }
    return { customerId, signatureId, minorRows, game };
  });

  // --- PDF + email (outside the transaction) ---
  const room = roomId ? get('SELECT name FROM rooms WHERE id = ?', roomId) : null;
  const pdf = await buildWaiverPdf({
    businessName: settings.business.name,
    logoPath: settings.business.logo ? path.join(config.dataDir, settings.business.logo) : null,
    uid,
    signer: { first_name: first, last_name: last, email },
    answers,
    minors: saved.minorRows,
    guardianPresent: Boolean(input.guardianPresent),
    game: saved.game ? { room: room?.name || '', date: fmtDate(date), time: fmtTime(time) } : null,
    version,
    emailCopy: Boolean(input.emailCopy),
    signaturePng,
    signedAtIso: signedAt,
    signedAtLocal: fmtStamp(signedAt),
    ip: meta.ip,
    userAgent: meta.userAgent,
    returning: Boolean(checkinId),
  });
  const rel = path.join('pdfs', signedAt.slice(0, 7), `${uid}.pdf`);
  fs.mkdirSync(path.dirname(path.join(config.dataDir, rel)), { recursive: true });
  fs.writeFileSync(path.join(config.dataDir, rel), pdf);
  run('UPDATE signatures SET pdf_path = ? WHERE id = ?', rel.replace(/\\/g, '/'), saved.signatureId);

  if (input.emailCopy && email) {
    sendWaiverCopy({ to: email, customerId: saved.customerId, firstName: first, pdf, uid }).catch(() => {});
  }

  const game = saved.game ? get('SELECT id, team_name FROM games WHERE id = ?', saved.game.id) : null;
  return {
    uid,
    firstName: first,
    returning: Boolean(checkinId),
    stats: checkinId ? customerStats(saved.customerId) : null,
    achievements: checkinId ? achievementsFor(saved.customerId) : null,
    game: game ? {
      id: game.id,
      room: room?.name || '',
      date, time,
      teamName: game.team_name,
      players: playerCount(game.id),
      teamToken: signToken({ g: game.id }, 3 * 3600),
    } : null,
  };
}

export function setTeamName(token, name) {
  const t = verifyToken(token);
  if (!t?.g) throw bad('This page has expired. Ask a game master to set your team name.');
  const clean = str(name, 40);
  if (!clean) throw bad('Please enter a team name.', 'teamName');
  run(`UPDATE games SET team_name = ? WHERE id = ? AND team_name = ''`, clean, t.g);
  return get('SELECT team_name FROM games WHERE id = ?', t.g).team_name;
}
