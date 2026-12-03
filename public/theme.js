// Shared by the guest pages: the business's page colours (Setup → Personalization) and wording
// (Setup → Wording).

const hexRgb = (hex) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const rgbHex = (rgb) => `#${rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;
const luminance = (hex) => {
  const c = hexRgb(hex);
  if (!c) return 1;
  const [r, g, b] = c.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

// a → b by t (0..1).
export function mix(a, b, t) {
  const x = hexRgb(a), y = hexRgb(b);
  if (!x || !y) return a;
  return rgbHex(x.map((v, i) => v + (y[i] - v) * t));
}

export const isDark = (hex) => luminance(hex) < 0.18;
// Black or white, whichever reads better on this colour.
export const textOn = (hex) => (luminance(hex) > 0.42 ? '#111111' : '#ffffff');

// The rating, tip, game and leaderboard pages: cards, lines and muted text are worked out from the
// background and text colours, so a dark page gets dark cards.
export function applyTheme(colors, el = document.documentElement) {
  if (!colors) return;
  const bg = colors.background || '#ffffff', text = colors.text || '#1d1d1f';
  const dark = isDark(bg);
  const set = (k, v) => el.style.setProperty(k, v);
  set('--bar', colors.bar);
  set('--bar-text', textOn(colors.bar));
  set('--accent', colors.button);
  set('--accent-text', colors.buttonText || textOn(colors.button));
  set('--text', text);
  set('--bg', dark ? bg : mix(bg, text, 0.045));
  set('--card', dark ? mix(bg, text, 0.07) : bg);
  set('--line', mix(bg, text, dark ? 0.18 : 0.11));
  set('--muted', mix(text, bg, 0.42));
  el.classList.toggle('theme-dark', dark);
}

// Fill {placeholders}; unknown ones stay as they are.
export function fill(text, vars = {}) {
  return String(text ?? '').replace(/\{(\w+)\}/g, (m, k) => (vars[k] === undefined || vars[k] === null ? m : String(vars[k])));
}

const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// t('key', vars) → escaped for HTML; t.raw('key', vars) → plain text.
export function wording(text = {}) {
  const raw = (k, vars) => fill(text[k] ?? '', vars);
  const t = (k, vars) => escHtml(raw(k, vars));
  t.raw = raw;
  return t;
}
