// One look for every email guests get (results, waiver copies, booking invites, marketing),
// set in Setup → Personalization. Emails need inline styles and tables to look right everywhere.

import { config } from '../config.js';
import { getSettings } from '../settings.js';

export const EMAIL_FONTS = {
  modern: "-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif",
  classic: "Georgia,'Times New Roman',Times,serif",
  friendly: "'Trebuchet MS','Avenir Next',Avenir,Verdana,sans-serif",
  mono: "'Courier New',Courier,monospace",
};

const hex = (v, fallback) => (/^#[0-9a-f]{6}$/i.test(String(v || '')) ? v : fallback);
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Black or white text, whichever has more contrast on this background (WCAG luminance).
export function textOn(bg) {
  const n = parseInt(String(bg).slice(1), 16);
  const lin = (c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return (L + 0.05) / 0.05 > 1.05 / (L + 0.05) ? '#1d1d1f' : '#ffffff';
}

// Colours etc. from the settings, falling back to the older photo-overlay / waiver colours.
export function emailTheme(settings = getSettings()) {
  const b = settings.branding || {};
  const header = hex(b.emailHeader, hex(settings.overlay?.barColor, hex(settings.colors?.bar, '#1f1f1f')));
  const accent = hex(b.emailAccent, hex(settings.overlay?.accentColor, hex(settings.colors?.button, '#6a3dc8')));
  return {
    header,
    headerText: hex(b.emailHeaderText, textOn(header)),
    accent,
    accentText: textOn(accent),
    background: hex(b.emailBackground, '#f5f5f7'),
    card: '#ffffff',
    text: '#1d1d1f',
    muted: '#6b6b73',
    font: EMAIL_FONTS[b.emailFont] || EMAIL_FONTS.modern,
    radius: b.emailRounded === false ? 0 : 12,
    showLogo: b.emailLogo !== false,
    footer: b.emailFooter ?? '{business} · {website}',
  };
}

export function emailButton(url, label, { primary = true, theme = emailTheme() } = {}) {
  const bg = primary ? theme.accent : '#f1f1f4';
  const fg = primary ? theme.accentText : theme.text;
  const r = Math.min(8, theme.radius);
  return `<a href="${esc(url)}" style="display:inline-block;margin:4px 6px 4px 0;padding:12px 20px;border-radius:${r}px;background:${bg};color:${fg};font-weight:700;font-size:15px;text-decoration:none">${esc(label)}</a>`;
}

// content: inner HTML. hero: full-width image URL above it. footer: extra footer HTML (unsubscribe etc.).
// assetBase: '' for previews inside the admin (relative image links), else the site address.
export function wrapEmail({ content, title = '', preheader = '', hero = null, footer = '', after = '', settings = getSettings(), assetBase = config.baseUrl.replace(/\/$/, '') }) {
  const t = emailTheme(settings);
  const business = settings.business.name || '';
  const website = settings.business.website || '';
  const logo = settings.business.logo && t.showLogo ? `${assetBase}/${settings.business.logo}` : null;
  const footText = String(t.footer || '').replaceAll('{business}', business).replaceAll('{website}', website.replace(/^https?:\/\//, '').replace(/\/$/, '')).trim();
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${title ? `<title>${esc(title)}</title>` : ''}</head>
<body style="margin:0;background:${t.background};font-family:${t.font};color:${t.text}">
${preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preheader)}&#8199;&#65279;&#847;&#8199;&#65279;&#847;</div>` : ''}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${t.background};padding:24px 0"><tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:${t.card};border-radius:${t.radius}px;overflow:hidden">
  <tr><td style="background:${t.header};padding:16px 24px;color:${t.headerText};font-size:20px;font-weight:700;font-family:${t.font}">
    ${logo ? `<img src="${esc(logo)}" alt="${esc(business)}" height="44" style="display:block;max-height:44px;width:auto;border:0">` : esc(business)}</td></tr>
  ${hero ? `<tr><td><img src="${esc(hero)}" alt="" width="600" style="display:block;width:100%;max-width:600px;height:auto;border:0"></td></tr>` : ''}
  <tr><td style="padding:26px 24px 10px;font-family:${t.font};font-size:16px;line-height:1.55;color:${t.text}">${content}</td></tr>
  <tr><td style="padding:16px 24px 22px;border-top:1px solid #ececf0;font-size:12px;line-height:1.5;color:${t.muted};font-family:${t.font}">
    ${footText ? `${esc(footText)}${footer ? '<br>' : ''}` : ''}${footer}
  </td></tr>
</table></td></tr></table>
${after}
</body></html>`;
}

// Plain text (a booking invite, a waiver copy note) as simple paragraphs, with links clickable.
export function textToHtml(text, theme = emailTheme()) {
  return String(text || '').split(/\n\s*\n/).map((p) => `<p style="margin:0 0 14px">${esc(p.trim())
    .replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}" style="color:${theme.accent};font-weight:600">${u}</a>`)
    .replace(/\n/g, '<br>')}</p>`).join('');
}
