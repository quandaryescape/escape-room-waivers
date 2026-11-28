const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

async function init() {
  const [cfg, me] = await Promise.all([
    fetch('/api/public/config').then((r) => r.json()),
    fetch('/api/admin/me').then((r) => (r.ok ? r.json() : null)),
  ]);
  if (!me) {
    document.body.innerHTML = '<p style="padding:40px">Please log in to the admin first, then open the flyer again.</p>';
    return;
  }
  document.documentElement.style.setProperty('--bar', cfg.colors.bar);
  document.documentElement.style.setProperty('--btn', cfg.colors.button);
  const bar = document.getElementById('bar');
  bar.innerHTML = cfg.business.logo ? `<img src="${esc(cfg.business.logo)}" alt="${esc(cfg.business.name)}">` : `<h2>${esc(cfg.business.name)}</h2>`;
  const url = `${me.baseUrl}/`;
  document.getElementById('url').textContent = url.replace(/^https?:\/\//, '').replace(/\/$/, '');
  document.getElementById('qr').innerHTML = await fetch(`/api/admin/qr.svg?text=${encodeURIComponent(url)}`).then((r) => r.text());
  document.getElementById('print').addEventListener('click', () => window.print());
}

init();
