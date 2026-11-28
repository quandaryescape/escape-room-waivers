// Instagram / Facebook routes.
//   socialAdmin  – Setup → Social (mounted in the admin API; admin only)
//   socialPublic – the short-lived photo links Meta downloads the pictures from

import { Router } from 'express';
import { getSettings, saveSettings } from '../settings.js';
import {
  SCOPES, redirectUri, saveCredentials, authUrl, handleCallback, pendingPages, choosePage, disconnect, socialSummary, photoFileForToken,
} from '../services/social.js';

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);

export const socialAdmin = Router();

socialAdmin.get('/', (req, res) => {
  const { appSecretEnc, pageTokenEnc, ...s } = getSettings().social;
  res.json({ settings: { ...s, secretSet: Boolean(appSecretEnc) }, ...socialSummary(), redirectUri: redirectUri(), scopes: SCOPES, pending: pendingPages() });
});

socialAdmin.put('/credentials', (req, res) => {
  saveCredentials({ appId: req.body?.appId, appSecret: req.body?.appSecret, configId: req.body?.configId });
  res.json({ ok: true });
});

socialAdmin.put('/settings', (req, res) => {
  const b = req.body || {};
  const patch = {};
  for (const k of ['autoPost', 'postInstagram', 'postFacebook', 'onlyEscaped', 'tagPlayers']) if (b[k] !== undefined) patch[k] = Boolean(b[k]);
  if (b.maxPhotos !== undefined) patch.maxPhotos = Math.min(10, Math.max(1, Math.round(Number(b.maxPhotos) || 4)));
  for (const k of ['captionEscaped', 'captionFailed']) {
    if (b[k] === undefined) continue;
    const v = String(b[k] ?? '').replace(/\r\n/g, '\n').trim().slice(0, 1500);
    if (!v) throw bad('Captions can\'t be empty.');
    patch[k] = v;
  }
  saveSettings({ social: patch });
  res.json({ ok: true });
});

socialAdmin.get('/connect', (req, res) => {
  try {
    res.redirect(authUrl(req.admin.id));
  } catch (err) {
    res.redirect(`/admin#/setup/social?error=${encodeURIComponent(err.message)}`);
  }
});

socialAdmin.get('/callback', async (req, res) => {
  try {
    const r = await handleCallback(req.query);
    res.redirect(`/admin#/setup/social?${r.pages > 1 ? 'pick=1' : 'connected=1'}`);
  } catch (err) {
    res.redirect(`/admin#/setup/social?error=${encodeURIComponent(err.message)}`);
  }
});

socialAdmin.post('/page', (req, res) => {
  choosePage(str(req.body?.pageId, 40));
  res.json({ ok: true });
});

socialAdmin.post('/disconnect', (req, res) => {
  disconnect();
  res.json({ ok: true });
});

export const socialPublic = Router();

socialPublic.get('/social-photo/:file', async (req, res) => {
  const file = await photoFileForToken(String(req.params.file).replace(/\.jpg$/, '')).catch(() => null);
  if (!file) return res.status(404).send('Not found');
  res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=600', 'X-Robots-Tag': 'noindex' });
  res.sendFile(file);
});
