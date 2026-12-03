// A game master's tip page (/tip/<token>): buttons for their tip apps, and a printable sign.
import { applyTheme, wording } from '/theme.js';

const app = document.getElementById('app');
const token = location.pathname.split('/').filter(Boolean)[1] || '';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

(async () => {
  const res = await fetch(`/api/public/tip/${encodeURIComponent(token)}`);
  const d = await res.json().catch(() => ({}));
  if (!res.ok) { app.innerHTML = `<p class="center muted">${esc(d.error || 'This tip page isn\'t set up.')}</p>`; return; }
  document.title = `Tip ${d.name}`;
  applyTheme(d.colors);
  const t = wording(d.text);
  document.getElementById('bar').innerHTML = d.business.logo ? `<img src="${esc(d.business.logo)}" alt="">` : `<span class="name">${esc(d.business.name)}</span>`;
  app.innerHTML = `
    <div class="tip-page">
      ${d.profile?.photo ? `<img class="tip-photo" src="${esc(d.profile.photo)}" alt="${esc(d.name)}">` : ''}
      <p class="eyebrow">${esc(d.heading || 'Your game master')}</p>
      <h1>${esc(d.name)}</h1>
      ${d.profile?.tagline ? `<p class="tip-tagline">${esc(d.profile.tagline)}</p>` : ''}
      ${d.profile?.bio ? `<p class="tip-bio">${esc(d.profile.bio)}</p>` : ''}
      <p class="muted">${t('intro', { gm: d.name })}</p>
      <div class="tip-buttons big">${d.links.map((l) => `<a class="tip-btn" style="background:${esc(l.color)}" href="${esc(l.url)}" rel="noopener">${esc(l.label)} <span>${esc(l.handle)}</span></a>`).join('')}</div>
      <div class="sign">
        <img class="sign-qr" src="/tip/${encodeURIComponent(token)}/qr.svg" alt="QR code for this page">
        <p class="sign-caption">${t('scan', { gm: d.name })}</p>
        <div class="sign-handles">${d.links.map((l) => `<span><b>${esc(l.label)}</b> ${esc(l.handle)}</span>`).join('')}</div>
      </div>
      <p class="no-print center"><button class="btn light" id="print">Print a sign for the room</button></p>
    </div>`;
  document.getElementById('print').addEventListener('click', () => window.print());
})();
