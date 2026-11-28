import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'waiver-bookings-'));
process.env.ADMIN_PASSWORD = 'test-password-123';
process.env.BASE_URL = 'https://waiver.example.com';

const { seed } = await import('../src/seed.js');
const { get, all, run } = await import('../src/db.js');
const B = await import('../src/services/bookings.js');
const { todayYmd, addDays } = await import('../src/lib/time.js');
const { upsertAdult } = await import('../src/services/customers.js');
const { verifyToken } = await import('../src/lib/security.js');

let rooms, today, day2, day3;
before(() => {
  seed();
  rooms = Object.fromEntries(all('SELECT id, name FROM rooms').map((r) => [r.name, r.id]));
  today = todayYmd();
  day2 = addDays(today, 2);
  day3 = addDays(today, 3);
});

const ics = (events) => [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN',
  ...events.flatMap((e) => [
    'BEGIN:VEVENT', `UID:${e.uid}`, 'DTSTAMP:20260101T000000Z',
    `DTSTART;TZID=America/New_York:${e.date.replace(/-/g, '')}T${e.time.replace(':', '')}00`,
    `DTEND;TZID=America/New_York:${e.date.replace(/-/g, '')}T${e.time.replace(':', '')}00`,
    `SUMMARY:${e.title}`, `DESCRIPTION:${e.desc || ''}`, 'END:VEVENT',
  ]),
  'END:VCALENDAR',
].join('\r\n');

const gameAt = (roomId, date, time) => get('SELECT * FROM games WHERE room_id = ? AND date = ? AND time = ?', roomId, date, time);

test('room matching uses room names and extra names, preferring the longest match', () => {
  assert.equal(B.matchRoom('Haunted Mansion')?.id, rooms['Haunted Mansion']);
  assert.equal(B.matchRoom('HAUNTED MANSION - Private booking')?.id, rooms['Haunted Mansion']);
  assert.equal(B.matchRoom('Birthday Party Packages'), null);
});

test('calendar: bookings become games with booker and player count; blocks are ignored', () => {
  const r = B.ingestCalendar(ics([
    { uid: 'e1', date: day2, time: '15:30', title: 'Booking - Haunted Mansion: Pat Smith', desc: 'Booking ref: #7962 Customer: Pat Smith === Tickets (1 per player) x7 === Transaction total: 289.86' },
    { uid: 'e2', date: day2, time: '17:15', title: 'Block - The Vault' },
    { uid: 'e3', date: day2, time: '13:45', title: 'Booking - Birthday Party Packages', desc: 'Booking ref: #100 Customer: Lee Park' },
  ]), { from: today, to: addDays(today, 30) });
  assert.equal(r.bookings, 2);
  const b = get('SELECT * FROM bookings WHERE ref = ?', '7962');
  assert.equal(b.room_id, rooms['Haunted Mansion']);
  assert.equal(b.time, '15:30');
  assert.equal(b.players, 7);
  assert.equal(b.customer_name, 'Pat Smith');
  const g = gameAt(rooms['Haunted Mansion'], day2, '15:30');
  assert.equal(g.booked_by, 'Pat Smith');
  assert.equal(g.booked_players, 7);
  assert.equal(get('SELECT room_id FROM bookings WHERE ref = ?', '100').room_id, null); // party package: no room
});

test('webhook adds the email to the calendar booking instead of duplicating it', () => {
  const r = B.ingestWebhook({
    event: 'transaction.created',
    data: {
      id: 555, reference: '7962',
      customer: { first_name: 'Pat', last_name: 'Smith', email: 'Pat@Example.com', mobile: '312-555-0100' },
      bookings: [{ id: 9001, item: { name: 'Haunted Mansion' }, booking_date: day2, booking_time: '15:30:00', total_quantity: 7, status: 'confirmed' }],
    },
  }, 'resova');
  assert.equal(r.bookings, 1);
  assert.equal(r.created, 0);
  const rows = all('SELECT * FROM bookings WHERE room_id = ? AND date = ? AND time = ?', rooms['Haunted Mansion'], day2, '15:30');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].customer_email, 'pat@example.com');
  assert.equal(rows[0].resova_id, '9001');
  assert.ok(rows[0].calendar_uid);
});

test('webhook with several rooms in one transaction makes one booking per room', () => {
  B.ingestWebhook({
    id: 600, customer: { first_name: 'Sam', last_name: 'Doe', email: 'sam@example.com' },
    bookings: [
      { id: 9101, item: { name: 'Mad Lab' }, booking_date: day3, booking_time: '17:15:00', total_quantity: 5 },
      { id: 9102, item: { name: 'Time Warp' }, booking_date: day3, booking_time: '17:15:00', total_quantity: 4 },
    ],
  }, 'resova');
  assert.ok(gameAt(rooms['Mad Lab'], day3, '17:15'));
  assert.equal(gameAt(rooms['Time Warp'], day3, '17:15').booked_players, 4);
});

test('a reschedule (same Resova booking id, new time) moves the booking and its empty game', () => {
  B.ingestWebhook({ event: 'booking.update', data: { id: 9102, item: { name: 'Time Warp' }, booking_date: day3, booking_time: '19:00:00', total_quantity: 4 } }, 'resova');
  assert.equal(gameAt(rooms['Time Warp'], day3, '17:15'), undefined);
  assert.equal(gameAt(rooms['Time Warp'], day3, '19:00').booked_players, 4);
  assert.equal(all('SELECT * FROM bookings WHERE resova_id = ?', '9102').length, 1);
});

test('a cancellation removes the empty game; a game with signed players is kept', () => {
  B.ingestWebhook({ event: 'booking.cancelled', data: { id: 9101, item: { name: 'Mad Lab' }, booking_date: day3, booking_time: '17:15:00' } }, 'resova');
  assert.equal(gameAt(rooms['Mad Lab'], day3, '17:15'), undefined);
  assert.equal(get('SELECT cancelled FROM bookings WHERE resova_id = ?', '9101').cancelled, 1);
});

test('a booking that disappears from the calendar is cancelled', () => {
  const g = gameAt(rooms['Haunted Mansion'], day2, '15:30');
  const cid = upsertAdult({ first_name: 'Pat', last_name: 'Smith', email: 'pat@example.com' });
  run('INSERT INTO game_players (game_id, customer_id) VALUES (?, ?)', g.id, cid);
  const r = B.ingestCalendar(ics([]), { from: today, to: addDays(today, 30) });
  assert.ok(r.cancelled >= 1);
  assert.equal(get('SELECT cancelled FROM bookings WHERE ref = ?', '7962').cancelled, 1);
  const kept = get('SELECT * FROM games WHERE id = ?', g.id);
  assert.ok(kept, 'game with a signed player is kept');
  assert.equal(kept.booked_by, null);
});

test('adding a room name matches bookings that came in before', () => {
  B.ingestWebhook({ booking_id: 'X1', item_name: 'The Board Room (The Vault)', date: day2, time: '12:00', name: 'Lee Park', players: 3 }, 'webhook');
  // "The Vault" is inside that name, so it matched straight away:
  assert.equal(get(`SELECT room_id FROM bookings WHERE resova_id = 'X1'`).room_id, rooms['The Vault']);
  B.ingestWebhook({ booking_id: 'X2', item_name: 'Kids Mystery', date: day2, time: '10:15', name: 'Ana Ruiz', players: 4 }, 'webhook');
  assert.equal(get(`SELECT room_id FROM bookings WHERE resova_id = 'X2'`).room_id, null);
  run(`UPDATE rooms SET booking_names = 'Kids Mystery' WHERE id = ?`, rooms['Mad Lab']);
  assert.equal(B.rematchRooms(), 1);
  assert.equal(gameAt(rooms['Mad Lab'], day2, '10:15').booked_by, 'Ana Ruiz');
});

test('waiver page slots show booked times with signed counts, including off-schedule times', () => {
  B.ingestWebhook({ booking_id: 'X3', item_name: 'Haunted Mansion', date: day2, time: '18:30', name: 'Odd Time', players: 6 }, 'webhook');
  const slots = B.slotsWithBookings(rooms['Haunted Mansion'], day2, ['10:15', '12:00']);
  const odd = slots.find((s) => s.time === '18:30');
  assert.ok(odd && odd.booked && odd.players === 6);
  assert.equal(slots.find((s) => s.time === '10:15').booked, false);
});

test('booker links: group link for everyone, personal link pre-fills a returning booker', () => {
  B.ingestWebhook({ booking_id: 'X4', item_name: 'Haunted Mansion', date: day3, time: '12:00', name: 'Pat Smith', email: 'pat@example.com', players: 5 }, 'webhook');
  const b = get(`SELECT * FROM bookings WHERE resova_id = 'X4'`);
  assert.match(B.groupLink(b), /^https:\/\/waiver\.example\.com\/b\/[\w-]+$/);
  const me = B.personalLink(b);
  assert.ok(me.customerId);
  const tok = new URL(me.url).searchParams.get('me');
  assert.equal(verifyToken(tok).cid, me.customerId);
  // Someone we've never seen just gets the group link.
  B.ingestWebhook({ booking_id: 'X5', item_name: 'Haunted Mansion', date: day3, time: '13:45', name: 'New Person', email: 'new@example.com' }, 'webhook');
  const nb = get(`SELECT * FROM bookings WHERE resova_id = 'X5'`);
  assert.equal(B.personalLink(nb).url, B.groupLink(nb));
});

test("Resova's own iCal feed: bookings with and without a name after the room; blocked times ignored", () => {
  const d = addDays(today, 5);
  const feed = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//resova//EN',
    'BEGIN:VEVENT', 'UID:8012-1795000000@resova.com', 'SUMMARY:Haunted Mansion',
    'DESCRIPTION:Private Booking\\,\\nMaria Lopez\\,\\n7 Players',
    'ATTENDEE;ROLE=NON-PARTICIPANT;PARTSTAT=TENTATIVE;RSVP=FALSE:MAILTO:',
    `DTSTART;TZID=America/New_York:${d.replace(/-/g, '')}T151500`, `DTEND;TZID=America/New_York:${d.replace(/-/g, '')}T161500`,
    'URL;VALUE=URI:https://admin.resova.us/transaction/8012', 'ORGANIZER;CN=:MAILTO:', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:7884-1795000001@resova.com', 'SUMMARY:The Vault: Holiday Party',
    'DESCRIPTION:Private Booking\\,\\nAlex Reed\\,\\n6 Players',
    `DTSTART;TZID=America/New_York:${d.replace(/-/g, '')}T123000`, `DTEND;TZID=America/New_York:${d.replace(/-/g, '')}T133000`,
    'URL;VALUE=URI:https://admin.resova.us/transaction/7884', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:9892-1795000002@resova.com', 'SUMMARY:Mad Lab - All Blocked', 'DESCRIPTION:No bookings made',
    `DTSTART;TZID=America/New_York:${d.replace(/-/g, '')}T120000`, `DTEND;TZID=America/New_York:${d.replace(/-/g, '')}T130000`,
    `URL;VALUE=URI:https://admin.resova.us/calendar?date=${d}`, 'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const r = B.ingestCalendar(feed, { from: today, to: addDays(today, 30) });
  assert.equal(r.bookings, 2);
  const lah = get('SELECT * FROM bookings WHERE ref = ?', '8012');
  assert.equal(lah.room_id, rooms['Haunted Mansion']);
  assert.equal(lah.time, '15:15');
  assert.equal(lah.players, 7);
  assert.equal(lah.customer_name, 'Maria Lopez');
  const btd = get('SELECT * FROM bookings WHERE ref = ?', '7884');
  assert.equal(btd.room_id, rooms['The Vault']);
  assert.equal(btd.customer_name, 'Alex Reed');
  assert.equal(gameAt(rooms['The Vault'], d, '12:30').booked_players, 6);
  assert.equal(gameAt(rooms['Mad Lab'], d, '12:00'), undefined);
});

test('generic webhook payloads without a date/time are ignored', () => {
  const r = B.ingestWebhook({ event: 'ping' }, 'webhook');
  assert.equal(r.bookings, 0);
});
