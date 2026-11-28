import { all, get, run, nowIso } from '../db.js';

// Columns a waiver can fill in on a customer record.
export const CUSTOMER_FIELDS = [
  'email', 'phone', 'emergency_phone', 'birthdate', 'gender', 'postal_code', 'country', 'state',
  'instagram', 'rooms_played', 'referral_source_id', 'marketing_opt_in', 'photo_opt_in', 'social_opt_out',
];

const clean = (s) => String(s ?? '').trim().replace(/\s+/g, ' ');
export const normEmail = (s) => clean(s).toLowerCase();

// Find the adult this signer is, or create them. People can share an email (couples, families),
// so a match needs the email AND the name. A verified check-in passes customerId directly.
export function upsertAdult(data, { customerId = null } = {}) {
  const first = clean(data.first_name), last = clean(data.last_name), email = normEmail(data.email) || null;
  let existing = null;
  if (customerId) existing = get('SELECT * FROM customers WHERE id = ? AND is_minor = 0', customerId);
  if (!existing && email) {
    existing = get(
      `SELECT * FROM customers WHERE is_minor = 0 AND email = ? COLLATE NOCASE
         AND first_name = ? COLLATE NOCASE AND last_name = ? COLLATE NOCASE ORDER BY id LIMIT 1`,
      email, first, last,
    );
  }
  const values = { first_name: first, last_name: last };
  for (const f of CUSTOMER_FIELDS) if (data[f] !== undefined) values[f] = data[f] === '' ? null : data[f];
  values.email = email;
  if (Number(values.marketing_opt_in) === 1) values.unsubscribed_at = null; // ticked "send me emails" again: fresh consent

  if (existing) {
    const cols = Object.keys(values);
    run(`UPDATE customers SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...cols.map((c) => values[c]), nowIso(), existing.id);
    return existing.id;
  }
  const cols = Object.keys(values);
  return Number(run(`INSERT INTO customers (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, ...cols.map((c) => values[c])).lastInsertRowid);
}

// A minor belongs to the guardian who signed for them; matched by name under that guardian.
export function upsertMinor(guardianId, m) {
  const first = clean(m.first_name), last = clean(m.last_name);
  const birthdate = m.birthdate || null;
  const existing = m.id
    ? get('SELECT id FROM customers WHERE id = ? AND guardian_id = ? AND is_minor = 1', m.id, guardianId)
    : get('SELECT id FROM customers WHERE guardian_id = ? AND is_minor = 1 AND first_name = ? COLLATE NOCASE AND last_name = ? COLLATE NOCASE', guardianId, first, last);
  if (existing) {
    run('UPDATE customers SET first_name = ?, last_name = ?, birthdate = COALESCE(?, birthdate), updated_at = ? WHERE id = ?', first, last, birthdate, nowIso(), existing.id);
    return existing.id;
  }
  return Number(run('INSERT INTO customers (first_name, last_name, birthdate, is_minor, guardian_id) VALUES (?, ?, ?, 1, ?)', first, last, birthdate, guardianId).lastInsertRowid);
}

// Returning check-in: email + last name. Returns the details needed to pre-fill the waiver.
export function lookupReturning(email, lastName) {
  const e = normEmail(email), l = clean(lastName);
  if (!e || !l) return [];
  const people = all(
    `SELECT * FROM customers WHERE is_minor = 0 AND email = ? COLLATE NOCASE AND last_name = ? COLLATE NOCASE ORDER BY updated_at DESC LIMIT 5`,
    e, l,
  );
  return people.map((c) => ({
    customer: prefillFields(c),
    minors: all('SELECT id, first_name, last_name, birthdate FROM customers WHERE guardian_id = ? AND is_minor = 1 ORDER BY first_name', c.id),
    lastVisit: get(
      `SELECT g.date, r.name AS room FROM game_players gp JOIN games g ON g.id = gp.game_id LEFT JOIN rooms r ON r.id = g.room_id
       WHERE gp.customer_id = ? ORDER BY g.date DESC, g.time DESC LIMIT 1`, c.id,
    ) || null,
    stats: customerStats(c.id),
  }));
}

export function prefillFields(c) {
  return {
    id: c.id,
    first_name: c.first_name,
    last_name: c.last_name,
    email: c.email,
    phone: c.phone,
    emergency_phone: c.emergency_phone,
    birthdate: c.birthdate,
    gender: c.gender,
    postal_code: c.postal_code,
    country: c.country,
    state: c.state,
    instagram: c.instagram,
    rooms_played: c.rooms_played,
    referral_source_id: c.referral_source_id,
    marketing_opt_in: c.marketing_opt_in,
    photo_opt_in: c.photo_opt_in,
    social_opt_out: c.social_opt_out,
  };
}

// Games played/escaped, including history imported from before this system.
export function customerStats(customerId) {
  const s = get(
    `SELECT COUNT(*) AS played, SUM(CASE WHEN g.escaped = 1 THEN 1 ELSE 0 END) AS escaped
     FROM game_players gp JOIN games g ON g.id = gp.game_id WHERE gp.customer_id = ? AND g.status = 'completed'`,
    customerId,
  );
  const prior = get('SELECT prior_games, prior_escapes FROM customers WHERE id = ?', customerId) || {};
  return {
    played: (s.played || 0) + (prior.prior_games || 0),
    escaped: (s.escaped || 0) + (prior.prior_escapes || 0),
    priorPlayed: prior.prior_games || 0,
  };
}
