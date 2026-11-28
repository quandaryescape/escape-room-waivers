// The rate page (/r/<token>): tap a star; happy guests get one-tap review buttons, others can tell us privately.
const app = document.getElementById('app');
const token = location.pathname.split('/').filter(Boolean)[1] || '';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const api = async (path = '', body) => {
  const res = await fetch(`/api/public/rate/${encodeURIComponent(token)}${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
};
const LABELS = ['', 'Not great', 'It was OK', 'Good', 'Really good', 'Amazing!'];

(async () => {
  let d;
  try { d = await api(); } catch (err) { app.innerHTML = `<p class="center muted">${esc(err.message)}</p>`; return; }
  const root = document.documentElement.style;
  root.setProperty('--bar', d.colors.bar);
  root.setProperty('--accent', d.colors.button);
  document.getElementById('bar').innerHTML = d.business.logo ? `<img src="${esc(d.business.logo)}" alt="">` : `<span class="name">${esc(d.business.name)}</span>`;
  let stars = d.stars || 0, after = d.after, feedbackSent = d.feedbackSent;

  const nextHtml = () => {
    if (!after) return '';
    if (after.next === 'review') {
      return `<div class="next"><p>${esc(after.prompt)}</p>
        <div class="site-btns">${after.sites.map((s) => `<a class="site-btn" style="background:${esc(s.color)}" href="${esc(s.url)}" data-site="${esc(s.site)}" rel="noopener">Review us on ${esc(s.label)}</a>`).join('')}</div></div>`;
    }
    if (after.next === 'feedback') {
      if (feedbackSent) return '<div class="next"><p>Thanks for telling us. We read every message and use it to make the games better.</p></div>';
      return `<div class="next"><p>${esc(after.prompt)}</p>
        <form id="fb"><textarea name="text" maxlength="2000" placeholder="Anything at all: puzzles, staff, the room, booking..." required></textarea>
        <button class="btn" type="submit">Send to the team</button></form>
        ${after.sites.length ? `<div class="public-links">Or leave a public review: ${after.sites.map((s) => `<a href="${esc(s.url)}" data-site="${esc(s.site)}" rel="noopener">${esc(s.label)}</a>`).join(' &middot; ')}</div>` : ''}</div>`;
    }
    return '<div class="next"><p>Thanks for letting us know! We hope to see you again.</p></div>';
  };

  const render = () => {
    app.innerHTML = `<div class="rate">
      <h1>${esc(d.question)}</h1>
      <p class="sub">${esc(d.room || '')}${d.team ? ` &middot; ${esc(d.team)}` : ''}</p>
      <div class="stars" role="radiogroup" aria-label="Your rating">${[1, 2, 3, 4, 5].map((n) => `<button class="star ${n <= stars ? 'on' : ''}" data-n="${n}" role="radio" aria-checked="${n === stars}" aria-label="${n} star${n > 1 ? 's' : ''}">&#9733;</button>`).join('')}</div>
      <p class="stars-hint">${stars ? esc(LABELS[stars]) : 'Tap a star'}</p>
      ${nextHtml()}
    </div>`;
  };

  const rate = async (n) => {
    const r = await api('', { stars: n });
    stars = r.stars; after = r; feedbackSent = false;
    render();
  };

  app.addEventListener('click', (e) => {
    const star = e.target.closest('.star');
    if (star) { rate(Number(star.dataset.n)).catch((err) => alert(err.message)); return; }
    const site = e.target.closest('[data-site]');
    if (site) navigator.sendBeacon?.(`/api/public/rate/${encodeURIComponent(token)}/click`, new Blob([JSON.stringify({ site: site.dataset.site })], { type: 'application/json' }));
  });
  app.addEventListener('submit', async (e) => {
    if (e.target.id !== 'fb') return;
    e.preventDefault();
    const btn = e.target.querySelector('button');
    btn.disabled = true;
    try { await api('/feedback', { text: e.target.text.value }); feedbackSent = true; render(); } catch (err) { alert(err.message); btn.disabled = false; }
  });

  // The star they tapped in the email is recorded here (not by the link itself, which email scanners open too).
  const fromEmail = Number(new URLSearchParams(location.search).get('s'));
  if (fromEmail >= 1 && fromEmail <= 5 && fromEmail !== stars) {
    history.replaceState(null, '', location.pathname);
    await rate(fromEmail).catch(() => render());
  } else {
    render();
  }
})();
