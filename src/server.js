import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { config, isHttps } from './config.js';
import { seed } from './seed.js';
import { pruneSessions } from './auth.js';
import { publicApi } from './routes/public.js';
import { adminApi } from './routes/admin.js';
import { hooks } from './routes/hooks.js';
import { marketingPublic } from './routes/marketing.js';
import { socialPublic } from './routes/social.js';
import { discordHook } from './routes/discord.js';
import { brandPublic } from './routes/brand.js';
import { tipPublic } from './routes/tip.js';
import { legalPage } from './routes/legal.js';
import { startMarketing } from './services/marketing.js';
import { startQueueReport } from './services/queue.js';
import { startBookingSync } from './services/bookings.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pub = path.join(root, 'public');

seed();
pruneSessions();
setInterval(pruneSessions, 6 * 3600e3).unref();
startBookingSync();
startMarketing();
startQueueReport();

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.trustProxy);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; object-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'");
  if (isHttps) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  next();
});

// Customer CSV imports can be several MB; everything else stays small.
// Discord signs the exact bytes it sends, so this route reads the raw body (before express.json).
app.post('/hooks/discord', express.raw({ type: '*/*', limit: '1mb' }), discordHook);
app.use('/api/admin/import', express.json({ limit: '40mb' }));
app.use(express.json({ limit: '7mb' }));

app.get('/healthz', (req, res) => res.json({ ok: true }));

app.use('/api/public', publicApi);
app.use('/api/admin', adminApi);
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
app.use(hooks);
// Marketing emails: open/click tracking (/m/...) and unsubscribe (/u/<token>).
app.use(marketingPublic);
// Photo links Instagram/Facebook download team photos from when posting (signed, short-lived).
app.use(socialPublic);
// Tab / home-screen icons and the app manifest.
app.use(brandPublic);
// Game masters' tip pages (/tip/<token>).
app.use(tipPublic);

// Uploaded room images and logo are public; signed PDFs are not (served through the admin API).
app.use('/uploads', express.static(path.join(config.dataDir, 'uploads'), { maxAge: '7d', index: false }));
app.get('/vendor/signature_pad.js', (req, res) => res.sendFile(path.join(root, 'node_modules/signature_pad/dist/signature_pad.umd.min.js')));

// Waiver page: "/" (in-store kiosk, today's games), "/live" (kiosk showing the games around now),
// "/date" (sign ahead, choose a date) and
// "/b/<token>" (a booking's own link: room, date and time already chosen).
app.get(['/', '/live', '/date', '/b/:token'], (req, res) => res.sendFile(path.join(pub, 'waiver.html')));
app.get('/leaderboard', (req, res) => res.sendFile(path.join(pub, 'leaderboard.html')));
app.get('/g/:token', (req, res) => res.sendFile(path.join(pub, 'game.html')));
app.get('/gm/:token', (req, res) => res.sendFile(path.join(pub, 'gm.html')));
app.get('/r/:token', (req, res) => res.sendFile(path.join(pub, 'rate.html')));
app.get('/privacy', legalPage('privacy.html'));
app.get('/terms', legalPage('terms.html'));
app.get(['/admin', '/admin/'], (req, res) => res.sendFile(path.join(pub, 'admin', 'index.html')));
app.get('/admin/flyer', (req, res) => res.sendFile(path.join(pub, 'admin', 'flyer.html')));
// maxAge 0 + ETag: browsers re-check scripts/styles on each load, so updates show up right away.
app.use(express.static(pub, { index: false, maxAge: 0 }));

app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'That upload is too large.' });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request.' });
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Something went wrong. Please try again.' : err.message, field: err.field });
});

app.listen(config.port, () => {
  console.log(`Waiver system running at ${config.baseUrl}  (admin: ${config.baseUrl}/admin)`);
});
