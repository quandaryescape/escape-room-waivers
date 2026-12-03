// The printable QR flyer (/admin/flyer). Its wording and colours come from Setup → QR flyer.
// With ?preview=1 it is the live preview inside that page, which posts unsaved changes here.
import { textOn } from '/theme.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const FONTS = {
  modern: '-apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
  classic: 'Georgia, "Times New Roman", Times, serif',
  friendly: '"Trebuchet MS", "Avenir Next", Avenir, Verdana, sans-serif',
  mono: '"Courier New", Courier, monospace',
};
const PAPER = { letter: ['8.5in', '11in', 'letter'], a4: ['210mm', '297mm', 'A4'] };
const PREVIEW = new URLSearchParams(location.search).get('preview') === '1';
const qrCache = new Map();
let base = '', colors = {}, business = {};

async function qrSvg(url, dark, light) {
  const key = `${url}|${dark}|${light}`;
  if (!qrCache.has(key)) {
    const q = new URLSearchParams({ text: url, dark: dark.replace('#', ''), light: light.replace('#', ''), margin: '0' });
    qrCache.set(key, fetch(`/api/admin/qr.svg?${q}`).then((r) => r.text()));
  }
  return qrCache.get(key);
}

let drawing = 0;
async function draw(f) {
  const ticket = ++drawing;
  const accent = f.accent || colors.button || '#6a3dc8';
  const headBg = f.headerBg || colors.bar || '#1f1f1f';
  const [w, h, size] = PAPER[f.paper] || PAPER.letter;
  const root = document.documentElement.style;
  const vars = {
    '--bg': f.background, '--text': f.text, '--accent': accent, '--accent-text': textOn(accent),
    '--head-bg': headBg, '--head-text': f.headerText || textOn(headBg), '--qr-light': f.qrLight,
    '--font': FONTS[f.font] || FONTS.modern, '--w': w, '--h': h,
  };
  for (const [k, v] of Object.entries(vars)) root.setProperty(k, v);
  document.getElementById('page-size').textContent = `@page { size: ${size}; margin: 0; }`;

  const url = `${base}${({ ahead: '/date', live: '/live' })[f.link] || '/'}`;
  const svg = await qrSvg(url, f.qrDark, f.qrLight);
  if (ticket !== drawing) return; // a newer change arrived while the code was loading
  const steps = [f.step1, f.step2, f.step3].filter((s) => s && s.trim());
  document.getElementById('sheet').innerHTML = `
    ${f.showHeader ? `<div class="band">${business.logo ? `<img src="${esc(business.logo)}" alt="${esc(business.name)}">` : `<span class="name">${esc(business.name)}</span>`}</div>` : ''}
    ${f.headline ? `<h1 class="headline">${esc(f.headline)}</h1>` : '<div style="height:.4in"></div>'}
    ${f.lead ? `<p class="lead">${esc(f.lead)}</p>` : ''}
    <div class="qr-tile"><div class="qr" role="img" aria-label="QR code for ${esc(url)}">${svg}</div></div>
    ${f.showUrl ? `<div class="url">${esc(url.replace(/^https?:\/\//, '').replace(/\/$/, ''))}</div>` : ''}
    ${f.showSteps && steps.length ? `<ol class="steps">${steps.map((s, i) => `<li><b>${i + 1}</b>${esc(s)}</li>`).join('')}</ol>` : ''}
    ${f.footer ? `<p class="footer">${esc(f.footer)}</p>` : ''}`;
}

async function init() {
  const res = await fetch('/api/admin/settings');
  if (!res.ok) {
    document.body.innerHTML = '<p style="padding:40px;font-family:system-ui">Please log in to the admin first, then open the flyer again.</p>';
    return;
  }
  const { settings: s, baseUrl } = await res.json();
  base = String(baseUrl || location.origin).replace(/\/$/, '');
  colors = s.colors;
  business = { name: s.business.name, logo: s.business.logo ? `/${s.business.logo}` : null };
  document.getElementById('print').addEventListener('click', () => window.print());
  if (PREVIEW) {
    document.body.classList.add('preview');
    window.addEventListener('message', (e) => {
      if (e.origin !== location.origin || e.data?.type !== 'flyer') return;
      if (e.data.colors) colors = { ...colors, ...e.data.colors };
      draw({ ...s.flyer, ...e.data.flyer }).catch(() => {});
    });
    window.parent.postMessage({ type: 'flyer-ready' }, location.origin);
  }
  await draw(s.flyer);
}

init();
