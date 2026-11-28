import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

// Fresh database in a temp folder for each run (must be set before the app modules load).
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'waiver-test-'));
process.env.DATA_DIR = dir;
process.env.ADMIN_PASSWORD = 'test-password-123';

const { seed } = await import('../src/seed.js');
const { get, all } = await import('../src/db.js');
const { signWaiver, setTeamName, readAnswers } = await import('../src/services/signing.js');
const { lookupReturning } = await import('../src/services/customers.js');
const { getSettings, saveSettings } = await import('../src/settings.js');
const { signToken } = await import('../src/lib/security.js');
const { todayYmd, addDays, weekdayOf, ageOn, fmtTime } = await import('../src/lib/time.js');

// A real (tiny) PNG, so signature validation and PDF embedding run for real.
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (const b of buf) {
    c = (crc ^ b) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function pngDataUrl(w = 120, h = 40) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0;
  const raw = Buffer.alloc((w + 1) * h);
  for (let i = 0; i < raw.length; i++) raw[i] = i % (w + 1) === 0 ? 0 : (i * 7919) % 251; // noisy so it doesn't compress to nothing
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

let room, today, time;
const base = () => ({
  roomId: room.id, date: today, time,
  signer: { first_name: 'Pat', last_name: 'Smith', email: 'pat@example.com' },
  answers: { birthday: true, gender: 'Female', rooms_played: '1 room', marketing: 'yes' },
  consent: true,
  signature: pngDataUrl(),
});

before(() => {
  seed();
  room = get('SELECT * FROM rooms ORDER BY sort LIMIT 1');
  today = todayYmd();
  time = get('SELECT time FROM time_slots WHERE room_id = ? AND weekday = ? ORDER BY time LIMIT 1', room.id, weekdayOf(today)).time;
});

test('time helpers', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(weekdayOf('2026-11-25'), 3); // Wednesday
  assert.equal(ageOn('2008-11-26', '2026-11-25'), 17);
  assert.equal(ageOn('2008-11-25', '2026-11-25'), 18);
  assert.equal(fmtTime('13:45'), '1:45 pm');
  assert.equal(fmtTime('00:05'), '12:05 am');
});

test('seed creates rooms, slots and a default waiver', () => {
  assert.equal(all('SELECT * FROM rooms').length, 4);
  assert.equal(get('SELECT COUNT(*) AS n FROM time_slots WHERE room_id = ?', room.id).n, 49);
  assert.ok(get('SELECT * FROM waivers WHERE is_default = 1').current_version_id);
});

test('answers: adults only, valid choices, marketing maps to the customer', () => {
  const s = getSettings();
  assert.throws(() => readAnswers({ gender: 'Female', rooms_played: '1 room' }, s, today), /18 or older/);
  assert.throws(() => readAnswers({ birthday: true, gender: 'Robot', rooms_played: '1 room' }, s, today), /gender/);
  assert.throws(() => readAnswers({ birthday: true, gender: 'Male', rooms_played: 'lots' }, s, today), /Escape rooms played/);
  const { fields, answers } = readAnswers({ birthday: true, gender: 'Male', rooms_played: '1 room', marketing: 'yes', phone: '312 555 0100' }, s, today);
  assert.equal(fields.marketing_opt_in, 1);
  assert.equal(fields.phone, '312 555 0100');
  assert.ok(answers.find((a) => a.key === 'gender' && a.value === 'Male'));
});

test('team photo and promotions are separate choices; rooms played is optional', () => {
  const s = getSettings();
  const keys = s.questions.map((q) => q.key);
  assert.ok(keys.indexOf('team_photo') < keys.indexOf('marketing'));
  assert.equal(s.questions.find((q) => q.key === 'team_photo').default, true);
  const a = readAnswers({ birthday: true, gender: 'Male', team_photo: true, marketing: false }, s, today);
  assert.equal(a.fields.photo_opt_in, 1);
  assert.equal(a.fields.marketing_opt_in, 0);
  assert.equal(a.fields.rooms_played, undefined);
  const b = readAnswers({ birthday: true, gender: 'Male', team_photo: false, marketing: true }, s, today);
  assert.equal(b.fields.photo_opt_in, 0);
  assert.equal(b.fields.marketing_opt_in, 1);
});

test('a new builtin question is slotted in next to its neighbours for older saved settings', () => {
  const s = getSettings();
  saveSettings({ questions: s.questions.filter((q) => q.key !== 'team_photo').map(({ default: _d, ...q }) => q) });
  const merged = getSettings().questions;
  const tp = merged.find((q) => q.key === 'team_photo');
  assert.ok(tp && tp.active && tp.default === true);
  assert.equal(merged[merged.findIndex((q) => q.key === 'team_photo') + 1].key, 'marketing');
  saveSettings({ questions: s.questions });
});

test('custom questions: long answer, choice list and must-agree are checked and kept with the signature', () => {
  const s = getSettings();
  saveSettings({ questions: [...s.questions,
    { key: 'custom_occasion', type: 'select', label: 'Occasion?', options: ['Birthday', 'Date night'], active: true, required: true },
    { key: 'custom_notes', type: 'textarea', label: 'Anything we should know?', active: true, required: false },
    { key: 'custom_health', type: 'attest', label: 'I feel well today', active: true, required: true },
  ] });
  const s2 = getSettings();
  assert.equal(s2.questions.find((q) => q.key === 'custom_notes').builtin, false);
  const ok = { birthday: true, gender: 'Male', custom_occasion: 'Birthday', custom_notes: 'Line one\nLine two', custom_health: true };
  const { answers, fields } = readAnswers(ok, s2, today);
  assert.equal(answers.find((a) => a.key === 'custom_notes').value, 'Line one\nLine two');
  assert.equal(fields.custom_occasion, undefined); // not a customer column
  assert.throws(() => readAnswers({ ...ok, custom_occasion: 'Wedding' }, s2, today), /Occasion/);
  assert.throws(() => readAnswers({ ...ok, custom_health: false }, s2, today), /I feel well/);
  saveSettings({ questions: s.questions });
});

test('signing creates customer, game, players and a PDF', async () => {
  const r = await signWaiver(base(), { ip: '127.0.0.1', userAgent: 'test' });
  assert.ok(r.uid);
  assert.equal(r.game.players, 1);
  const sig = get('SELECT * FROM signatures WHERE uid = ?', r.uid);
  assert.ok(fs.existsSync(path.join(dir, sig.pdf_path)));
  assert.equal(fs.readFileSync(path.join(dir, sig.pdf_path)).subarray(0, 4).toString(), '%PDF');
  const c = get('SELECT * FROM customers WHERE id = ?', sig.customer_id);
  assert.equal(c.marketing_opt_in, 1);
});

test('signing again for the same game does not duplicate the player', async () => {
  const r = await signWaiver(base());
  assert.equal(r.game.players, 1);
  assert.equal(get(`SELECT COUNT(*) AS n FROM customers WHERE email = 'pat@example.com' AND first_name = 'Pat'`).n, 1);
});

test('someone sharing an email with a different name is a separate person', async () => {
  const r = await signWaiver({ ...base(), signer: { first_name: 'Sam', last_name: 'Smith', email: 'pat@example.com' } });
  assert.equal(r.game.players, 2);
  assert.equal(get(`SELECT COUNT(*) AS n FROM customers WHERE email = 'pat@example.com'`).n, 2);
});

test('minors: guardian not playing is left out of the game; adults cannot be signed as minors', async () => {
  const later = all('SELECT time FROM time_slots WHERE room_id = ? AND weekday = ? ORDER BY time', room.id, weekdayOf(today))[1].time;
  const r = await signWaiver({
    ...base(), time: later, withMinors: true, guardianPresent: false,
    minors: [{ first_name: 'Kid', last_name: 'Smith' }, { first_name: 'Teen', last_name: 'Smith', birthdate: addDays(today, -365 * 15) }],
  });
  assert.equal(r.game.players, 2); // just the two kids
  await assert.rejects(signWaiver({
    ...base(), time: later, withMinors: true, guardianPresent: true,
    minors: [{ first_name: 'Grown', last_name: 'Up', birthdate: addDays(today, -365 * 30) }],
  }), /needs to sign their own waiver/);
});

test('returning check-in finds the guest with their minors, case-insensitively', () => {
  const m = lookupReturning('  PAT@example.com ', 'SMITH');
  const pat = m.find((x) => x.customer.first_name === 'Pat');
  assert.ok(pat);
  assert.deepEqual(pat.minors.map((x) => x.first_name).sort(), ['Kid', 'Teen']);
  assert.equal(lookupReturning('pat@example.com', 'Jones').length, 0);
});

test('a check-in token updates that exact customer, even with a changed email', async () => {
  const pat = get(`SELECT id FROM customers WHERE first_name = 'Pat' AND email = 'pat@example.com'`);
  await signWaiver({ ...base(), signer: { first_name: 'Pat', last_name: 'Smith', email: 'pat.new@example.com' }, checkinToken: signToken({ cid: pat.id }, 600) });
  assert.equal(get('SELECT email FROM customers WHERE id = ?', pat.id).email, 'pat.new@example.com');
});

test('validation: bad slot, missing consent, missing signature', async () => {
  await assert.rejects(signWaiver({ ...base(), time: '03:17' }), /game time/);
  await assert.rejects(signWaiver({ ...base(), consent: false }), /agree/);
  await assert.rejects(signWaiver({ ...base(), signature: 'data:image/png;base64,AAAA' }), /sign/);
});

test('waiver-only signing has no game', async () => {
  const r = await signWaiver({ ...base(), justSign: true, roomId: null });
  assert.equal(r.game, null);
});

test('team name is set once', async () => {
  const r = await signWaiver({ ...base(), signer: { first_name: 'Alex', last_name: 'Lee', email: 'alex@example.com' } });
  assert.equal(setTeamName(r.game.teamToken, 'The Owls'), 'The Owls');
  assert.equal(setTeamName(r.game.teamToken, 'Something Else'), 'The Owls');
});

test('birthdate mode rejects under-age signers', async () => {
  const s = getSettings();
  saveSettings({ questions: s.questions.map((q) => (q.key === 'birthday' ? { ...q, mode: 'birthdate' } : q)) });
  await assert.rejects(signWaiver({ ...base(), answers: { ...base().answers, birthday: addDays(today, -365 * 16) } }), /18 or older/);
  saveSettings({ questions: s.questions });
});
