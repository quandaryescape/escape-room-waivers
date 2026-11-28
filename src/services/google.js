// Google Photos Picker API: staff pick photos from the business Google Photos account (where the
// phones' photos sync) and they're copied into a game.
//
// Since March 2025 apps can't read a whole Google Photos library, so the flow is:
//   1. Connect once (OAuth, scope photospicker.mediaitems.readonly) -> refresh token kept encrypted.
//   2. For each pick: create a session -> open its pickerUri in a new window -> poll until the user
//      is done (mediaItemsSet) -> list the picked items -> download each -> delete the session.

import { config } from '../config.js';
import { getSettings, saveSettings } from '../settings.js';
import { encryptSecret, decryptSecret, signToken, verifyToken } from '../lib/security.js';

const SCOPE = 'https://www.googleapis.com/auth/photospicker.mediaitems.readonly';
const PICKER = 'https://photospicker.googleapis.com/v1';
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

export const redirectUri = () => `${config.baseUrl}/api/admin/google/callback`;

export function googleStatus() {
  const g = getSettings().google;
  return {
    clientId: g.clientId,
    secretSet: Boolean(g.clientSecretEnc),
    connected: Boolean(g.refreshTokenEnc),
    accountEmail: g.accountEmail,
    connectedAt: g.connectedAt,
    redirectUri: redirectUri(),
    origin: config.baseUrl,
  };
}

export function saveCredentials({ clientId, clientSecret }) {
  const g = getSettings().google;
  const id = String(clientId || '').trim();
  if (id && !/\.apps\.googleusercontent\.com$/.test(id)) throw bad('The Client ID should end in .apps.googleusercontent.com');
  const patch = { clientId: id };
  if (clientSecret && String(clientSecret).trim()) patch.clientSecretEnc = encryptSecret(String(clientSecret).trim());
  // A different OAuth client means the old connection no longer works.
  if (id !== g.clientId) Object.assign(patch, { refreshTokenEnc: '', accountEmail: '', connectedAt: null });
  saveSettings({ google: patch });
}

export function disconnect() {
  saveSettings({ google: { refreshTokenEnc: '', accountEmail: '', connectedAt: null } });
  cached = null;
}

export function authUrl(adminId) {
  const g = getSettings().google;
  if (!g.clientId || !g.clientSecretEnc) throw bad('Add the Google Client ID and secret first.');
  const params = new URLSearchParams({
    client_id: g.clientId,
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: `${SCOPE} openid email`,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state: signToken({ a: adminId, p: 'google' }, 600),
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

async function tokenRequest(body) {
  const g = getSettings().google;
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: g.clientId, client_secret: decryptSecret(g.clientSecretEnc), ...body }),
    signal: AbortSignal.timeout(20_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw bad(`Google said: ${data.error_description || data.error || res.status}`);
  return data;
}

export async function handleCallback({ code, state, error }) {
  if (error) throw bad(`Google sign-in was cancelled (${error}).`);
  const s = verifyToken(state);
  if (s?.p !== 'google') throw bad('That sign-in link expired. Try Connect again.');
  const data = await tokenRequest({ code, grant_type: 'authorization_code', redirect_uri: redirectUri() });
  if (!data.refresh_token) throw bad('Google did not return a long-term token. Remove this app\'s access in your Google Account (Security → Third-party access) and connect again.');
  let email = '';
  try { email = JSON.parse(Buffer.from(String(data.id_token).split('.')[1], 'base64url').toString()).email || ''; } catch { /* optional */ }
  saveSettings({ google: { refreshTokenEnc: encryptSecret(data.refresh_token), accountEmail: email, connectedAt: new Date().toISOString() } });
  cached = { token: data.access_token, exp: Date.now() + (data.expires_in - 60) * 1000 };
  return email;
}

let cached = null;
async function accessToken() {
  if (cached && cached.exp > Date.now()) return cached.token;
  const refresh = decryptSecret(getSettings().google.refreshTokenEnc);
  if (!refresh) throw bad('Google Photos is not connected. Connect it under Setup → Photos.');
  try {
    const data = await tokenRequest({ refresh_token: refresh, grant_type: 'refresh_token' });
    cached = { token: data.access_token, exp: Date.now() + (data.expires_in - 60) * 1000 };
    return cached.token;
  } catch (err) {
    if (/invalid_grant/i.test(err.message)) {
      disconnect();
      throw bad('The Google Photos connection expired or was removed. Connect it again under Setup → Photos.');
    }
    throw err;
  }
}

async function picker(method, path, body) {
  const res = await fetch(`${PICKER}${path}`, {
    method,
    headers: { Authorization: `Bearer ${await accessToken()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  if (method === 'DELETE' && res.ok) return {};
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.error?.message || res.statusText;
    if (data.error?.status === 'FAILED_PRECONDITION') throw bad('That Google account has no Google Photos library.');
    throw bad(`Google Photos: ${msg}`);
  }
  return data;
}

// Polling interval/timeout come back as "5s" style durations.
const seconds = (d, fallback) => (Number.parseFloat(String(d || '').replace('s', '')) || fallback);

export async function createSession() {
  const s = await picker('POST', '/sessions', {});
  return { id: s.id, pickerUri: `${s.pickerUri.replace(/\/$/, '')}/autoclose`, pollSeconds: Math.min(10, Math.max(2, seconds(s.pollingConfig?.pollInterval, 3))) };
}

export async function sessionStatus(id) {
  const s = await picker('GET', `/sessions/${encodeURIComponent(id)}`);
  return { done: Boolean(s.mediaItemsSet), pollSeconds: Math.min(10, Math.max(2, seconds(s.pollingConfig?.pollInterval, 3))), expired: s.expireTime ? Date.parse(s.expireTime) < Date.now() : false };
}

export async function pickedItems(id) {
  const items = [];
  let pageToken = '';
  do {
    const q = new URLSearchParams({ sessionId: id, pageSize: '100', ...(pageToken ? { pageToken } : {}) });
    const page = await picker('GET', `/mediaItems?${q}`);
    items.push(...(page.mediaItems || []));
    pageToken = page.nextPageToken || '';
  } while (pageToken && items.length < 200);
  return items.filter((i) => i.type === 'PHOTO' || /^image\//.test(i.mediaFile?.mimeType || ''));
}

// Downloads a picked photo at up to 2400px (Google converts HEIC to JPEG for us).
export async function downloadItem(item) {
  const res = await fetch(`${item.mediaFile.baseUrl}=w2400-h2400`, { headers: { Authorization: `Bearer ${await accessToken()}` }, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw bad(`Couldn't download ${item.mediaFile.filename || 'a photo'} from Google Photos (${res.status}).`);
  return Buffer.from(await res.arrayBuffer());
}

export async function deleteSession(id) {
  await picker('DELETE', `/sessions/${encodeURIComponent(id)}`).catch(() => {});
}
