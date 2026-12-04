// Little things a game master should know about a group before they walk in: who's been here before
// (and how it went), anyone who already played THIS room, birthdays around the game, first-timers
// and enthusiasts, leaderboard holders, staff notes, and why they're here.
//
// People = everyone who signed for the game, plus the booker (matched by the booking's email, when
// the booking system sends one). History = games completed here + what was imported from the old system.

import { all, get } from '../db.js';
import { addDays } from '../lib/time.js';
import { gameRank } from './leaderboard.js';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const validYmd = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && s > '1900';
const dayNum = (ymd) => Math.round(Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10)) / 864e5);
const mmss = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const ordinal = (n) => `${n}${[, 'st', 'nd', 'rd'][(n / 10) % 10 ^ 1 && n % 10] || 'th'}`;

export function ago(fromYmd, toYmd) {
  const d = dayNum(toYmd) - dayNum(fromYmd);
  if (d <= 0) return 'today';
  if (d === 1) return 'yesterday';
  if (d < 14) return `${d} days ago`;
  if (d < 60) return `${Math.round(d / 7)} weeks ago`;
  if (d < 365) return `${Math.round(d / 30.4)} months ago`;
  const y = Math.round(d / 365);
  return y <= 1 ? 'a year ago' : `${y} years ago`;
}

// Days from the game date to the nearest birthday (negative = it was a few days ago), or null.
export function birthdayOffset(birthYmd, onYmd) {
  if (!validYmd(birthYmd) || !validYmd(onYmd)) return null;
  const y = +onYmd.slice(0, 4);
  let best = null;
  for (const yy of [y - 1, y, y + 1]) {
    let md = birthYmd.slice(5);
    if (md === '02-29' && !((yy % 4 === 0 && yy % 100 !== 0) || yy % 400 === 0)) md = '02-28';
    const off = dayNum(`${yy}-${md}`) - dayNum(onYmd);
    if (best === null || Math.abs(off) < Math.abs(best)) best = off;
  }
  return best;
}

const ageOn = (birth, on) => {
  if (!validYmd(birth)) return null;
  let a = +on.slice(0, 4) - +birth.slice(0, 4);
  if (on.slice(5) < birth.slice(5)) a--;
  return a;
};

function birthdayText(name, off, gameDate, age) {
  const turning = age !== null && age >= 0 && age < 120 ? ` (turning ${off > 0 ? age + 1 : age})` : '';
  if (off === 0) return `${name}'s birthday is today${turning}`;
  if (off > 0) {
    const day = WEEKDAYS[new Date(`${addDays(gameDate, off)}T12:00:00Z`).getUTCDay()];
    return `${name}'s birthday is ${off === 1 ? 'tomorrow' : `in ${off} days (${day})`}${turning}`;
  }
  return `${name}'s birthday was ${off === -1 ? 'yesterday' : `${-off} days ago`}${turning}`;
}

const isFirstTimer = (v) => /first time/i.test(String(v || ''));
const isEnthusiast = (v) => /^(11|26)/.test(String(v || ''));

// game: a games row with room_name. Returns { tidbits: [{icon, tone, text, who}], people: [...], summary }.
export function gameInsights(game) {
  const players = all(`
    SELECT c.id, c.first_name, c.last_name, c.email, c.birthdate, c.is_minor, c.guardian_id, c.rooms_played, c.notes,
      c.prior_games, c.prior_escapes, c.prior_last_game
    FROM game_players gp JOIN customers c ON c.id = gp.customer_id WHERE gp.game_id = ? ORDER BY gp.added_at`, game.id);
  const people = players.map((p) => ({ ...p, booker: false }));

  // The booker, when the booking came with an email.
  const booking = get('SELECT customer_name, customer_email FROM bookings WHERE game_id = ? AND cancelled = 0 AND customer_email IS NOT NULL AND customer_email <> \'\' LIMIT 1', game.id);
  if (booking) {
    const already = people.find((p) => p.email && p.email.toLowerCase() === booking.customer_email.toLowerCase());
    if (already) already.booker = true;
    else {
      const c = get(`SELECT id, first_name, last_name, email, birthdate, is_minor, guardian_id, rooms_played, notes, prior_games, prior_escapes, prior_last_game
        FROM customers WHERE is_minor = 0 AND email = ? COLLATE NOCASE ORDER BY prior_games DESC, id LIMIT 1`, booking.customer_email);
      if (c) people.unshift({ ...c, booker: true, notSigned: true });
    }
  }
  if (!people.length) return { tidbits: [], people: [], summary: null, notes: [] };

  const ids = people.map((p) => p.id);
  const marks = ids.map(() => '?').join(',');
  // Games here before this one.
  const history = all(`
    SELECT gp.customer_id AS cid, g.id, g.date, g.time, g.room_id, r.name AS room, g.status, g.escaped, g.escape_seconds, g.clues, g.leaderboard_hidden
    FROM game_players gp JOIN games g ON g.id = gp.game_id LEFT JOIN rooms r ON r.id = g.room_id
    WHERE gp.customer_id IN (${marks}) AND g.status = 'completed' AND g.cancelled_at IS NULL AND g.id <> ?
      AND (g.date < ? OR (g.date = ? AND g.time < ?))
    ORDER BY g.date DESC, g.time DESC`, ...ids, game.id, game.date, game.date, game.time);
  const imported = all(`SELECT p.customer_id AS cid, p.room_id, p.result, r.name AS room FROM past_rooms p LEFT JOIN rooms r ON r.id = p.room_id WHERE p.customer_id IN (${marks})`, ...ids);
  const answers = all('SELECT customer_id AS cid, answers, signer FROM signatures WHERE game_id = ? ORDER BY signed_at, id', game.id);

  const tidbits = [];
  const add = (priority, icon, tone, text, who) => tidbits.push({ priority, icon, tone, text, who });
  let returning = 0;

  for (const p of people) {
    const name = p.first_name || 'Someone';
    const mine = history.filter((h) => h.cid === p.id);
    const past = imported.filter((h) => h.cid === p.id);
    const visits = (p.prior_games || 0) + mine.length;
    const lastHere = mine[0] || null;
    const lastDate = [lastHere?.date, p.prior_last_game].filter(validYmd).sort().pop() || null;
    const roomsBefore = new Map(); // room_id -> { room, escaped, date }
    for (const h of [...mine].reverse()) roomsBefore.set(h.room_id, { room: h.room, escaped: h.escaped === 1, date: h.date });
    for (const h of past) if (!roomsBefore.has(h.room_id)) roomsBefore.set(h.room_id, { room: h.room, escaped: h.result === 'escaped' ? true : h.result === 'failed' ? false : null, date: null });

    const person = {
      id: p.id, name: `${p.first_name} ${p.last_name}`.trim(), minor: Boolean(p.is_minor), booker: p.booker, notSigned: Boolean(p.notSigned),
      visits, lastDate, facts: [],
    };
    // On the person's own line their name is dropped: "Pat's birthday is today" -> "Birthday is today".
    const short = (text) => {
      if (!text.startsWith(name)) return text;
      const rest = text.slice(name.length).replace(/^(:|'s)?\s*/, '');
      return rest.charAt(0).toUpperCase() + rest.slice(1);
    };
    const fact = (priority, icon, tone, text) => { person.facts.push({ icon, tone, text: short(text) }); add(priority, icon, tone, text, p.id); };

    // Already played this room: the most useful thing to know.
    const same = roomsBefore.get(game.room_id);
    if (same) {
      const how = same.escaped === true ? 'escaped' : same.escaped === false ? "didn't escape" : 'played it';
      fact(1, '⚠️', 'warn', `${name} has played ${game.room_name || 'this room'} before (${how}${same.date ? `, ${ago(same.date, game.date)}` : ''})`);
    }

    const bday = birthdayOffset(p.birthdate, game.date);
    if (bday !== null && Math.abs(bday) <= 7) fact(2, '🎂', 'party', birthdayText(name, bday, game.date, ageOn(p.birthdate, game.date)));

    const note = String(p.notes || '').split('\n').map((l) => l.trim()).filter((l) => l && !/^Imported:/i.test(l)).join(' · ');
    if (note) fact(3, '📝', 'info', `Note on ${name}: ${note.length > 120 ? `${note.slice(0, 117)}...` : note}`);

    if (visits > 0) {
      if (!p.notSigned) returning++;
      const last = lastHere
        ? `last here ${ago(lastHere.date, game.date)} (${lastHere.escaped === 1 ? `escaped ${lastHere.room}${lastHere.escape_seconds ? ` in ${mmss(lastHere.escape_seconds)}` : ''}` : `${lastHere.room}, didn't escape`})`
        : lastDate ? `last here ${ago(lastDate, game.date)}` : '';
      const escapes = (p.prior_escapes || 0) + mine.filter((h) => h.escaped === 1).length;
      const other = [...roomsBefore.entries()].filter(([rid]) => rid !== game.room_id).map(([, r]) => r.room).filter(Boolean);
      fact(6, '↩️', 'good', `${name}: ${ordinal(visits + 1)} visit${last ? `, ${last}` : ''}${visits >= 2 ? `. Escaped ${escapes} of ${visits}` : ''}${other.length && !lastHere ? `. Has played ${other.join(', ')}` : ''}`);
    } else if (!p.is_minor && isFirstTimer(p.rooms_played)) {
      fact(4, '🌱', 'info', `${name}'s first escape room ever`);
    } else if (!p.is_minor && !person.notSigned) {
      person.facts.push({ icon: '👋', tone: 'info', text: 'First time here' });
    }
    if (isEnthusiast(p.rooms_played)) fact(7, '🧠', 'info', `${name} has played ${p.rooms_played.replace(/ rooms?$/, '')} escape rooms`);

    // A spot on the all-time leaderboard (best escape per room).
    const best = new Map();
    for (const h of mine) if (h.escaped === 1 && h.escape_seconds && (!best.has(h.room_id) || h.escape_seconds < best.get(h.room_id).escape_seconds)) best.set(h.room_id, h);
    for (const h of best.values()) {
      const rank = gameRank({ ...h, status: 'completed' }, 'all');
      if (rank && rank.position <= 10) fact(5, '🏆', 'good', `${name} is #${rank.position} on the ${h.room} leaderboard (${mmss(h.escape_seconds)})`);
    }

    if (p.is_minor) {
      const age = ageOn(p.birthdate, game.date);
      if (age !== null && age >= 0) person.facts.push({ icon: '🧒', tone: 'info', text: `Age ${age}` });
    }
    if (p.booker) person.facts.push({ icon: '📅', tone: 'info', text: person.notSigned ? 'Booked the game (hasn\'t signed yet)' : 'Booked the game' });
    person._p = p;
    people[people.indexOf(p)] = person;
  }

  // From this game's waivers: why they're here, who organized it, and their note for the game master.
  const notes = new Map();
  for (const a of answers) {
    let list = [];
    try { list = JSON.parse(a.answers || '[]'); } catch { /* ignore */ }
    const note = String(list.find((x) => x.key === 'gm_note')?.value || '').trim();
    if (note) {
      let signer = {};
      try { signer = JSON.parse(a.signer || '{}'); } catch { /* ignore */ }
      const name = `${signer.first_name || ''} ${signer.last_name || ''}`.trim() || people.find((x) => x.id === a.cid)?.name || 'Someone';
      notes.set(a.cid, { who: a.cid, name, text: note });
    }
    const who = people.find((x) => x.id === a.cid)?.name.split(' ')[0] || 'Someone';
    const reason = list.find((x) => x.key === 'reason')?.value;
    if (reason && !/just for fun|other/i.test(reason) && !tidbits.some((t) => t.reasonKey === reason)) {
      tidbits.push({ priority: 2.5, icon: '🎉', tone: 'party', text: `Here for: ${reason}`, who: a.cid, reasonKey: reason });
    }
    if (list.find((x) => x.key === 'organizer')?.value === 'Yes') add(8, '📣', 'info', `${who} organized the group`, a.cid);
  }

  const kids = people.filter((p) => p.minor);
  if (kids.length) {
    const ages = kids.map((k) => ageOn(k._p.birthdate, game.date)).filter((x) => x !== null && x >= 0).sort((a, b) => a - b);
    add(9, '🧒', 'info', `${kids.length} kid${kids.length === 1 ? '' : 's'} in the group${ages.length ? ` (age${ages.length === 1 ? '' : 's'} ${ages.join(', ')})` : ''}`);
  }

  const signed = people.filter((p) => !p.notSigned);
  const summary = signed.length
    ? returning === 0 ? 'Everyone is new here' : returning === signed.length ? 'Everyone has been here before' : `${returning} of ${signed.length} have been here before`
    : null;
  tidbits.sort((a, b) => a.priority - b.priority);
  for (const p of people) delete p._p;
  return { tidbits: tidbits.map(({ icon, tone, text, who }) => ({ icon, tone, text, who })), people, summary, notes: [...notes.values()] };
}

