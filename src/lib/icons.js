// The browser-tab icon and home-screen app icon, from Setup → Personalization:
//   letter – a letter on a coloured rounded square (default: first letter of the business name)
//   logo   – the uploaded logo, fitted into a square
//   upload – an icon image uploaded just for this
// Generated with sharp and kept in memory until the settings change.

import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { config } from '../config.js';
import { getSettings } from '../settings.js';

const cache = new Map();
const abs = (rel) => path.join(config.dataDir, rel);
const hex = (v, d) => (/^#[0-9a-f]{6}$/i.test(String(v || '')) ? v : d);
const escXml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);

export function iconConfig(settings = getSettings()) {
  const b = settings.branding || {};
  const name = String(settings.business.name || 'Q').replace(/^the\s+/i, '');
  const mode = ['letter', 'logo', 'upload'].includes(b.iconMode) ? b.iconMode : 'letter';
  return {
    mode: mode === 'logo' && !(settings.business.logo && fs.existsSync(abs(settings.business.logo))) ? 'letter'
      : mode === 'upload' && !(b.iconFile && fs.existsSync(abs(b.iconFile))) ? 'letter' : mode,
    letter: (String(b.iconLetter || '').trim() || name.charAt(0) || 'Q').slice(0, 2).toUpperCase(),
    bg: hex(b.iconBg, hex(settings.colors?.button, '#6a3dc8')),
    logo: settings.business.logo,
    file: b.iconFile,
  };
}

function textColor(bg) {
  const n = parseInt(bg.slice(1), 16);
  const lin = (c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return (L + 0.05) / 0.05 > 1.05 / (L + 0.05) ? '#1d1d1f' : '#ffffff';
}

// solid: fill the background (home-screen icons can't be see-through on iPhone).
export async function iconPng(size, { solid = false } = {}, settings = getSettings()) {
  const c = iconConfig(settings);
  const key = JSON.stringify([c, size, solid]);
  if (cache.has(key)) return cache.get(key);
  let png;
  const rounded = Math.round(size * 0.22);
  if (c.mode === 'upload') {
    png = await sharp(abs(c.file)).rotate().resize(size, size, { fit: 'cover' }).png().toBuffer();
  } else if (c.mode === 'logo') {
    const pad = Math.round(size * (solid ? 0.14 : 0.04));
    const inner = await sharp(abs(c.logo)).rotate().resize(size - pad * 2, size - pad * 2, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
    png = await sharp({ create: { width: size, height: size, channels: 4, background: solid ? c.bg : { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: inner, left: pad, top: pad }]).png().toBuffer();
  } else {
    const fs1 = c.letter.length > 1 ? 0.46 : 0.6;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
      <rect width="${size}" height="${size}" rx="${solid ? 0 : rounded}" fill="${c.bg}"/>
      <text x="50%" y="50%" dy="0.36em" text-anchor="middle" font-family="DejaVu Sans, Segoe UI, Arial, sans-serif" font-weight="700" font-size="${Math.round(size * fs1)}" fill="${textColor(c.bg)}">${escXml(c.letter)}</text></svg>`;
    png = await sharp(Buffer.from(svg)).png().toBuffer();
  }
  if (cache.size > 40) cache.clear();
  cache.set(key, png);
  return png;
}

export function clearIconCache() { cache.clear(); }

// For "Add to home screen": the waiver opens like an app (no browser bars), handy on kiosk tablets.
export function webManifest(settings = getSettings()) {
  const c = iconConfig(settings);
  return {
    name: settings.business.name,
    short_name: String(settings.business.name || 'Waiver').replace(/^the\s+/i, '').split(/\s+/).slice(0, 2).join(' '),
    start_url: '/',
    display: 'standalone',
    background_color: hex(settings.colors?.background, '#ffffff'),
    theme_color: hex(settings.colors?.bar, c.bg),
    icons: [192, 512].map((s) => ({ src: `/icon-${s}.png`, sizes: `${s}x${s}`, type: 'image/png', purpose: 'any' })),
  };
}
