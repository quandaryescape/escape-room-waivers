// Team photos on disk: originals, bordered versions and thumbnails.
//
//   photos/<gameId>/<name>.jpg                original (auto-rotated, max 2400px), never changed
//   photos/<gameId>/<name>-b-<key><edit>.jpg  with the border/banner for the game's current details
//   photos/<gameId>/<name>-t-<key|o><edit>.jpg 480px thumbnail (bordered or plain)
//   photos/<gameId>/<name>-e-p<edit>.jpg      the plain photo with its edit (crop / added space)
//
// <key> changes whenever anything drawn on the photo changes (team name, result, overlay
// settings, logo), and <edit> whenever the photo is edited, so stale versions are never served;
// they're re-rendered on demand.
//
// Each photo fills a "window": the frame image's shape (the frame is drawn over the whole photo),
// the space inside a banner's border, or with no border the photo itself. A photo that isn't the
// window's shape is cropped to its best part, or shown whole with space around it (settings).
// Staff can also place a photo by hand (the photo editor): a box over the original, which can
// reach past its edges to add space. Edits are stored with the photo; the original stays as it is.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { get } from '../db.js';
import { config } from '../config.js';
import { getSettings } from '../settings.js';
import { fmtDate } from './time.js';

const MAX = 2400;
const RENDER_V = 2; // bump when the drawing changes, so every cached render is redrawn
const abs = (rel) => path.join(config.dataDir, rel);
const FONT = "DejaVu Sans, 'Segoe UI', Arial, Helvetica, sans-serif";
const xml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);

export const photoAbs = abs;
export const FILLS = ['blur', 'white', 'black'];
export const FITS = ['crop', 'pad'];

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
  return crypto.createHash('sha1').update(JSON.stringify([RENDER_V, overlayData(game), s.overlay, s.business.logo])).digest('hex').slice(0, 10);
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

// Draws the border/banner around/onto a photo that already has its window's shape (see windowed()).
// Frame and no-border: the same size as the photo. Banner: the border and bar go around the photo.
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

  // "banner": coloured border around the photo, a bar along the bottom with logo + text.
  // (The border is borderWidth% of the whole width, the bar barHeight% of the whole height.)
  const bw = o.borderWidth / 100, bh = o.barHeight / 100;
  const b = Math.round((W * bw) / (1 - 2 * bw));
  const CW = W + 2 * b;
  const CH = Math.round((H + 2 * b) / (1 - bh));
  const barTop = b + H;
  const barH = CH - barTop;
  const layers = [{ input: await base.toBuffer(), left: b, top: b }];
  let textLeft = b + Math.round(barH * 0.25);
  if (o.showLogo && logoFile) {
    const logo = await sharp(logoFile).resize({ height: Math.round(barH * 0.66), width: Math.round(CW * 0.28), fit: 'inside' }).png().toBuffer({ resolveWithObject: true });
    layers.push({ input: logo.data, left: textLeft, top: barTop + Math.round((barH - logo.info.height) / 2) });
    textLeft += logo.info.width + Math.round(barH * 0.25);
  }
  layers.push({ input: bannerSvg({ width: CW, height: barH, d, o, textLeft }), left: 0, top: barTop });
  const canvas = sharp({ create: { width: CW, height: CH, channels: 3, background: o.barColor } });
  return jpeg(canvas.composite(layers));
}

// ---------- fitting a photo to its window ----------

const FULL = Object.freeze({ x: 0, y: 0, w: 1, h: 1 });
const isFull = (b) => Math.abs(b.x) < 1e-4 && Math.abs(b.y) < 1e-4 && Math.abs(b.w - 1) < 1e-4 && Math.abs(b.h - 1) < 1e-4;
const sameShape = (a, b) => Math.abs(a / b - 1) < 0.01;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const imageSizes = new Map(); // uploads never change in place (a new upload is a new file)
async function imageSize(file) {
  if (!imageSizes.has(file)) { const m = await sharp(file).metadata(); imageSizes.set(file, { width: m.width, height: m.height }); }
  return imageSizes.get(file);
}

// A photo row's size (older rows or test objects may not have it).
async function dims(photo) {
  if (photo.width && photo.height) return { w: photo.width, h: photo.height };
  const m = await imageSize(abs(photo.file));
  return { w: m.width, h: m.height };
}

// The window a w x h photo fills with these border settings. kind: frame | banner | none.
// inner: for a banner, the photo's share of the whole picture (to size it so the whole is w x h).
export async function photoWindow(o, w, h) {
  if (o.style === 'frame' && o.frameImage && fs.existsSync(abs(o.frameImage))) {
    const f = await imageSize(abs(o.frameImage));
    return { kind: 'frame', aspect: f.width / f.height };
  }
  if (o.style === 'none') return { kind: 'none', aspect: w / h };
  const b = w * (o.borderWidth / 100), bar = h * (o.barHeight / 100);
  const iw = w - 2 * b, ih = h - 2 * b - bar;
  return { kind: 'banner', aspect: iw / ih, inner: Math.max(iw, ih) / Math.max(w, h) };
}

// Where an unedited photo sits in a window of this shape: cropped to its best part (sharp's
// "attention": faces, skin tones, colour and detail), or whole with space around it.
export async function autoBox(input, w, h, aspect, fit = 'crop') {
  const pa = w / h;
  if (sameShape(pa, aspect)) return { ...FULL };
  if (fit === 'pad') {
    return pa > aspect ? { x: 0, y: (1 - pa / aspect) / 2, w: 1, h: pa / aspect } : { x: (1 - aspect / pa) / 2, y: 0, w: aspect / pa, h: 1 };
  }
  const S = 320;
  const tw = aspect >= 1 ? S : Math.max(1, Math.round(S * aspect)), th = aspect >= 1 ? Math.max(1, Math.round(S / aspect)) : S;
  const scale = Math.max(tw / w, th / h);
  const { info } = await sharp(input).rotate().resize(tw, th, { fit: 'cover', position: 'attention' }).toBuffer({ resolveWithObject: true });
  if (pa > aspect) {
    const bw = aspect / pa;
    return { x: clamp(Math.abs(info.cropOffsetLeft || 0) / (w * scale), 0, 1 - bw), y: 0, w: bw, h: 1 };
  }
  const bh = pa / aspect;
  return { x: 0, y: clamp(Math.abs(info.cropOffsetTop || 0) / (h * scale), 0, 1 - bh), w: 1, h: bh };
}

// An edited box made for another window shape (the room's frame changed since): trimmed or
// widened around its middle to the new shape.
export function reshapeBox(box, w, h, aspect, fit = 'crop') {
  const ba = (box.w * w) / (box.h * h);
  if (sameShape(ba, aspect)) return box;
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  let bw = box.w, bh = box.h;
  if ((ba > aspect) === (fit !== 'pad')) bw = (bh * h * aspect) / w; else bh = (bw * w) / aspect / h;
  return { x: cx - bw / 2, y: cy - bh / 2, w: bw, h: bh };
}

// A box from the editor (fractions of the original's width/height; it may reach past the edges),
// checked and rounded, or null if it's no good.
export function cleanBox(b) {
  if (!b || typeof b !== 'object') return null;
  const box = { x: Number(b.x), y: Number(b.y), w: Number(b.w), h: Number(b.h) };
  if (!Object.values(box).every(Number.isFinite)) return null;
  if (box.w < 0.02 || box.h < 0.02 || box.w > 20 || box.h > 20) return null;
  const seenW = Math.min(1, box.x + box.w) - Math.max(0, box.x), seenH = Math.min(1, box.y + box.h) - Math.max(0, box.y);
  if (seenW < 0.02 || seenH < 0.02) return null; // some of the photo has to show
  return Object.fromEntries(Object.entries(box).map(([k, v]) => [k, Math.round(v * 1e5) / 1e5]));
}

// A photo's edit ({ box, fill }), or null.
export function readEdit(photo) {
  if (!photo?.edit) return null;
  try {
    const e = JSON.parse(photo.edit);
    const box = cleanBox(e.box);
    return box ? { box, fill: FILLS.includes(e.fill) ? e.fill : 'blur' } : null;
  } catch { return null; }
}

// The part of the photo inside the box, `long` pixels on its longest side. Where the box reaches
// past the photo, the space is filled: a soft, blurred copy of the photo, or white, or black.
export async function cutBox(input, w, h, box, fill = 'blur', long = MAX) {
  const bpw = box.w * w, bph = box.h * h;
  const k = long / Math.max(bpw, bph);
  const cw = Math.max(1, Math.round(bpw * k)), ch = Math.max(1, Math.round(bph * k));
  const out = (img) => img.jpeg({ quality: 94 }).toBuffer();
  if (isFull(box)) {
    if (cw === w && ch === h) return typeof input === 'string' ? fs.readFileSync(input) : input; // nothing to change
    return out(sharp(input).rotate().resize(cw, ch, { fit: 'fill' }));
  }
  // The photo's part that shows, and where it goes.
  const x0 = Math.max(0, box.x), y0 = Math.max(0, box.y), x1 = Math.min(1, box.x + box.w), y1 = Math.min(1, box.y + box.h);
  const ex = { left: clamp(Math.round(x0 * w), 0, w - 1), top: clamp(Math.round(y0 * h), 0, h - 1) };
  ex.width = clamp(Math.round((x1 - x0) * w), 1, w - ex.left);
  ex.height = clamp(Math.round((y1 - y0) * h), 1, h - ex.top);
  const left = clamp(Math.round((x0 - box.x) * w * k), 0, cw - 1), top = clamp(Math.round((y0 - box.y) * h * k), 0, ch - 1);
  const pw = clamp(Math.round((x1 - x0) * w * k), 1, cw - left), ph = clamp(Math.round((y1 - y0) * h * k), 1, ch - top);
  const part = await sharp(input).rotate().extract(ex).resize(pw, ph, { fit: 'fill' }).toBuffer();
  if (left === 0 && top === 0 && pw === cw && ph === ch) return out(sharp(part));
  let bg;
  if (fill === 'blur') {
    // Blurred by shrinking a lot and stretching back (fast, and smooth), then darkened a little.
    const small = await sharp(input).rotate().resize(Math.max(8, Math.round(cw / 12)), Math.max(8, Math.round(ch / 12)), { fit: 'cover' }).blur(2).toBuffer();
    bg = sharp(await sharp(small).resize(cw, ch, { fit: 'fill' }).modulate({ brightness: 0.82 }).toBuffer());
  } else {
    bg = sharp({ create: { width: cw, height: ch, channels: 3, background: fill === 'white' ? '#ffffff' : '#000000' } });
  }
  return out(bg.composite([{ input: part, left, top }]));
}

// A photo shaped for its window, ready for renderOverlay(). input: a file path or a buffer.
// maxLong: the longest side of the finished picture (border included).
export async function windowed(input, w, h, settings, edit = null, maxLong = MAX) {
  const o = settings.overlay;
  const win = await photoWindow(o, w, h);
  let box = edit?.box;
  if (!box) box = win.kind === 'none' ? FULL : await autoBox(input, w, h, win.aspect, o.fit);
  else if (win.kind === 'frame') box = reshapeBox(box, w, h, win.aspect, o.fit);
  // Finished picture about the original's size; a banner's border and bar take their share.
  const long = Math.min(maxLong, Math.max(w, h)) * (win.kind === 'banner' && sameShape((box.w * w) / (box.h * h), win.aspect) ? win.inner : 1);
  return cutBox(input, w, h, box, edit?.fill || o.fill || 'blur', Math.round(long));
}

// What the photo editor needs: the window's shape, what's drawn around it, and where the photo is.
export async function editorInfo(photo, game) {
  const settings = overlaySettings(game?.room_id);
  const o = settings.overlay;
  const { w, h } = await dims(photo);
  const win = await photoWindow(o, w, h);
  const edit = readEdit(photo);
  const auto = win.kind === 'none' ? { ...FULL } : await autoBox(abs(photo.file), w, h, win.aspect, o.fit);
  return {
    width: w, height: h, kind: win.kind, aspect: win.aspect,
    frame: win.kind === 'frame' ? `/${o.frameImage}` : null,
    banner: win.kind === 'banner' ? { borderWidth: o.borderWidth, barHeight: o.barHeight, barColor: o.barColor } : null,
    edited: Boolean(edit),
    box: edit ? reshapeBox(edit.box, w, h, win.aspect, o.fit) : auto,
    auto, fill: edit?.fill || o.fill || 'blur', autoFill: o.fill || 'blur', fit: o.fit || 'crop',
  };
}

// ---------- cached files for a photo ----------

const editTag = (photo) => (photo.edit ? `e${crypto.createHash('sha1').update(String(photo.edit)).digest('hex').slice(0, 6)}` : '');
export const photoVersion = editTag; // for cache-busting image links
const renderPath = (photo, kind, key) => photo.file.replace(/\.jpg$/, `-${kind}-${key}${editTag(photo)}.jpg`);

// Removes cached renders; keep(tag) keeps some (tag like "b-1a2b3c", "t-o", "e-p").
function clearRenders(photo, keep = () => false) {
  const dir = path.dirname(abs(photo.file));
  if (!fs.existsSync(dir)) return;
  const base = path.basename(photo.file, '.jpg');
  for (const f of fs.readdirSync(dir)) {
    const m = f.match(new RegExp(`^${base}-([bte])-(\\w+)\\.jpg$`));
    if (m && !keep(`${m[1]}-${m[2]}`)) fs.rmSync(path.join(dir, f), { force: true });
  }
}
export const clearPhotoRenders = (photo) => clearRenders(photo);

export async function framedFile(photo, game) {
  const rel = renderPath(photo, 'b', overlayKey(game));
  if (!fs.existsSync(abs(rel))) {
    clearRenders(photo, (tag) => tag.startsWith('t-o') || tag.startsWith('e-'));
    const settings = overlaySettings(game?.room_id);
    const { w, h } = await dims(photo);
    const shaped = await windowed(abs(photo.file), w, h, settings, readEdit(photo));
    fs.writeFileSync(abs(rel), await renderOverlay(shaped, overlayData(game), settings));
  }
  return rel;
}

// The photo without a border: the original, or with its edit applied.
export async function plainFile(photo) {
  const edit = readEdit(photo);
  if (!edit) return photo.file;
  const rel = renderPath(photo, 'e', 'p');
  if (!fs.existsSync(abs(rel))) {
    const { w, h } = await dims(photo);
    const cut = await cutBox(abs(photo.file), w, h, edit.box, edit.fill, Math.min(MAX, Math.max(w, h)));
    await sharp(cut).jpeg({ quality: 88, mozjpeg: true }).toFile(abs(rel));
  }
  return rel;
}

export async function thumbFile(photo, game, border) {
  const rel = renderPath(photo, 't', border ? overlayKey(game) : 'o');
  if (fs.existsSync(abs(rel))) return rel;
  if (!border) {
    await sharp(abs(await plainFile(photo))).resize(480, 480, { fit: 'inside' }).jpeg({ quality: 78 }).toFile(abs(rel));
    return rel;
  }
  // Use the full-size bordered photo if it's already made; otherwise draw the border on a small
  // copy (much faster, and it looks the same at thumbnail size).
  const framed = renderPath(photo, 'b', overlayKey(game));
  let src;
  if (fs.existsSync(abs(framed))) src = fs.readFileSync(abs(framed));
  else {
    const settings = overlaySettings(game?.room_id);
    const { w, h } = await dims(photo);
    src = await renderOverlay(await windowed(abs(photo.file), w, h, settings, readEdit(photo), 960), overlayData(game), settings);
  }
  await sharp(src).resize(480, 480, { fit: 'inside' }).jpeg({ quality: 78 }).toFile(abs(rel));
  return rel;
}

// The file to email/show for a photo: bordered or plain, as chosen per photo.
export const emailFile = (photo, game) => (photo.use_border && overlaySettings(game?.room_id).overlay.style !== 'none' ? framedFile(photo, game) : plainFile(photo));

// A sample for the settings page: the newest real photo, or a plain placeholder.
export async function overlayPreview(sampleGame, latestPhoto, settings = overlaySettings(sampleGame?.room_id)) {
  let input, w = 1600, h = 1200, edit = null;
  if (latestPhoto && fs.existsSync(abs(latestPhoto.file))) {
    input = abs(latestPhoto.file);
    ({ w, h } = await dims(latestPhoto));
    edit = readEdit(latestPhoto);
  } else {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1200"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7a8fb8"/><stop offset="1" stop-color="#3b4a6b"/></linearGradient></defs>
      <rect width="1600" height="1200" fill="url(#g)"/><text x="800" y="560" font-family="${FONT}" font-size="72" fill="#ffffff" opacity="0.8" text-anchor="middle">Your team photo</text></svg>`;
    input = await sharp(Buffer.from(svg)).jpeg().toBuffer();
  }
  const out = await renderOverlay(await windowed(input, w, h, settings, edit, 1400), overlayData(sampleGame), settings);
  return sharp(out).resize(1000, 1000, { fit: 'inside' }).jpeg({ quality: 80 }).toBuffer();
}
