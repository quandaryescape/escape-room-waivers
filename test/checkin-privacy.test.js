// Returning check-in (email + last name) must not hand a guest's personal details to whoever
// types them in: the form only learns what's on file, and blank fields keep the saved values.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'waiver-checkin-'));
process.env.ADMIN_PASSWORD = 'test-password-123';

const { seed } = await import('../src/seed.js');
const { get } = await import('../src/db.js');
const { signWaiver } = await import('../src/services/signing.js');
const { lookupReturning } = await import('../src/services/customers.js');
const { getSettings, saveSettings } = await import('../src/settings.js');
const { signToken } = await import('../src/lib/security.js');
const { todayYmd, addDays, weekdayOf } = await import('../src/lib/time.js');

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
  for (let i = 0; i < raw.length; i++) raw[i] = i % (w + 1) === 0 ? 0 : (i * 7919) % 251;
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

let room, today, time, pat, kid;
const BIRTHDATE = addDays(todayYmd(), -365 * 34);
const KID_BIRTHDATE = addDays(todayYmd(), -365 * 9);
const BLANK = { birthday: '', gender: '', phone: '', emergency_phone: '', postal_code: '', instagram: '' };

const sign = (over = {}) => signWaiver({
  roomId: room.id, date: today, time,
  signer: { first_name: 'Pat', last_name: 'Smith', email: 'pat@example.com' },
  consent: true, signature: pngDataUrl(),
  ...over,
});
const lastSignature = () => get('SELECT * FROM signatures ORDER BY id DESC LIMIT 1');
const answer = (sig, key) => JSON.parse(sig.answers).find((a) => a.key === key)?.value;

before(async () => {
  seed();
  // Ask for the details this is about: a full birthdate, phones, ZIP and Instagram.
  const s = getSettings();
  const turnOn = { birthday: { mode: 'birthdate' }, phone: { required: true }, emergency_phone: { active: true }, postal_code: { active: true } };
  saveSettings({ questions: s.questions.map((q) => ({ ...q, ...(turnOn[q.key] || {}) })) });
  room = get('SELECT * FROM rooms ORDER BY sort LIMIT 1');
  today = todayYmd();
  time = get('SELECT time FROM time_slots WHERE room_id = ? AND weekday = ? ORDER BY time LIMIT 1', room.id, weekdayOf(today)).time;

  await sign({
    answers: { birthday: BIRTHDATE, gender: 'Female', phone: '312-555-0100', emergency_phone: '312-555-0199', postal_code: '60614', instagram: '@pat.smith' },
    withMinors: true, guardianPresent: true, minors: [{ first_name: 'Kid', last_name: 'Smith', birthdate: KID_BIRTHDATE }],
  });
  pat = get(`SELECT * FROM customers WHERE email = 'pat@example.com' AND is_minor = 0`);
  kid = get(`SELECT * FROM customers WHERE guardian_id = ? AND is_minor = 1`, pat.id);
});

test('the lookup says what is on file, without the details themselves', () => {
  const [m] = lookupReturning('PAT@example.com', 'smith');
  assert.equal(m.customer.first_name, 'Pat');
  for (const f of ['phone', 'emergency_phone', 'birthdate', 'gender', 'postal_code', 'country', 'state', 'instagram']) {
    assert.equal(m.customer[f], undefined, f);
  }
  assert.deepEqual(m.customer.onFile, { phone: '0100', emergency_phone: '0199', birthdate: true, gender: true, postal_code: true, instagram: true });
  assert.deepEqual(m.minors, [{ id: kid.id, first_name: 'Kid', last_name: 'S.' }]);
  assert.equal(m.stats, undefined);
  assert.equal(m.lastVisit, undefined);
  const everything = JSON.stringify(m);
  for (const secret of ['555', '60614', 'pat.smith', BIRTHDATE, KID_BIRTHDATE, 'Female']) assert.ok(!everything.includes(secret), secret);
});

test('blank fields keep what is on file, and the signed record still has it all', async () => {
  const [m] = lookupReturning('pat@example.com', 'Smith');
  await sign({
    answers: BLANK, checkinToken: signToken({ cid: pat.id }, 600),
    // Saved kids come back as the lookup showed them: first name and last initial.
    withMinors: true, guardianPresent: true, minors: [m.minors[0]],
  });
  const now = get('SELECT * FROM customers WHERE id = ?', pat.id);
  for (const f of ['phone', 'emergency_phone', 'birthdate', 'gender', 'postal_code', 'instagram']) assert.equal(now[f], pat[f], f);
  const sig = lastSignature();
  assert.equal(sig.returning_checkin, 1);
  assert.equal(answer(sig, 'phone'), '312-555-0100');
  assert.equal(answer(sig, 'birthday'), BIRTHDATE);
  assert.equal(answer(sig, 'gender'), 'Female');
  assert.equal(answer(sig, 'instagram'), '@pat.smith');
  assert.deepEqual(JSON.parse(sig.minors), [{ id: kid.id, first_name: 'Kid', last_name: 'Smith', birthdate: KID_BIRTHDATE }]);
  assert.equal(get('SELECT last_name FROM customers WHERE id = ?', kid.id).last_name, 'Smith');
});

test('a typed value replaces what is on file', async () => {
  await sign({ answers: { ...BLANK, phone: '312-555-0123' }, checkinToken: signToken({ cid: pat.id }, 600) });
  assert.equal(get('SELECT phone FROM customers WHERE id = ?', pat.id).phone, '312-555-0123');
  assert.equal(get('SELECT birthdate FROM customers WHERE id = ?', pat.id).birthdate, BIRTHDATE);
});

test('opting out of social media leaves the saved Instagram handle off the waiver', async () => {
  await sign({ answers: { ...BLANK, social_opt_out: true }, checkinToken: signToken({ cid: pat.id }, 600) });
  assert.equal(answer(lastSignature(), 'instagram'), undefined);
});

test('nothing is filled in without a valid check-in for that person', async () => {
  await assert.rejects(sign({ answers: BLANK }), /birthdate/);
  // A token for Pat, used by someone signing under another last name.
  await assert.rejects(sign({
    signer: { first_name: 'Sam', last_name: 'Jones', email: 'sam@example.com' }, answers: BLANK, checkinToken: signToken({ cid: pat.id }, 600),
  }), /birthdate/);
  // Someone else's kid id is not attached to a different guardian with the saved details.
  await sign({
    signer: { first_name: 'Sam', last_name: 'Jones', email: 'sam@example.com' },
    answers: { birthday: BIRTHDATE, gender: 'Male', phone: '312-555-0142' },
    withMinors: true, guardianPresent: true, minors: [{ id: kid.id, first_name: 'Max', last_name: 'Jones' }],
  });
  assert.deepEqual(JSON.parse(lastSignature().minors).map((x) => [x.first_name, x.last_name, x.birthdate]), [['Max', 'Jones', null]]);
});
