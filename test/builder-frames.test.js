// Email builder blocks, and a different photo frame per room.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'waiver-bf-'));
process.env.ADMIN_PASSWORD = 'test-password-123';
process.env.BASE_URL = 'https://waiver.example.com';

const sharp = (await import('sharp')).default;
const { seed } = await import('../src/seed.js');
const { get, run } = await import('../src/db.js');
const { saveSettings } = await import('../src/settings.js');
const M = await import('../src/services/marketing.js');
const P = await import('../src/lib/photos.js');
const { saveOriginal } = P;

let rooms;
before(() => {
  seed();
  rooms = [get(`SELECT * FROM rooms WHERE name = 'Haunted Mansion'`), get(`SELECT * FROM rooms WHERE name = 'Mad Lab'`)];
  saveSettings({ business: { address: '123 Main St' }, results: { bookUrl: 'https://book.example.com' } });
});

test('blocks are cleaned: unknown types, bad links and outside images are dropped', () => {
  const b = M.cleanBlocks([
    { type: 'heading', text: 'Hi', size: 'medium', align: 'center' },
    { type: 'script', text: 'nope' },
    { type: 'button', text: 'Go', url: 'javascript:alert(1)' },
    { type: 'button', text: 'Book', url: '{{book_url}}', style: 'outline' },
    { type: 'image', src: 'https://evil.example.com/x.png' },
    { type: 'room', room_id: 99999 },
    { type: 'spacer', size: 'huge' },
  ]);
  assert.deepEqual(b.map((x) => x.type), ['heading', 'button', 'button', 'image', 'room', 'spacer']);
  assert.equal(b[1].url, '');
  assert.equal(b[2].url, '{{book_url}}');
  assert.equal(b[3].src, '');
  assert.equal(b[4].room_id, null);
  assert.equal(b[5].size, 'medium');
  assert.equal(M.cleanBlocks('not a list').length, 0);
});

test('an email built from blocks: heading, text, coupon, room spotlight, buttons, divider', () => {
  run(`UPDATE rooms SET image = 'uploads/lah.jpg' WHERE id = ?`, rooms[0].id);
  const c = M.readCampaign(M.createCampaign('campaign', { template: 'promo' }));
  assert.ok(c.blocks.some((x) => x.type === 'coupon')); // the promo layout
  const blocks = [
    { type: 'heading', text: 'Hey {{first_name}}!', size: 'large', align: 'center' },
    { type: 'text', text: 'Big **news** today.' },
    { type: 'coupon', code: 'ESCAPE20', caption: 'Use at checkout' },
    { type: 'room', room_id: rooms[0].id, text: 'Our creepiest room yet.', button: '' },
    { type: 'divider' },
    { type: 'button', text: 'See all rooms', url: 'https://example.com', align: 'center', style: 'outline' },
    { type: 'spacer', size: 'large' },
  ];
  const r = M.renderEmail({ ...c, blocks }, { recipient: { first_name: 'Pat' }, token: 'tok_abcdefghijklmn' });
  assert.match(r.html, /<h1[^>]*text-align:center[^>]*>Hey Pat!<\/h1>/);
  assert.match(r.html, /<strong>news<\/strong>/);
  assert.match(r.html, /ESCAPE20/);
  assert.match(r.html, /Use at checkout/);
  assert.match(r.html, /https:\/\/waiver\.example\.com\/uploads\/lah\.jpg/); // room photo
  assert.match(r.html, />Book Haunted Mansion</);                                // default room button
  assert.match(r.html, /\/m\/c\/tok_abcdefghijklmn\?u=https%3A%2F%2Fbook\.example\.com/); // tracked
  assert.match(r.html, /border:2px solid/);                                      // outline button
  assert.match(r.html, /height:40px/);                                           // large spacer
  assert.match(r.text, /Use at checkout: ESCAPE20/);
  assert.match(r.text, /See all rooms: https:\/\/example\.com/);
  // An old-style campaign (no blocks) still renders its heading/body/button.
  const legacy = M.renderEmail({ ...c, blocks: '', heading: 'Old heading', body: 'Old body', button_text: 'Old button', button_url: 'https://x.example.com' }, {});
  assert.match(legacy.html, /Old heading/);
  assert.match(legacy.html, /Old button/);
});

test('each room can have its own photo frame', async () => {
  const [lah, lab] = rooms;
  saveSettings({ overlay: { style: 'banner', barColor: '#111111' } });
  run(`UPDATE rooms SET overlay = ? WHERE id = ?`, JSON.stringify({ custom: true, barColor: '#ff0000' }), lab.id);
  run(`UPDATE rooms SET overlay = '' WHERE id = ?`, lah.id);
  assert.equal(P.overlaySettings(lah.id).overlay.barColor, '#111111');
  assert.equal(P.overlaySettings(lab.id).overlay.barColor, '#ff0000');
  assert.equal(P.overlaySettings(lab.id).overlay.style, 'banner'); // the rest stays the default

  const game = (room) => ({ id: 1, room_id: room.id, room_name: room.name, team_name: 'Team', date: '2026-11-27', escaped: 1, escape_seconds: 2800 });
  assert.notEqual(P.overlayKey(game(lah)), P.overlayKey(game(lab))); // separate cached renders per room

  // The border is drawn in the room's colour.
  const buf = await sharp({ create: { width: 1200, height: 900, channels: 3, background: '#88aa88' } }).jpeg().toBuffer();
  const saved = await saveOriginal(1, buf);
  const photo = { id: 1, game_id: 1, file: saved.file, use_border: 1 };
  const px = async (rel) => (await sharp(path.join(process.env.DATA_DIR, rel)).extract({ left: 2, top: 2, width: 1, height: 1 }).raw().toBuffer());
  const labPx = await px(await P.framedFile(photo, game(lab)));
  assert.ok(labPx[0] > 200 && labPx[1] < 60, `lab corner ${[...labPx]}`);
  const lahPx = await px(await P.framedFile(photo, game(lah)));
  assert.ok(lahPx[0] < 60 && lahPx[1] < 60, `lah corner ${[...lahPx]}`);

  // A room set to "no border" sends the photo as it is.
  run(`UPDATE rooms SET overlay = ? WHERE id = ?`, JSON.stringify({ custom: true, style: 'none' }), lab.id);
  assert.equal(await P.emailFile(photo, game(lab)), photo.file);
  assert.notEqual(await P.emailFile(photo, game(lah)), photo.file);
});
