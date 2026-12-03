// The live waiver page (/live): today's games around the current time, so guests tap their game
// instead of choosing a room and then a time.

import { all } from '../db.js';
import { getSettings } from '../settings.js';
import { todayYmd, nowHm } from '../lib/time.js';
import { slotsFor } from './games.js';
import { slotsWithBookings } from './bookings.js';

const toMin = (hm) => { const [h, m] = String(hm).split(':').map(Number); return h * 60 + m; };

// Games that started up to 30 minutes ago (late arrivals) or start in the next 2 hours (people
// arrive early). When nothing falls in that window, the next few games later today are offered.
export const LIVE_BEFORE = 30;
export const LIVE_AFTER = 120;

export function liveGames({ date = todayYmd(), now = nowHm() } = {}) {
  const s = getSettings();
  const nowMin = toMin(now);
  const rooms = all('SELECT id, name, image, sort FROM rooms WHERE active = 1 ORDER BY sort, name');
  const teams = all(`SELECT room_id, time, team_name FROM games WHERE date = ? AND cancelled_at IS NULL AND team_name IS NOT NULL AND team_name != ''`, date);
  const every = [];
  rooms.forEach((r, order) => {
    for (const slot of slotsWithBookings(r.id, date, slotsFor(r.id, date))) {
      every.push({
        roomId: r.id, room: r.name, image: r.image, order, time: slot.time,
        booked: slot.booked, players: slot.players, signed: slot.signed,
        team: teams.find((t) => t.room_id === r.id && t.time === slot.time)?.team_name || null,
        minutes: toMin(slot.time) - nowMin, // minus = already started
      });
    }
  });
  const byTime = (a, b) => a.minutes - b.minutes || a.order - b.order;
  // With "only booked times" on, the games shown are just the booked ones when any of them are booked.
  // This looks at the games around now, not the whole day: a room booked tonight still shows its open game now.
  const onlyBooked = (list) => (s.bookings.onlyBookedTimes && list.some((g) => g.booked) ? list.filter((g) => g.booked) : list);
  let games = onlyBooked(every.filter((g) => g.minutes >= -LIVE_BEFORE && g.minutes <= LIVE_AFTER)).sort(byTime);
  let later = false;
  if (!games.length) {
    const upcoming = onlyBooked(every.filter((g) => g.minutes > LIVE_AFTER)).sort(byTime);
    const times = [...new Set(upcoming.map((g) => g.time))].slice(0, 2); // the next two start times
    games = upcoming.filter((g) => times.includes(g.time));
    later = games.length > 0;
  }
  return { date, now, later, games: games.map(({ order, ...g }) => g) };
}
