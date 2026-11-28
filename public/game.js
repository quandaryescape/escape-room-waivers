// Public page for one game (/g/<token>): team photos, result and leaderboard rank, to share.

const app = document.getElementById('app');
const token = location.pathname.split('/').filter(Boolean)[1] || '';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const mmss = (s) => (s === null || s === undefined ? '-' : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
const day = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }); };

(async () => {
  const res = await fetch(`/api/public/games/${encodeURIComponent(token)}`);
  const g = await res.json().catch(() => ({}));
  if (!res.ok) { app.innerHTML = `<p class="center muted">${esc(g.error || 'Not found.')}</p>`; return; }
  const root = document.documentElement.style;
  root.setProperty('--bar', g.colors.bar);
  root.setProperty('--accent', g.colors.button);
  document.title = `${g.team} - ${g.room} - ${g.business.name}`;
  document.getElementById('bar').innerHTML = g.business.logo ? `<img src="${esc(g.business.logo)}" alt="${esc(g.business.name)}">` : `<span class="name">${esc(g.business.name)}</span>`;
  const photo = (id) => `/api/public/games/${encodeURIComponent(token)}/photos/${id}`;
  const rank = g.rank ? `#${g.rank.position} of ${g.rank.total} ${g.rank.label.toLowerCase()}` : '';
  app.innerHTML = `
    <div class="game">
      <p class="center muted" style="margin:0">${esc(g.room)} &middot; ${day(g.date)}</p>
      <h1>${esc(g.team)}</h1>
      <p class="center"><span class="result ${g.escaped ? '' : 'fail'}">${g.escaped ? `Escaped in ${mmss(g.seconds)}` : 'So close!'}</span></p>
      ${g.photos.map((id) => `<a href="${photo(id)}" target="_blank" rel="noopener"><img class="photo" src="${photo(id)}" alt="Team photo"></a>`).join('')}
      ${g.photosHidden ? '<p class="center muted">Your team photos were emailed to your team.</p>' : ''}
      <div class="facts">
        ${g.escaped ? `<div class="fact"><b>${mmss(g.seconds)}</b>escape time</div>` : ''}
        <div class="fact"><b>${g.clues}</b>clue${g.clues === 1 ? '' : 's'}</div>
        ${g.players ? `<div class="fact"><b>${g.players}</b>players</div>` : ''}
        ${rank ? `<div class="fact"><b>#${g.rank.position}</b>${esc(g.room)} ${esc(g.rank.label.toLowerCase())}</div>` : ''}
        ${g.rankAllTime && g.rankAllTime.position <= 10 ? `<div class="fact"><b>#${g.rankAllTime.position}</b>all time</div>` : ''}
      </div>
      ${g.tips ? `<div class="card" style="padding:16px;border-left:4px solid var(--accent)"><b>${esc(g.tips.heading)}</b><p style="margin:6px 0 0;white-space:pre-line">${esc(g.tips.text)}</p></div>` : ''}
      ${g.gmCard ? gmCardHtml(g.gmCard) : ''}
      <div class="actions">
        <button class="btn" id="share">Share</button>
        ${g.leaderboard ? '<a class="btn light" href="/leaderboard">See the leaderboard</a>' : ''}
        ${g.bookUrl ? `<a class="btn light" href="${esc(g.bookUrl)}">Book another room</a>` : ''}
      </div>
    </div>`;
  document.getElementById('share').addEventListener('click', async () => {
    const data = { title: `${g.team} at ${g.business.name}`, text: g.escaped ? `We escaped ${g.room} in ${mmss(g.seconds)}!` : `We took on ${g.room}!`, url: location.href };
    if (navigator.share) { navigator.share(data).catch(() => {}); return; }
    await navigator.clipboard.writeText(location.href);
    document.getElementById('share').textContent = 'Link copied!';
  });
})();

// "Your game master": photo, bio, fun facts and tip buttons.
function gmCardHtml(card) {
  const p = card.profile, tp = card.tipping;
  const facts = [p.funFact && `🧩 ${esc(p.funFact)}`, p.favoriteRoom && `❤️ Favorite room: ${esc(p.favoriteRoom)}`,
    p.instagram && `📸 <a href="${esc(p.instagram.url)}" target="_blank" rel="noopener">${esc(p.instagram.handle)}</a>`].filter(Boolean);
  return `<div class="card gm-card">
    <div class="gm-eyebrow">${esc(card.heading)}</div>
    <div class="gm-row">${p.photo ? `<img class="gm-photo" src="${esc(p.photo)}" alt="${esc(p.name)}">` : ''}
      <div><div class="gm-name">${esc(p.name)}</div>${p.tagline ? `<div class="gm-tagline">${esc(p.tagline)}</div>` : ''}</div></div>
    ${p.bio ? `<p class="gm-bio">${esc(p.bio)}</p>` : ''}
    ${facts.length ? `<div class="gm-facts">${facts.map((f) => `<span>${f}</span>`).join('')}</div>` : ''}
    ${tp ? `<div class="gm-tip"><b>${esc(tp.heading)}</b><div class="tip-buttons">${tp.links.map((l) => `<a class="tip-btn" style="background:${esc(l.color)}" href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)} <span>${esc(l.handle)}</span></a>`).join('')}</div></div>` : ''}
  </div>`;
}
