// A game master's private page (/gm/<token>): their "Your game master" card (photo, tagline, bio,
// fun fact, favourite room, Instagram), their note for teams, and their tip links. No login needed.

const app = document.getElementById('app');
const token = location.pathname.split('/').filter(Boolean)[1] || '';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const base = `/api/public/gm/${encodeURIComponent(token)}`;
const api = async (path = '', body) => {
  const res = await fetch(base + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
};
const APPS = { venmo: ['Venmo', '#008CFF', (h) => `@${h}`], cashapp: ['Cash App', '#00C244', (h) => `$${h}`], paypal: ['PayPal', '#003087', (h) => `paypal.me/${h}`] };
const strip = (app, v) => String(v || '').trim().replace(/^https?:\/\/(www\.)?/i, '')
  .replace(app === 'venmo' ? /^(account\.)?venmo\.com\/(u\/)?|^@/i : app === 'cashapp' ? /^cash\.app\/|^\$/i : /^paypal\.me\//i, '').replace(/^[@$]/, '');

// Shrink a phone photo before uploading.
function shrink(file, max = 900) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      resolve(c.toDataURL('image/jpeg', 0.88));
    };
    img.onerror = () => reject(new Error('That file isn\'t a photo this browser can read (iPhone HEIC: choose "Most Compatible" or take a screenshot).'));
    img.src = URL.createObjectURL(file);
  });
}

(async () => {
  let d;
  try { d = await api(); } catch (err) { app.innerHTML = `<p class="center muted">${esc(err.message)}</p>`; return; }
  const root = document.documentElement.style;
  root.setProperty('--bar', d.colors.bar);
  root.setProperty('--accent', d.colors.button);
  document.getElementById('bar').innerHTML = d.business.logo ? `<img src="${esc(d.business.logo)}" alt="">` : `<span class="name">${esc(d.business.name)}</span>`;
  let photo = d.photo;

  app.innerHTML = `
    <div class="game gm-edit">
      <h1>Hi ${esc(d.name)}!</h1>
      <p class="center muted">This is your card. Teams see it in their results email (with their team photo) and on their game page. Fill in as much or as little as you like.</p>

      <div class="gm-preview-wrap"><div class="gm-preview-label">Preview</div><div id="preview"></div></div>

      <form id="form" class="gm-form" autocomplete="off">
        <section class="card">
          <h2>Photo</h2>
          <div class="gm-photo-row">
            <div id="photo-box" class="gm-photo-box"></div>
            <div><label class="btn light" for="photo-file">Choose a photo</label><input type="file" id="photo-file" accept="image/*" hidden>
              <button type="button" class="link-btn" id="photo-remove" ${photo ? '' : 'hidden'}>Remove</button>
              <p class="muted small">A friendly face works best. It's cropped to a circle.</p></div>
          </div>
        </section>

        <section class="card">
          <h2>About you</h2>
          <label class="fld"><span>Tagline</span><input name="tagline" maxlength="${d.limits.tagline}" value="${esc(d.tagline)}" placeholder="Puzzle wizard since 2019"></label>
          <label class="fld"><span>Bio</span><textarea name="bio" rows="4" maxlength="${d.limits.bio}" placeholder="A few lines about you: what you love about escape rooms, your hidden talents...">${esc(d.bio)}</textarea></label>
          <label class="fld"><span>Fun fact</span><input name="fun_fact" maxlength="${d.limits.fun_fact}" value="${esc(d.fun_fact)}" placeholder="I once solved a Rubik's cube in 40 seconds"></label>
          <div class="fld-row">
            <label class="fld"><span>Favorite room</span><select name="favorite_room_id"><option value="">None</option>${d.rooms.map((r) => `<option value="${r.id}" ${String(r.id) === String(d.favorite_room_id) ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select></label>
            <label class="fld"><span>Instagram <small>(optional)</small></span><input name="instagram" value="${esc(d.instagram)}" placeholder="@yourhandle" autocapitalize="none"></label>
          </div>
        </section>

        <section class="card">
          <h2>${esc(d.heading)}</h2>
          <p class="muted small">A short note for your teams: tips, what they did well, which room to try next.</p>
          <textarea name="tips" rows="5" maxlength="${d.maxLength}">${esc(d.tips)}</textarea>
          <div class="muted small" style="display:flex;justify-content:space-between"><span>Leave it empty to use the standard tips.</span><span id="count"></span></div>
        </section>

        <section class="card">
          <h2>Tips (money!)</h2>
          <p class="muted small">Add any you use. Teams get buttons for them, plus a QR code to scan.</p>
          <label class="fld"><span>Venmo username</span><input name="venmo" value="${esc(d.venmo)}" placeholder="@Your-Name" autocapitalize="none"></label>
          <label class="fld"><span>Cash App $cashtag</span><input name="cashapp" value="${esc(d.cashapp)}" placeholder="$yourname" autocapitalize="none"></label>
          <label class="fld"><span>PayPal.me name</span><input name="paypal" value="${esc(d.paypal)}" placeholder="yourname" autocapitalize="none"></label>
          <p id="tip-page" class="small">${d.tipPage ? `Your tip page: <a href="${esc(d.tipPage)}" target="_blank" rel="noopener">${esc(d.tipPage)}</a> (print it as a sign)` : ''}</p>
        </section>

        <div class="gm-save"><button class="btn" type="submit" id="save">Save</button><span id="msg" class="muted"></span></div>
      </form>
      <p class="center muted small">This page is just for you. Keep the link private.</p>
    </div>`;

  const f = document.getElementById('form');
  const val = (n) => f.elements[n].value.trim();
  const preview = () => {
    const room = d.rooms.find((r) => String(r.id) === f.elements.favorite_room_id.value);
    const ig = val('instagram').replace(/^@/, '');
    const links = Object.entries(APPS).map(([k, [label, color, show]]) => [strip(k, val(k)), label, color, show]).filter(([h]) => h);
    const facts = [val('fun_fact') && `🧩 ${esc(val('fun_fact'))}`, room && `❤️ Favorite room: ${esc(room.name)}`, ig && `📸 @${esc(ig)}`].filter(Boolean);
    document.getElementById('preview').innerHTML = `<div class="card gm-card">
      <div class="gm-eyebrow">${esc(d.cardHeading)}</div>
      <div class="gm-row">${photo ? `<img class="gm-photo" src="${esc(photo)}" alt="">` : '<div class="gm-photo gm-photo-empty">📷</div>'}
        <div><div class="gm-name">${esc(d.name)}</div>${val('tagline') ? `<div class="gm-tagline">${esc(val('tagline'))}</div>` : ''}</div></div>
      ${val('bio') ? `<p class="gm-bio">${esc(val('bio'))}</p>` : ''}
      ${facts.length ? `<div class="gm-facts">${facts.map((x) => `<span>${x}</span>`).join('')}</div>` : ''}
      ${links.length ? `<div class="gm-tip"><b>Had fun? Leave ${esc(d.name)} a tip</b><div class="tip-buttons">${links.map(([h, label, color, show]) => `<span class="tip-btn" style="background:${color}">${label} <span>${esc(show(h))}</span></span>`).join('')}</div></div>` : ''}
    </div>`;
    document.getElementById('photo-box').innerHTML = photo ? `<img src="${esc(photo)}" alt="">` : '<span>📷</span>';
    document.getElementById('count').textContent = `${f.elements.tips.value.length} / ${d.maxLength}`;
  };
  preview();
  f.addEventListener('input', () => { preview(); document.getElementById('msg').textContent = ''; });
  f.addEventListener('change', preview);

  document.getElementById('photo-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const msg = document.getElementById('msg');
    try {
      msg.textContent = 'Uploading photo...';
      const r = await api('/photo', { dataUrl: await shrink(file) });
      photo = r.photo;
      document.getElementById('photo-remove').hidden = false;
      msg.textContent = 'Photo saved.';
      preview();
    } catch (err) { msg.textContent = err.message; }
    e.target.value = '';
  });
  document.getElementById('photo-remove').addEventListener('click', async () => {
    await api('/photo', { remove: true });
    photo = null;
    document.getElementById('photo-remove').hidden = true;
    preview();
  });

  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = document.getElementById('msg');
    const btn = document.getElementById('save');
    btn.disabled = true;
    try {
      const body = Object.fromEntries(['tagline', 'bio', 'fun_fact', 'favorite_room_id', 'instagram', 'tips', 'venmo', 'cashapp', 'paypal'].map((k) => [k, f.elements[k].value]));
      const r = await api('', body);
      document.getElementById('tip-page').innerHTML = r.tipPage ? `Your tip page: <a href="${esc(r.tipPage)}" target="_blank" rel="noopener">${esc(r.tipPage)}</a> (print it as a sign)` : '';
      msg.textContent = 'Saved! Your next teams will see it.';
    } catch (err) {
      msg.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });
})();
