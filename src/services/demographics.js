// Who plays and who gets out: age groups, gender, and what kinds of groups escape.
//
// Two sources:
//  - games run in this system (per game and per player, for the chosen period), where each
//    group's escape rate is also compared with what its rooms predict (rooms differ in difficulty);
//  - history imported from the old system (per player, all time: their own game/escape totals).

import { all } from '../db.js';
import { ageOn, todayYmd } from '../lib/time.js';
import { ROOMS_PLAYED_OPTIONS } from '../settings.js';

const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);
const MIN_GAMES = 5; // below this a group's escape rate is mostly noise

export const AGE_GROUPS = ['Under 13', '13-17', '18-24', '25-34', '35-44', '45-54', '55+'];
const KIDS_NO_AGE = 'Under 18 (age not given)';
const NOT_ANSWERED = 'Not answered';

export function ageGroup(age) {
  if (age === null || age === undefined || Number.isNaN(age) || age < 0 || age > 110) return null;
  if (age < 13) return 'Under 13';
  if (age < 18) return '13-17';
  if (age < 25) return '18-24';
  if (age < 35) return '25-34';
  if (age < 45) return '35-44';
  if (age < 55) return '45-54';
  return '55+';
}

const validYmd = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && s > '1900';
const ageAt = (birth, on) => (validYmd(birth) && validYmd(on) ? ageOn(birth, on) : null);

export function genderLabel(g) {
  const v = String(g ?? '').trim();
  if (!v || /^(prefer not|unknown|n\/?a|not specified|none)/i.test(v)) return NOT_ANSWERED;
  if (/^(f|female|woman|women|w)$/i.test(v)) return 'Female';
  if (/^(m|male|man|men)$/i.test(v)) return 'Male';
  return v.charAt(0).toUpperCase() + v.slice(1);
}

// Escape-room experience answer -> 0 (first time) .. 5 (26+ rooms), or null.
export function experienceLevel(v) {
  if (v === null || v === undefined || v === '') return null;
  const i = ROOMS_PLAYED_OPTIONS.indexOf(v);
  if (i >= 0) return i;
  if (/first|never|none/i.test(v)) return 0;
  const n = Number((/\d+/.exec(String(v)) || [])[0]);
  if (!Number.isFinite(n)) return null;
  if (n === 0) return 0;
  if (n === 1) return 1;
  if (n <= 5) return 2;
  if (n <= 10) return 3;
  if (n <= 25) return 4;
  return 5;
}

// ---------- games run in this system ----------

// A tally that also tracks what the rooms predict, for a fair comparison.
function tally() { return { games: 0, escaped: 0, expected: 0, seconds: 0, players: new Set() }; }
function add(map, label, { escaped, expected, seconds, cid }) {
  const t = map.get(label) || tally();
  t.games++;
  if (escaped) { t.escaped++; t.seconds += seconds || 0; t.timed = (t.timed || 0) + (seconds ? 1 : 0); }
  t.expected += expected;
  if (cid) t.players.add(cid);
  map.set(label, t);
}
function rows(map, order) {
  const labels = [...map.keys()].sort((a, b) => {
    const ia = order ? order.indexOf(a) : -1, ib = order ? order.indexOf(b) : -1;
    if (ia !== ib) return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
    return map.get(b).games - map.get(a).games;
  });
  return labels.map((label) => {
    const t = map.get(label);
    const rate = pct(t.escaped, t.games);
    const expected = t.games ? Math.round((t.expected / t.games) * 100) : null;
    return {
      label,
      games: t.games,
      players: t.players.size || undefined,
      escaped: t.escaped,
      rate,
      expected,
      vsRooms: rate === null || expected === null ? null : rate - expected,
      avgSeconds: t.timed ? Math.round(t.seconds / t.timed) : null,
      small: t.games < MIN_GAMES,
    };
  });
}

const TEAM_ORDER = ['1', '2', '3', '4', '5', '6', '7', '8+'];
const AVG_AGE_ORDER = ['Under 18', '18-24', '25-34', '35-44', '45+', 'Not enough birthdays'];
const MIX_ORDER = ['All women', 'Mostly women', 'Even mix', 'Mostly men', 'All men', 'Not enough answers'];
const EXP_ORDER = ['All first-timers', 'Up to 5 rooms', 'Someone has played 6+', NOT_ANSWERED];
const HERE_ORDER = ['Nobody had been here', 'Some had been here', 'Everyone had been here'];
const KIDS_ORDER = ['Adults only', 'With under-18s'];

export function gameDemographics(from, to) {
  const players = all(`
    SELECT g.id AS game_id, g.date, g.time, g.room_id, g.escaped, g.escape_seconds, g.player_count_override,
      c.id AS cid, c.birthdate, c.gender, c.is_minor, c.rooms_played, c.prior_games
    FROM games g
    JOIN game_players gp ON gp.game_id = g.id
    JOIN customers c ON c.id = gp.customer_id
    WHERE g.status = 'completed' AND g.leaderboard_hidden = 0 AND g.escaped IS NOT NULL AND g.date BETWEEN ? AND ?`, from, to);
  if (!players.length) return null;

  // Each room's escape rate in the period: what a group "should" do in the rooms it played.
  const roomRate = Object.fromEntries(all(`
    SELECT room_id, AVG(CASE WHEN escaped = 1 THEN 1.0 ELSE 0 END) AS rate FROM games
    WHERE status = 'completed' AND leaderboard_hidden = 0 AND escaped IS NOT NULL AND date BETWEEN ? AND ? GROUP BY room_id`, from, to)
    .map((r) => [r.room_id, r.rate]));
  // Each player's first game in this system, to tell whether they'd been here before.
  const firstGame = new Map(all(`
    SELECT gp.customer_id AS cid, MIN(g.date || ' ' || g.time) AS first FROM game_players gp JOIN games g ON g.id = gp.game_id
    WHERE g.status = 'completed' AND gp.customer_id IN (
      SELECT gp2.customer_id FROM game_players gp2 JOIN games g2 ON g2.id = gp2.game_id
      WHERE g2.status = 'completed' AND g2.date BETWEEN ? AND ?)
    GROUP BY gp.customer_id`, from, to).map((r) => [r.cid, r.first]));

  const byGame = new Map();
  const perPlayer = { age: new Map(), gender: new Map() };
  for (const p of players) {
    const expected = roomRate[p.room_id] ?? 0;
    const age = ageAt(p.birthdate, p.date);
    p.ageGroup = ageGroup(age) || (p.is_minor ? KIDS_NO_AGE : NOT_ANSWERED);
    p.age = age;
    p.genderLabel = genderLabel(p.gender);
    p.beenHere = p.prior_games > 0 || (firstGame.get(p.cid) || '9') < `${p.date} ${p.time}`;
    const facts = { escaped: p.escaped === 1, expected, seconds: p.escape_seconds, cid: p.cid };
    add(perPlayer.age, p.ageGroup, facts);
    add(perPlayer.gender, p.genderLabel, facts);
    const g = byGame.get(p.game_id) || { ...p, list: [] };
    g.list.push(p);
    byGame.set(p.game_id, g);
  }

  const group = { teamSize: new Map(), kids: new Map(), avgAge: new Map(), genderMix: new Map(), experience: new Map(), hereBefore: new Map() };
  for (const g of byGame.values()) {
    const list = g.list;
    const facts = { escaped: g.escaped === 1, expected: roomRate[g.room_id] ?? 0, seconds: g.escape_seconds };
    const size = g.player_count_override || list.length;
    add(group.teamSize, size >= 8 ? '8+' : String(size), facts);

    add(group.kids, list.some((p) => p.is_minor || (p.age !== null && p.age < 18)) ? 'With under-18s' : 'Adults only', facts);

    const ages = list.map((p) => p.age).filter((a) => a !== null && a >= 0 && a <= 110);
    let avgLabel = 'Not enough birthdays';
    if (ages.length && ages.length >= list.length / 2) {
      const avg = ages.reduce((a, b) => a + b, 0) / ages.length;
      avgLabel = avg < 18 ? 'Under 18' : avg < 25 ? '18-24' : avg < 35 ? '25-34' : avg < 45 ? '35-44' : '45+';
    }
    add(group.avgAge, avgLabel, facts);

    const known = list.map((p) => p.genderLabel).filter((x) => x === 'Female' || x === 'Male');
    let mix = 'Not enough answers';
    if (known.length >= 2 && known.length >= list.length / 2) {
      const women = known.filter((x) => x === 'Female').length / known.length;
      mix = women === 1 ? 'All women' : women === 0 ? 'All men' : women > 0.6 ? 'Mostly women' : women < 0.4 ? 'Mostly men' : 'Even mix';
    }
    add(group.genderMix, mix, facts);

    const levels = list.map((p) => experienceLevel(p.rooms_played)).filter((x) => x !== null);
    const top = levels.length ? Math.max(...levels) : null;
    add(group.experience, top === null ? NOT_ANSWERED : top === 0 ? 'All first-timers' : top <= 2 ? 'Up to 5 rooms' : 'Someone has played 6+', facts);

    const been = list.filter((p) => p.beenHere).length;
    add(group.hereBefore, been === 0 ? 'Nobody had been here' : been === list.length ? 'Everyone had been here' : 'Some had been here', facts);
  }

  const groups = {
    teamSize: rows(group.teamSize, TEAM_ORDER),
    kids: rows(group.kids, KIDS_ORDER),
    avgAge: rows(group.avgAge, AVG_AGE_ORDER),
    genderMix: rows(group.genderMix, MIX_ORDER),
    experience: rows(group.experience, EXP_ORDER),
    hereBefore: rows(group.hereBefore, HERE_ORDER),
  };

  // The standouts, best and worst against what their rooms predict, with enough games to mean something.
  const NAMES = {
    teamSize: (l) => `Teams of ${l}`, kids: (l) => l, avgAge: (l) => `Average age ${l}`, genderMix: (l) => l,
    experience: (l) => l, hereBefore: (l) => l,
  };
  const candidates = Object.entries(groups).flatMap(([k, list]) => list
    .filter((r) => !r.small && r.vsRooms !== null && !/^Not /.test(r.label))
    .map((r) => ({ ...r, name: NAMES[k](r.label), dimension: k })));
  candidates.sort((a, b) => b.vsRooms - a.vsRooms);
  const best = candidates.filter((r) => r.vsRooms > 0).slice(0, 3);
  const worst = candidates.filter((r) => r.vsRooms < 0).slice(-3).reverse();

  return {
    games: byGame.size,
    players: new Set(players.map((p) => p.cid)).size,
    minGames: MIN_GAMES,
    byPlayer: {
      age: rows(perPlayer.age, [...AGE_GROUPS, KIDS_NO_AGE, NOT_ANSWERED]),
      gender: rows(perPlayer.gender, ['Female', 'Male']),
    },
    groups,
    best,
    worst,
  };
}

// ---------- imported history (per player, all time) ----------

export function importedDemographics() {
  const people = all(`
    SELECT birthdate, gender, rooms_played, prior_games AS games, prior_escapes AS escapes, prior_last_game
    FROM customers WHERE prior_games > 0`);
  if (!people.length) return null;
  const today = todayYmd();
  const tally2 = () => ({ players: 0, games: 0, escapes: 0 });
  const age = new Map(), gender = new Map(), exp = new Map(), ageGender = new Map();
  const bump = (map, key, p) => {
    const t = map.get(key) || tally2();
    t.players++; t.games += p.games; t.escapes += Math.min(p.escapes, p.games);
    map.set(key, t);
  };
  for (const p of people) {
    const a = ageGroup(ageAt(p.birthdate, validYmd(p.prior_last_game) ? p.prior_last_game : today)) || NOT_ANSWERED;
    const gl = genderLabel(p.gender);
    bump(age, a, p);
    bump(gender, gl, p);
    bump(exp, p.rooms_played || NOT_ANSWERED, p);
    if (a !== NOT_ANSWERED && (gl === 'Female' || gl === 'Male')) bump(ageGender, `${a}|${gl}`, p);
  }
  const out = (map, order) => [...map.entries()]
    .map(([label, t]) => ({ label, players: t.players, games: t.games, escapes: t.escapes, rate: pct(t.escapes, t.games), small: t.players < 20 }))
    .sort((x, y) => {
      const ix = order.indexOf(x.label), iy = order.indexOf(y.label);
      if (ix !== iy) return (ix < 0 ? 999 : ix) - (iy < 0 ? 999 : iy);
      return y.players - x.players;
    });
  const cell = (k) => {
    const t = ageGender.get(k);
    return t ? { players: t.players, rate: pct(t.escapes, t.games), small: t.players < 20 } : null;
  };
  const withAge = people.length - (age.get(NOT_ANSWERED)?.players || 0);
  return {
    players: people.length,
    withAgePct: pct(withAge, people.length),
    age: out(age, [...AGE_GROUPS, NOT_ANSWERED]),
    gender: out(gender, ['Female', 'Male']),
    experience: out(exp, [...ROOMS_PLAYED_OPTIONS, NOT_ANSWERED]),
    ageGender: AGE_GROUPS.map((label) => ({ label, female: cell(`${label}|Female`), male: cell(`${label}|Male`) })).filter((r) => r.female || r.male),
  };
}
