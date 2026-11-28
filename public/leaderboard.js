// Public leaderboard. Add ?tv=1 for the lobby TV: big, dark, rotates through rooms on its own.

const app = document.getElementById('app');
const params = new URLSearchParams(location.search);
const TV = params.get('tv') === '1';
let period = params.get('period') || null;
let data = null;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const mmss = (s) => (s === null || s === undefined ? '-' : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
const day = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' }); };
const photoUrl = (e, size = 'thumb') => `/api/public/games/${encodeURIComponent(e.token)}/photos/${e.photo}?size=${size}`;

async function load() {
  const res = await fetch(`/api/public/leaderboard${period ? `?period=${period}` : ''}`);
  data = await res.json();
  if (!res.ok) throw new Error(data.error || 'The leaderboard is not available.');
  period = data.period;
  const root = document.documentElement.style;
  root.setProperty('--bar', data.colors.bar);
  root.setProperty('--accent', data.colors.button);
  document.title = `${data.title} - ${data.business.name}`;
  document.getElementById('bar').innerHTML = data.business.logo
    ? `<img src="${esc(data.business.logo)}" alt="${esc(data.business.name)}">`
    : `<span class="name">${esc(data.business.name)}</span>`;
}

function rows(top) {
  if (!top.length) return '<div class="empty">No escapes yet. Will it be you?</div>';
  return `<ol class="rank">${top.map((e) => `
    <li><a class="row" href="/g/${encodeURIComponent(e.token)}">
      <span class="pos p${e.rank}">${e.rank}</span>
      <span class="team">${e.photo && !TV ? `<img class="thumb" src="${photoUrl(e)}" alt="" loading="lazy">` : ''}<b>${esc(e.team)}</b>
        <small>${e.players ? `${e.players} players &middot; ` : ''}${day(e.date)}</small></span>
      <span class="time">${mmss(e.seconds)}<small>${e.clues} clue${e.clues === 1 ? '' : 's'}</small></span>
    </a></li>`).join('')}</ol>`;
}

function stats(s) {
  return `<div class="stats">
    <span><b>${s.rate === null ? '-' : `${s.rate}%`}</b> escape</span>
    <span><b>${mmss(s.avgSeconds)}</b> average</span>
    <span><b>${s.played}</b> games</span></div>`;
}

function renderPage() {
  app.innerHTML = `
    <h1>${esc(data.title)}</h1>
    <div class="tabs">${Object.entries(data.periods).map(([k, l]) => `<button data-period="${k}" class="${k === period ? 'on' : ''}">${esc(l)}</button>`).join('')}</div>
    ${data.cluePenaltySeconds ? `<p class="center muted" style="margin-top:-8px">Each clue adds ${mmss(data.cluePenaltySeconds)} to the ranking time.</p>` : ''}
    <div class="boards">${data.boards.map((b) => `
      <section class="card">
        <div class="card-head"><span class="pic" ${b.room.image ? `style="background-image:url('${esc(b.room.image)}')"` : ''}></span><h2>${esc(b.room.name)}</h2></div>
        ${stats(b.stats)}
        ${rows(b.top)}
      </section>`).join('')}</div>
    ${data.recent.length ? `<h2 class="center" style="margin-top:36px">Recent escapes</h2>
      <div class="recent">${data.recent.map((e) => `
        <a href="/g/${encodeURIComponent(e.token)}">${e.photo ? `<img src="${photoUrl(e)}" alt="" loading="lazy">` : '<div class="noimg"></div>'}
          <div class="info"><b>${esc(e.team)}</b><br><span class="muted">${esc(e.room)} &middot; ${mmss(e.seconds)}</span></div></a>`).join('')}</div>` : ''}
    <footer>${esc(data.business.name)}${data.business.website ? ` &middot; <a href="${esc(data.business.website)}">${esc(data.business.website.replace(/^https?:\/\//, ''))}</a>` : ''}</footer>`;
}

app.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-period]');
  if (!b) return;
  period = b.dataset.period;
  history.replaceState(null, '', `?period=${period}`);
  await load();
  renderPage();
});

// ---------- TV mode ----------

let tvIndex = 0;
function renderTv() {
  const boards = data.boards;
  const b = boards[tvIndex % boards.length];
  const record = b.top[0];
  const recent = data.recent.find((r) => r.photo);
  app.innerHTML = `
    <div class="tv-wrap">
      <div class="tv-board">
        <h1>${esc(b.room.name)}</h1>
        <div class="sub">${esc(data.periods[period])}'s fastest teams${record ? ` &middot; record ${mmss(record.seconds)}` : ''} &middot; ${b.stats.rate === null ? 'no games yet' : `${b.stats.rate}% escape`}</div>
        <div class="card">${rows(b.top.slice(0, 8))}</div>
      </div>
      <div class="tv-side">
        <div class="logo">${data.business.logo ? `<img src="${esc(data.business.logo)}" alt="">` : `<div class="name">${esc(data.business.name)}</div>`}</div>
        <div class="qr"><img src="/api/public/qr.svg" alt=""><b>Scan to sign your waiver</b></div>
        ${recent ? `<div class="tv-recent"><img src="${photoUrl(recent, 'full')}" alt=""><div class="cap">Latest escape: <b>${esc(recent.team)}</b> &middot; ${esc(recent.room)} &middot; ${mmss(recent.seconds)}</div></div>` : ''}
      </div>
    </div>`;
  const bar = document.getElementById('progress');
  bar.hidden = false;
  bar.style.transition = 'none';
  bar.style.width = '0';
  requestAnimationFrame(() => requestAnimationFrame(() => {
    bar.style.transition = `width ${data.tvSeconds}s linear`;
    bar.style.width = '100%';
  }));
}

async function tvLoop() {
  try {
    if (tvIndex % data.boards.length === 0) await load(); // fresh results every full rotation
  } catch { /* keep showing the last data */ }
  renderTv();
  tvIndex++;
  setTimeout(tvLoop, (data.tvSeconds || 15) * 1000);
}

(async () => {
  try {
    await load();
  } catch (err) {
    app.innerHTML = `<p class="center muted">${esc(err.message)}</p>`;
    return;
  }
  if (TV) {
    document.body.classList.add('tv');
    tvIndex = 0;
    renderTv();
    tvIndex = 1;
    setTimeout(tvLoop, (data.tvSeconds || 15) * 1000);
  } else {
    renderPage();
  }
})();
