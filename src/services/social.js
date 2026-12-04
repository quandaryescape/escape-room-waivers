// Posting team photos to Instagram (business/creator account) and a Facebook Page, through Meta's
// Graph API. Connect once in Setup → Social (Facebook login, choose the Page; the Page's linked
// Instagram account is used). Then a game's shared photos can be posted with a caption, tagging the
// players who gave their Instagram handle on the waiver.
//
// Privacy: nothing is posted if anyone in the group (or a minor's guardian) asked not to be posted
// on social media. Minors are never tagged.

import { all, get, run, nowIso } from '../db.js';
import { config } from '../config.js';
import { getSettings, saveSettings, getValue, setValue } from '../settings.js';
import { encryptSecret, decryptSecret, signToken, verifyToken } from '../lib/security.js';
import { emailFile, photoAbs } from '../lib/photos.js';
import { GAME_LIST_SQL } from './games.js';

export const GRAPH_VERSION = 'v25.0';
const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;
export const SCOPES = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'instagram_basic', 'instagram_content_publish', 'business_management'];
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

// "@Pat.Smith", "instagram.com/pat.smith/", " pat.smith " -> "pat.smith"; anything else -> ''.
export function normalizeHandle(v) {
  let s = String(v ?? '').trim();
  s = s.replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/[/?#].*$/, '').replace(/^@+/, '').trim();
  if (!/^[A-Za-z0-9._]{1,30}$/.test(s) || /^\.|\.$|\.\./.test(s)) return '';
  return s.toLowerCase();
}

export function socialSummary(s = getSettings().social) {
  const connected = Boolean(s.pageTokenEnc && s.pageId);
  return {
    connected,
    pageName: s.pageName,
    igUsername: s.igUsername,
    autoPost: connected && Boolean(s.autoPost),
    instagram: connected && Boolean(s.postInstagram && s.igUserId),
    facebook: connected && Boolean(s.postFacebook),
  };
}

// ---------- Graph API ----------

function friendlyMetaError(e = {}) {
  const m = String(e.message || '');
  if (e.code === 190) return 'The Facebook connection has expired or was revoked. Reconnect under Setup → Social.';
  if ([10, 200, 3].includes(e.code) || /permission/i.test(m)) return `Meta didn't allow it: ${m.slice(0, 160)} (Reconnect under Setup → Social and approve every permission it asks for.)`;
  if ([4, 17, 32, 613].includes(e.code) || /limit/i.test(m)) return 'Meta says too many posts or requests right now. Try again later.';
  if (e.code === 9004 || /media download|fetch|download/i.test(m)) return 'Instagram couldn\'t download the photo from this server. Check the site is reachable on the internet.';
  return m.slice(0, 240) || 'Meta returned an error.';
}

export async function graph(path, { method = 'GET', params = {}, token } = {}) {
  if (config.testMode) throw bad('Test system: nothing is posted to Instagram or Facebook.');
  const url = new URL(path.startsWith('http') ? path : `${GRAPH}/${path.replace(/^\//, '')}`);
  const body = new URLSearchParams();
  const target = method === 'GET' ? url.searchParams : body;
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    target.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  }
  if (token) target.set('access_token', token);
  const res = await fetch(url, { method, body: method === 'GET' ? undefined : body, signal: AbortSignal.timeout(45_000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw Object.assign(new Error(friendlyMetaError(data.error)), { status: 400, meta: data.error || { status: res.status } });
  return data;
}

// ---------- connecting ----------

export const redirectUri = () => `${config.baseUrl.replace(/\/$/, '')}/api/admin/social/callback`;

export function saveCredentials({ appId, appSecret, configId }) {
  const patch = {};
  if (appId !== undefined) {
    if (appId && !/^\d{6,25}$/.test(String(appId).trim())) throw bad('The App ID is the long number at the top of your Meta app dashboard.');
    patch.appId = String(appId).trim();
  }
  if (appSecret) {
    if (!/^[0-9a-f]{32}$/i.test(String(appSecret).trim())) throw bad('The App Secret is a 32-character code under App settings → Basic.');
    patch.appSecretEnc = encryptSecret(String(appSecret).trim());
  }
  if (configId !== undefined) {
    if (configId && !/^\d{6,25}$/.test(String(configId).trim())) throw bad('The Configuration ID is a long number (Facebook Login for Business → Configurations).');
    patch.configId = String(configId).trim();
  }
  saveSettings({ social: patch });
}

export function authUrl(adminId) {
  const s = getSettings().social;
  if (!s.appId || !s.appSecretEnc) throw bad('Save the App ID and App Secret first.');
  const u = new URL(`https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`);
  u.searchParams.set('client_id', s.appId);
  u.searchParams.set('redirect_uri', redirectUri());
  u.searchParams.set('state', signToken({ k: 'social', a: adminId }, 900));
  u.searchParams.set('response_type', 'code');
  if (s.configId) u.searchParams.set('config_id', s.configId);
  else u.searchParams.set('scope', SCOPES.join(','));
  return u.toString();
}

// Facebook sends the browser back here with ?code=. Swap it for a long-lived token, then list the
// Pages it can manage (each Page's own token doesn't expire).
export async function handleCallback(q) {
  if (q.error) throw bad(q.error_description || 'Facebook login was cancelled.');
  const st = verifyToken(q.state);
  if (!st || st.k !== 'social') throw bad('That login link expired. Press Connect again.');
  const s = getSettings().social;
  const secret = decryptSecret(s.appSecretEnc);
  const short = await graph('oauth/access_token', { params: { client_id: s.appId, client_secret: secret, redirect_uri: redirectUri(), code: q.code } });
  const long = await graph('oauth/access_token', {
    params: { grant_type: 'fb_exchange_token', client_id: s.appId, client_secret: secret, fb_exchange_token: short.access_token },
  });
  const pages = await graph('me/accounts', { params: { fields: 'id,name,access_token,instagram_business_account{id,username}', limit: 100 }, token: long.access_token });
  const list = (pages.data || []).filter((p) => p.access_token).map((p) => ({
    id: String(p.id), name: p.name, tokenEnc: encryptSecret(p.access_token),
    igUserId: p.instagram_business_account?.id ? String(p.instagram_business_account.id) : '',
    igUsername: p.instagram_business_account?.username || '',
  }));
  if (!list.length) throw bad('Facebook didn\'t give access to any Pages. Connect again and, when asked, tick your business Page and its Instagram account.');
  setValue('social_pages_pending', { at: Date.now(), list });
  if (list.length === 1) choosePage(list[0].id);
  return { pages: list.length };
}

export function pendingPages() {
  const v = getValue('social_pages_pending');
  if (!v || Date.now() - v.at > 30 * 60e3) return [];
  return v.list.map(({ tokenEnc, ...p }) => p);
}

export function choosePage(pageId) {
  const v = getValue('social_pages_pending');
  const p = v?.list?.find((x) => x.id === String(pageId));
  if (!p) throw bad('Press Connect again, then choose the Page.');
  saveSettings({ social: { pageId: p.id, pageName: p.name, pageTokenEnc: p.tokenEnc, igUserId: p.igUserId, igUsername: p.igUsername, connectedAt: nowIso() } });
  setValue('social_pages_pending', null);
}

export function disconnect() {
  saveSettings({ social: { pageId: '', pageName: '', pageTokenEnc: '', igUserId: '', igUsername: '', connectedAt: null, autoPost: false } });
  setValue('social_pages_pending', null);
}

// ---------- what gets posted ----------

const OPT_OUT_SQL = `SELECT 1 FROM game_players gp JOIN customers c ON c.id = gp.customer_id
  LEFT JOIN customers gu ON gu.id = c.guardian_id
  WHERE gp.game_id = ? AND (c.social_opt_out = 1 OR (c.is_minor = 1 AND gu.social_opt_out = 1)) LIMIT 1`;

// Someone in the group (or the parent of a minor in it) ticked "Please don't post photos of me on
// social media": the whole group's photos stay off Instagram and Facebook.
export const groupOptedOut = (gameId) => Boolean(get(OPT_OUT_SQL, gameId));

export function taggedHandles(gameId) {
  const rows = all(`SELECT c.instagram FROM game_players gp JOIN customers c ON c.id = gp.customer_id
    WHERE gp.game_id = ? AND c.is_minor = 0 AND c.social_opt_out = 0 AND c.instagram IS NOT NULL AND c.instagram <> ''
    ORDER BY gp.added_at`, gameId);
  return [...new Set(rows.map((r) => normalizeHandle(r.instagram)).filter(Boolean))].slice(0, 20); // Instagram allows 20 tags
}

const mmss = (s) => (s === null || s === undefined ? '' : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);

export function buildCaption(game, handles, platform, s = getSettings().social) {
  let tpl = game.escaped === 1 ? s.captionEscaped : s.captionFailed;
  if (game.escape_seconds === null || game.escape_seconds === undefined) tpl = tpl.replace(/\s*in \{time\}/g, '');
  const vars = {
    team: game.team_name || 'This team',
    room: game.room_name || 'our room',
    time: mmss(game.escape_seconds),
    clues: String(game.clues ?? 0),
    players: String(game.players ?? ''),
    business: getSettings().business.name,
    roomtag: String(game.room_name || '').replace(/[^A-Za-z0-9]/g, '').toLowerCase(),
    tags: platform === 'instagram' ? handles.map((h) => `@${h}`).join(' ') : '',
  };
  return tpl.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m))
    .replace(/[ \t]+\n/g, '\n').replace(/#(\s|$)/g, '$1').replace(/\n{3,}/g, '\n\n').trim().slice(0, 2200);
}

// Why this game can't be posted (or null if it can).
export function blockedReason(game, { manual = false } = {}) {
  const s = getSettings().social;
  if (!socialSummary(s).connected) return 'Instagram/Facebook isn\'t connected (Setup → Social).';
  if (!s.postInstagram && !s.postFacebook) return 'Posting to Instagram and Facebook are both switched off (Setup → Social).';
  if (groupOptedOut(game.id)) return 'Someone in this group asked not to be posted on social media.';
  if (game.status !== 'completed') return 'Complete the game first.';
  if (!manual && s.onlyEscaped && game.escaped !== 1) return 'Only escapes are posted automatically.';
  if (!get('SELECT 1 FROM photos WHERE game_id = ? AND selected = 1', game.id)) return 'There are no shared photos (tick "Share" on at least one photo).';
  return null;
}

// Public, short-lived link to one photo (with its border), for Meta's servers to download.
export const publicPhotoUrl = (photoId) => `${config.baseUrl.replace(/\/$/, '')}/social-photo/${signToken({ p: photoId }, 3 * 3600)}.jpg`;

export async function photoFileForToken(token) {
  const d = verifyToken(token);
  if (!d?.p) return null;
  const photo = get('SELECT * FROM photos WHERE id = ?', d.p);
  if (!photo) return null;
  const game = get(`${GAME_LIST_SQL} WHERE g.id = ?`, photo.game_id);
  return photoAbs(await emailFile(photo, game));
}

// ---------- posting ----------

async function waitReady(id, token) {
  for (let i = 0; i < 15; i++) {
    const st = await graph(id, { params: { fields: 'status_code' }, token });
    if (!st.status_code || st.status_code === 'FINISHED') return;
    if (st.status_code === 'ERROR' || st.status_code === 'EXPIRED') throw bad('Instagram couldn\'t process the photo.');
    await new Promise((r) => setTimeout(r, Number(process.env.SOCIAL_POLL_MS || 2000)));
  }
  throw bad('Instagram took too long to process the photo. Try again.');
}

async function postInstagram(game, photos, handles, s, token) {
  const ig = s.igUserId;
  const caption = buildCaption(game, handles, 'instagram', s);
  // Tags sit along the lower part of the photo (Instagram needs a spot for each).
  const userTags = handles.map((username, i) => ({ username, x: Math.round(((i + 1) / (handles.length + 1)) * 100) / 100, y: 0.88 }));
  const create = async (params) => {
    try {
      return await graph(`${ig}/media`, { method: 'POST', params, token });
    } catch (err) {
      if (!params.user_tags) throw err;
      // A tag Instagram won't accept (e.g. a misspelled handle) shouldn't stop the post.
      const { user_tags: dropped, ...rest } = params;
      const r = await graph(`${ig}/media`, { method: 'POST', params: rest, token });
      r.tagsDropped = true;
      return r;
    }
  };
  let container, tagsDropped = false;
  if (photos.length === 1) {
    container = await create({ image_url: publicPhotoUrl(photos[0].id), caption, user_tags: userTags.length ? userTags : undefined });
    tagsDropped = Boolean(container.tagsDropped);
  } else {
    const children = [];
    for (const [i, p] of photos.entries()) {
      const c = await create({ image_url: publicPhotoUrl(p.id), is_carousel_item: true, user_tags: i === 0 && userTags.length ? userTags : undefined });
      if (c.tagsDropped) tagsDropped = true;
      await waitReady(c.id, token);
      children.push(c.id);
    }
    container = await graph(`${ig}/media`, { method: 'POST', params: { media_type: 'CAROUSEL', children: children.join(','), caption }, token });
  }
  await waitReady(container.id, token);
  const pub = await graph(`${ig}/media_publish`, { method: 'POST', params: { creation_id: container.id }, token });
  const link = await graph(pub.id, { params: { fields: 'permalink' }, token }).catch(() => ({}));
  return { id: pub.id, url: link.permalink || null, tagsDropped };
}

async function postFacebook(game, photos, s, token) {
  const message = buildCaption(game, [], 'facebook', s);
  if (photos.length === 1) {
    const r = await graph(`${s.pageId}/photos`, { method: 'POST', params: { url: publicPhotoUrl(photos[0].id), caption: message, published: true }, token });
    const id = r.post_id || r.id;
    return { id, url: `https://www.facebook.com/${id}` };
  }
  const params = { message };
  for (const [i, p] of photos.entries()) {
    const r = await graph(`${s.pageId}/photos`, { method: 'POST', params: { url: publicPhotoUrl(p.id), published: false }, token });
    params[`attached_media[${i}]`] = { media_fbid: r.id };
  }
  const post = await graph(`${s.pageId}/feed`, { method: 'POST', params, token });
  return { id: post.id, url: `https://www.facebook.com/${post.id}` };
}

const posting = new Set();

// auto: called when a game is completed (skips quietly, recording why). force: post again.
export async function postGame(gameId, { auto = false, force = false } = {}) {
  const s = getSettings().social;
  const game = get(`${GAME_LIST_SQL} WHERE g.id = ?`, gameId);
  if (!game) throw bad('Game not found.', 404);
  if (game.social_posted_at && !force) {
    if (auto) return null;
    throw bad('This game was already posted.');
  }
  const reason = blockedReason(game, { manual: !auto });
  if (reason) {
    if (!auto) throw bad(reason);
    run('UPDATE games SET social_post_info = ? WHERE id = ?', JSON.stringify({ at: nowIso(), auto, skipped: reason }), gameId);
    return null;
  }
  if (posting.has(gameId)) throw bad('Already posting this game. Give it a minute.');
  posting.add(gameId);
  try {
    const max = Math.min(10, Math.max(1, Number(s.maxPhotos) || 4));
    const photos = all('SELECT * FROM photos WHERE game_id = ? AND selected = 1 ORDER BY sort, id LIMIT ?', gameId, max);
    const handles = s.tagPlayers ? taggedHandles(gameId) : [];
    const token = decryptSecret(s.pageTokenEnc);
    const info = { at: nowIso(), auto, photos: photos.length, tagged: handles };
    if (s.postInstagram && s.igUserId) info.instagram = await postInstagram(game, photos, handles, s, token).catch((e) => ({ error: e.message }));
    if (s.postFacebook) info.facebook = await postFacebook(game, photos, s, token).catch((e) => ({ error: e.message }));
    const ok = [info.instagram, info.facebook].some((r) => r && !r.error);
    run('UPDATE games SET social_posted_at = ?, social_post_info = ? WHERE id = ?', ok ? nowIso() : game.social_posted_at, JSON.stringify(info), gameId);
    if (!ok && !auto) throw bad([info.instagram?.error, info.facebook?.error].filter(Boolean).join(' / ') || 'Nothing was posted.');
    return info;
  } finally {
    posting.delete(gameId);
  }
}

// For the game page / queue.
export function gameSocial(game) {
  const sum = socialSummary();
  let info = null;
  try { info = game.social_post_info ? JSON.parse(game.social_post_info) : null; } catch { /* ignore */ }
  const handles = taggedHandles(game.id);
  return {
    ...sum,
    postedAt: game.social_posted_at,
    info,
    handles,
    optedOut: groupOptedOut(game.id),
    blocked: sum.connected ? blockedReason(game, { manual: true }) : null,
    caption: sum.connected ? buildCaption({ ...game, players: game.players }, handles, 'instagram') : null,
  };
}
