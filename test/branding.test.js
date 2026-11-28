// Personalization: tab/app icons, the web app manifest, and one email look for every email.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'waiver-brand-'));
process.env.ADMIN_USERNAME = 'owner';
process.env.ADMIN_PASSWORD = 'test-password-123';
process.env.BASE_URL = 'https://waiver.example.com';

const express = (await import('express')).default;
const sharp = (await import('sharp')).default;
const { seed } = await import('../src/seed.js');
const { saveSettings, getSettings } = await import('../src/settings.js');
const { adminApi } = await import('../src/routes/admin.js');
const { brandPublic } = await import('../src/routes/brand.js');
const { buildResultsEmail } = await import('../src/services/results.js');
const { renderEmail, createCampaign, readCampaign } = await import('../src/services/marketing.js');
const { wrapEmail, emailTheme, textOn } = await import('../src/lib/email-layout.js');

let server, base, cookie = '';
before(async () => {
  seed();
  const app = express();
  app.use(express.json({ limit: '7mb' }));
  app.use('/api/admin', adminApi);
  app.use(brandPublic);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'owner', password: 'test-password-123' }) });
  cookie = r.headers.get('set-cookie').split(';')[0];
});
after(() => server.close());

const call = async (method, url, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
  const ct = r.headers.get('content-type') || '';
  return { status: r.status, ct, data: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
};

test('tab and home-screen icons in each mode, and the app manifest', async () => {
  for (const [url, size] of [['/favicon.png', 64], ['/favicon.ico', 64], ['/apple-touch-icon.png', 180], ['/icon-512.png', 512]]) {
    const r = await call('GET', url);
    assert.equal(r.status, 200, url);
    assert.equal(r.ct, 'image/png');
    assert.equal((await sharp(r.data).metadata()).width, size, url);
  }
  const letter = (await call('GET', '/favicon.png')).data;
  // An uploaded icon replaces the letter.
  const png = await sharp({ create: { width: 300, height: 300, channels: 3, background: '#ff6600' } }).png().toBuffer();
  assert.equal((await call('POST', '/api/admin/settings/icon', { dataUrl: `data:image/png;base64,${png.toString('base64')}` })).status, 200);
  assert.equal(getSettings().branding.iconMode, 'upload');
  const uploaded = (await call('GET', '/favicon.png')).data;
  assert.notDeepEqual(uploaded, letter);
  const { dominant } = await sharp(uploaded).stats();
  assert.ok(dominant.r > 200 && dominant.g < 150);
  // Back to a letter, in a chosen colour.
  assert.equal((await call('PUT', '/api/admin/settings', { branding: { iconMode: 'letter', iconLetter: 'qe', iconBg: '#0a7d4f' } })).status, 200);
  assert.equal(getSettings().branding.iconLetter, 'qe');
  const m = await call('GET', '/manifest.webmanifest');
  assert.match(m.ct, /manifest\+json/);
  const manifest = m.data;
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.icons.length, 2);
  assert.equal(manifest.name, getSettings().business.name);
});

test('every email uses the same look: header, buttons, font, footer', () => {
  saveSettings({ branding: { emailHeader: '#123456', emailAccent: '#ff8800', emailFont: 'classic', emailRounded: false, emailFooter: '{business} · Springfield' } });
  const t = emailTheme();
  assert.equal(t.header, '#123456');
  assert.equal(t.headerText, '#ffffff'); // readable on a dark header
  assert.equal(t.accentText, '#1d1d1f'); // dark text on a light orange button
  assert.equal(textOn('#ffffff'), '#1d1d1f');
  assert.equal(textOn('#6a3dc8'), '#ffffff'); // white on the brand purple

  const results = buildResultsEmail({ team_name: 'The Lockpicks', room_name: 'Haunted Mansion', date: '2026-11-27', time: '19:00', escaped: 1, escape_seconds: 2892, clues: 0 },
    [], { firstName: 'Alex' }, getSettings(), { gameUrl: 'https://waiver.example.com/g/x' });
  assert.match(results.html, /background:#123456/);
  assert.match(results.html, /Georgia/);
  assert.match(results.html, /border-radius:0px/);
  assert.match(results.html, /My Escape Room · Springfield/);

  saveSettings({ results: { bookUrl: 'https://book.example.com' } }); // the sample campaign's "Book now" button needs a booking link
  const c = readCampaign(createCampaign('campaign'));
  const mkt = renderEmail(c, { recipient: { first_name: 'Alex' }, token: 'tok_abcdefghijklmn' });
  assert.match(mkt.html, /background:#123456/);
  assert.match(mkt.html, /background:#ff8800/);   // the button
  assert.match(mkt.html, /Unsubscribe/);           // marketing footer still there
  assert.match(mkt.html, /\/m\/o\/tok_abcdefghijklmn\.gif/);

  // Unset colours fall back to the older settings, so nothing changes until someone picks.
  saveSettings({ branding: { emailHeader: null, emailAccent: null } });
  assert.equal(emailTheme().header, getSettings().overlay.barColor || getSettings().colors.bar);
  assert.match(wrapEmail({ content: '<p>Hi</p>' }), /<p>Hi<\/p>/);
});

test('the Personalization preview shows unsaved changes; bad values are refused', async () => {
  const r = await call('POST', '/api/admin/settings/email-preview', { branding: { emailHeader: '#aa0000', emailFont: 'mono' }, business: { name: 'Preview Co' } });
  assert.equal(r.status, 200);
  assert.match(r.data.html, /background:#aa0000/);
  assert.match(r.data.html, /Courier/);
  assert.match(r.data.html, /Preview Co/);
  assert.match(r.data.html, /data:image\/svg\+xml/); // a placeholder team photo
  assert.notEqual(getSettings().branding.emailHeader, '#aa0000'); // not saved
  assert.equal((await call('PUT', '/api/admin/settings', { branding: { emailHeader: 'red' } })).status, 400);
  assert.equal((await call('PUT', '/api/admin/settings', { colors: { bar: 'javascript:1' } })).status, 400);
  assert.equal((await call('PUT', '/api/admin/settings', { branding: { iconMode: 'gif' } })).status, 400);
});
