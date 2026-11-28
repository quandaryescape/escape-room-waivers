// Team photos on disk: originals, bordered versions and thumbnails.
//
//   photos/<gameId>/<name>.jpg            original (auto-rotated, max 2400px)
//   photos/<gameId>/<name>-b-<key>.jpg    with the border/banner for the game's current details
//   photos/<gameId>/<name>-t-<key|o>.jpg  480px thumbnail (bordered or original)
//
// <key> changes whenever anything drawn on the photo changes (team name, result, overlay
// settings, logo), so stale versions are never served; they're re-rendered on demand.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { get } from '../db.js';
import { config } from '../config.js';
import { getSettings } from '../settings.js';
import { fmtDate } from './time.js';

const MAX = 2400;
const abs = (rel) => path.join(config.dataDir, rel);
const FONT = "DejaVu Sans, 'Segoe UI', Arial, Helvetica, sans-serif";
const xml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);

export const photoAbs = abs;

// ---------- saving ----------

export async function saveOriginal(gameId, buf) {
  let out;
  try {
    out = await sharp(buf, { failOn: 'error' })
      .rotate()
      .resize(MAX, MAX, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 88, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
  } catch {
    throw Object.assign(new Error("That file couldn't be read as a photo. Use JPG or PNG (iPhone HEIC photos: share/export them as JPG, or add them from Google Photos)."), { status: 400 });
  }
  const rel = `photos/${gameId}/${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}.jpg`;
  fs.mkdirSync(path.dirname(abs(rel)), { recursive: true });
  fs.writeFileSync(abs(rel), out.data);
  return { file: rel, width: out.info.width, height: out.info.height };
}

export function deletePhotoFiles(photo) {
  const dir = path.dirname(abs(photo.file));
  const base = path.basename(photo.file, '.jpg');
  if (!fs.existsSync(dir)) return;
  for (const f of fs.readdirSync(dir)) if (f === `${base}.jpg` || f.startsWith(`${base}-`)) fs.rmSync(path.join(dir, f), { force: true });
}

// ---------- what gets drawn ----------

const mmss = (s) => (s === null || s === undefined ? '' : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);

// game: needs team_name, room_name, date, escaped, escape_seconds
export function overlayData(game) {
  return {
    team: game.team_name || '',
    room: game.room_name || '',
    date: game.date ? fmtDate(game.date) : '',
    escaped: game.escaped === null || game.escaped === undefined ? null : Boolean(game.escaped),
    time: mmss(game.escape_seconds),
  };
}

// The border settings for a room: the defaults, with anything that room overrides (its own frame,
// colours or style). Returns a settings object for renderOverlay().
export const ROOM_OVERLAY_KEYS = ['style', 'frameImage', 'frameText', 'barColor', 'textColor', 'accentColor'];
export function roomOverlay(roomId) {
  if (!roomId) return null;
  const row = get('SELECT overlay FROM rooms WHERE id = ?', roomId);
  try { const o = row?.overlay ? JSON.parse(row.overlay) : null; return o && typeof o === 'object' && Object.keys(o).length ? o : null; } catch { return null; }
}
export function overlaySettings(roomId, settings = getSettings()) {
  const own = roomOverlay(roomId);
  if (!own) return settings;
  const pick = Object.fromEntries(Object.entries(own).filter(([k]) => ROOM_OVERLAY_KEYS.includes(k)));
  return { ...settings, overlay: { ...settings.overlay, ...pick } };
}

export function overlayKey(game, settings = getSettings()) {
  const s = overlaySettings(game?.room_id, settings);
  return crypto.createHash('sha1').update(JSON.stringify([overlayData(game), s.overlay, s.business.logo])).digest('hex').slice(0, 10);
}

function resultText(d, o) {
  if (d.escaped === true) return o.escapedText.replace('{time}', d.time).replace(/\s+$/, '').trim();
  if (d.escaped === false) return o.failedText;
  return '';
}

// Rough text width so long team names shrink to fit instead of running off the photo.
const textWidth = (s, size, bold) => String(s).length * size * (bold ? 0.62 : 0.55);

function bannerSvg({ width, height, d, o, textLeft, transparent }) {
  const pad = Math.round(height * 0.22);
  const result = o.showResult ? resultText(d, o) : '';
  let rightEdge = width - pad;
  let pill = '';
  if (result) {
    const fs = Math.round(height * 0.26);
    const pw = Math.round(result.length * fs * 0.68 + fs * 1.6);
    const ph = Math.round(fs * 1.7);
    const px = width - pad - pw, py = Math.round((height - ph) / 2);
    pill = `<rect x="${px}" y="${py}" width="${pw}" height="${ph}" rx="${Math.round(ph / 2)}" fill="${xml(o.accentColor)}"/>
      <text x="${px + pw / 2}" y="${py + ph / 2}" font-size="${fs}" font-weight="700" text-anchor="middle" dominant-baseline="central" fill="${xml(o.textColor)}">${xml(result)}</text>`;
    rightEdge = px - pad;
  }
  const line1 = o.showTeam && d.team ? d.team : (o.showRoom ? d.room : '');
  const second = [o.showRoom && line1 !== d.room ? d.room : '', o.showDate ? d.date : ''].filter(Boolean).join('  ·  ');
  const avail = Math.max(40, rightEdge - textLeft);
  let fs1 = Math.round(height * (second ? 0.32 : 0.38));
  if (line1 && textWidth(line1, fs1, true) > avail) fs1 = Math.max(10, Math.floor(avail / (line1.length * 0.62)));
  let fs2 = Math.round(height * 0.19);
  if (second && textWidth(second, fs2) > avail) fs2 = Math.max(9, Math.floor(avail / (second.length * 0.55)));
  const shadow = transparent ? 'paint-order="stroke" stroke="rgba(0,0,0,0.65)" stroke-width="3"' : '';
  const y1 = second ? Math.round(height * 0.46) : Math.round(height * 0.5);
  const texts = [
    line1 ? `<text x="${textLeft}" y="${y1}" font-size="${fs1}" font-weight="700" dominant-baseline="central" fill="${xml(o.textColor)}" ${shadow}>${xml(line1)}</text>` : '',
    second ? `<text x="${textLeft}" y="${Math.round(height * 0.76)}" font-size="${fs2}" dominant-baseline="central" fill="${xml(o.textColor)}" opacity="0.85" ${shadow}>${xml(second)}</text>` : '',
  ].join('');
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="${FONT}">${texts}${pill}</svg>`);
}

// Draws the border/banner onto a photo buffer. Returns a JPEG buffer the same size as the input.
export async function renderOverlay(buf, d, settings = getSettings()) {
  const o = settings.overlay;
  const base = sharp(buf).rotate();
  const { width: W, height: H } = await sharp(await base.clone().toBuffer()).metadata();
  const jpeg = (img) => img.jpeg({ quality: 86, mozjpeg: true }).toBuffer();
  const logoFile = settings.business.logo && fs.existsSync(abs(settings.business.logo)) ? abs(settings.business.logo) : null;

  if (o.style === 'none') return jpeg(base);

  if (o.style === 'frame' && o.frameImage && fs.existsSync(abs(o.frameImage))) {
    const frame = await sharp(abs(o.frameImage)).resize(W, H, { fit: 'fill' }).png().toBuffer();
    const layers = [{ input: frame, left: 0, top: 0 }];
    if (o.frameText) {
      const bh = Math.round(H * (o.barHeight / 100));
      layers.push({ input: bannerSvg({ width: W, height: bh, d, o, textLeft: Math.round(bh * 0.4), transparent: true }), left: 0, top: H - bh });
    }
    return jpeg(base.composite(layers));
  }

  // "banner": coloured border, photo inside, a bar along the bottom with logo + text.
  const b = Math.round(W * (o.borderWidth / 100));
  const bar = Math.round(H * (o.barHeight / 100));
  const innerW = W - 2 * b;
  const innerH = H - 2 * b - bar;
  const photo = await base.resize(innerW, innerH, { fit: 'cover', position: 'attention' }).toBuffer();
  const barTop = b + innerH;
  const barH = H - barTop;
  const layers = [{ input: photo, left: b, top: b }];
  let textLeft = b + Math.round(barH * 0.25);
  if (o.showLogo && logoFile) {
    const logo = await sharp(logoFile).resize({ height: Math.round(barH * 0.66), width: Math.round(W * 0.28), fit: 'inside' }).png().toBuffer({ resolveWithObject: true });
    layers.push({ input: logo.data, left: textLeft, top: barTop + Math.round((barH - logo.info.height) / 2) });
    textLeft += logo.info.width + Math.round(barH * 0.25);
  }
  layers.push({ input: bannerSvg({ width: W, height: barH, d, o, textLeft }), left: 0, top: barTop });
  const canvas = sharp({ create: { width: W, height: H, channels: 3, background: o.barColor } });
  return jpeg(canvas.composite(layers));
}

// ---------- cached files for a photo ----------

function clearRenders(photo, keepTags) {
  const dir = path.dirname(abs(photo.file));
  const base = path.basename(photo.file, '.jpg');
  for (const f of fs.readdirSync(dir)) {
    const m = f.match(new RegExp(`^${base}-([bt])-(\\w+)\\.jpg$`));
    if (m && !keepTags.includes(`${m[1]}-${m[2]}`)) fs.rmSync(path.join(dir, f), { force: true });
  }
}

export async function framedFile(photo, game) {
  const key = overlayKey(game);
  const rel = photo.file.replace(/\.jpg$/, `-b-${key}.jpg`);
  if (!fs.existsSync(abs(rel))) {
    clearRenders(photo, ['t-o']);
    fs.writeFileSync(abs(rel), await renderOverlay(fs.readFileSync(abs(photo.file)), overlayData(game), overlaySettings(game?.room_id)));
  }
  return rel;
}

export async function thumbFile(photo, game, border) {
  const rel = photo.file.replace(/\.jpg$/, `-t-${border ? overlayKey(game) : 'o'}.jpg`);
  if (fs.existsSync(abs(rel))) return rel;
  if (!border) {
    await sharp(abs(photo.file)).resize(480, 480, { fit: 'inside' }).jpeg({ quality: 78 }).toFile(abs(rel));
    return rel;
  }
  // Use the full-size bordered photo if it's already made; otherwise draw the border on a small
  // copy (much faster, and it looks the same at thumbnail size).
  const framed = photo.file.replace(/\.jpg$/, `-b-${overlayKey(game)}.jpg`);
  const src = fs.existsSync(abs(framed))
    ? fs.readFileSync(abs(framed))
    : await renderOverlay(await sharp(abs(photo.file)).rotate().resize(960, 960, { fit: 'inside' }).toBuffer(), overlayData(game), overlaySettings(game?.room_id));
  await sharp(src).resize(480, 480, { fit: 'inside' }).jpeg({ quality: 78 }).toFile(abs(rel));
  return rel;
}

// The file to email/show for a photo: bordered or plain, as chosen per photo.
export const emailFile = (photo, game) => (photo.use_border && overlaySettings(game?.room_id).overlay.style !== 'none' ? framedFile(photo, game) : Promise.resolve(photo.file));

// A sample for the settings page: the newest real photo, or a plain placeholder.
export async function overlayPreview(sampleGame, latestPhoto, settings = overlaySettings(sampleGame?.room_id)) {
  let buf;
  if (latestPhoto && fs.existsSync(abs(latestPhoto.file))) buf = fs.readFileSync(abs(latestPhoto.file));
  else {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1200"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7a8fb8"/><stop offset="1" stop-color="#3b4a6b"/></linearGradient></defs>
      <rect width="1600" height="1200" fill="url(#g)"/><text x="800" y="560" font-family="${FONT}" font-size="72" fill="#ffffff" opacity="0.8" text-anchor="middle">Your team photo</text></svg>`;
    buf = await sharp(Buffer.from(svg)).jpeg().toBuffer();
  }
  const out = await renderOverlay(buf, overlayData(sampleGame), settings);
  return sharp(out).resize(1000, 1000, { fit: 'inside' }).jpeg({ quality: 80 }).toBuffer();
}
