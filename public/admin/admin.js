// Admin app: login, hash router, and the day-to-day pages (Today, Queue, Games).
// Customers/signed waivers are in customers.js, setup pages in setup.js.

import { esc, GET, POST, PUT, DEL, toast, modal, confirmBox, formData, fmtDate, fmtTime, fmtStamp, fmtDuration, addDays, opt, statusTag, pickFiles, readImage } from './core.js';
import { customersPage, customerPage, signedPage } from './customers.js';
import { setupPage } from './setup.js';
import { statsPage } from './stats.js';
import { openPhotoEditor } from './photo-editor.js';

const main = document.getElementById('main');
export const ctx = { me: null };
let current = {};

// ---------- router ----------

// [pattern, page, adminOnly]
const routes = [
  [/^\/today$/, todayPage],
  [/^\/queue$/, queuePage],
  [/^\/games$/, gamesPage],
  [/^\/games\/(\d+)$/, gamePage],
  [/^\/customers$/, customersPage],
  [/^\/customers\/(\d+)$/, customerPage],
  [/^\/signed$/, signedPage],
  [/^\/account$/, accountPage],
  [/^\/stats$/, statsPage, true],
  [/^\/marketing(?:\/([\w-]+))?(?:\/(\d+))?$/, (...a) => import('./marketing.js').then((m) => m.marketingPage(...a)), true],
  [/^\/setup(?:\/([\w-]+))?(?:\/(\d+))?$/, setupPage, true],
];

export const isAdmin = () => ctx.me?.admin?.role === 'admin';

let badgeTimer;
export async function refreshQueueBadge() {
  try {
    const { overdue } = await GET('/queue-count');
    const el = document.getElementById('queue-badge');
    el.textContent = overdue > 99 ? '99+' : String(overdue);
    el.hidden = !overdue;
    el.title = `${overdue} game${overdue === 1 ? '' : 's'} should be completed`;
    document.title = overdue ? `(${overdue}) Waiver Admin` : 'Waiver Admin';
  } catch { /* logged out or offline: try again next minute */ }
}
function startQueueBadge() {
  clearInterval(badgeTimer);
  refreshQueueBadge();
  badgeTimer = setInterval(refreshQueueBadge, 60_000);
}

// Name + initials in the top bar.
export function setAccountLabel(a) {
  const name = a.name || a.username;
  document.getElementById('account-name').textContent = name;
  document.getElementById('menu-head').innerHTML = `<b>${esc(name)}</b><span>${a.role === 'admin' ? 'Admin' : 'Staff'} &middot; ${esc(a.username)}</span>`;
  document.getElementById('avatar').textContent = name.split(/[\s._@-]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
}

// Timers and listeners a page starts, stopped when the page reloads or is left, so they never pile up.
let leaving = [];
export const onLeave = (fn) => { leaving.push(fn); };
export const pageInterval = (fn, ms) => { const t = setInterval(fn, ms); onLeave(() => clearInterval(t)); };

let routeSeq = 0;
// quiet: a refresh of the same page keeps it on screen until the new one is ready (no "Loading..." flash).
export async function route({ quiet = false } = {}) {
  if (!ctx.me) return;
  const seq = ++routeSeq;
  leaving.splice(0).forEach((fn) => fn());
  const hash = location.hash.slice(1) || '/today';
  const [path, qs] = hash.split('?');
  const q = new URLSearchParams(qs || '');
  const found = routes.find(([re]) => re.test(path));
  if (!found) { location.hash = '#/today'; return; }
  if (found[2] && !isAdmin()) { toast('That page is for admins only.', true); location.hash = '#/today'; return; }
  const m = path.match(found[0]);
  const dlg = document.getElementById('modal');
  if (dlg.open) dlg.close();
  // Signed waivers live under Customers; Setup is the gear on the right.
  const section = path.startsWith('/signed') ? '/customers' : path;
  document.querySelectorAll('.top [data-nav]').forEach((a) => a.classList.toggle('on', section.startsWith(`/${a.dataset.nav}`)));
  document.getElementById('account').classList.toggle('on', path === '/account');
  document.getElementById('acct-menu').open = false;
  if (!quiet) main.innerHTML = '<p class="muted">Loading...</p>';
  try {
    const page = await found[1]({ params: m.slice(1), q, path });
    if (seq !== routeSeq) return; // a newer page or refresh started while this one loaded
    current = page;
    main.innerHTML = page.html;
    page.after?.();
  } catch (err) {
    if (seq !== routeSeq) return;
    current = {};
    main.innerHTML = `<div class="notice danger">${esc(err.message)}</div>`;
  }
}

export const reload = () => route({ quiet: true });
export const navigate = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };

const run = (fn, ...args) => Promise.resolve(fn?.(...args)).catch((err) => toast(err.message, true));

main.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (el && current.actions?.[el.dataset.act]) {
    e.preventDefault();
    run(current.actions[el.dataset.act], el.dataset, el);
    return;
  }
  const row = e.target.closest('tr[data-href]');
  if (row && !e.target.closest('a, button, input, select')) location.hash = row.dataset.href;
});
main.addEventListener('submit', (e) => {
  const f = e.target.closest('form[data-form]');
  if (!f || !current.forms?.[f.dataset.form]) return;
  e.preventDefault();
  const btn = f.querySelector('button[type=submit]');
  if (btn) btn.disabled = true;
  run(current.forms[f.dataset.form], f).finally(() => { if (btn) btn.disabled = false; });
});
main.addEventListener('change', (e) => {
  const el = e.target.closest('[data-change]');
  if (el && current.changes?.[el.dataset.change]) run(current.changes[el.dataset.change], el);
});

window.addEventListener('hashchange', () => route());

// ---------- login ----------

function showLogin() {
  ctx.me = null;
  document.getElementById('top').hidden = true;
  current = {
    forms: {
      async login(f) {
        const d = formData(f);
        await POST('/login', d);
        await boot();
      },
    },
  };
  main.innerHTML = `
    <div class="login panel">
      <div class="mark" aria-hidden="true">${esc(document.getElementById('mark').textContent || 'Q')}</div>
      <h1>Welcome back</h1>
      <p class="login-sub">Log in to the waiver admin.</p>
      <form data-form="login">
        <label class="f"><span>Username</span><input type="text" name="username" autocomplete="username" required></label>
        <label class="f"><span>Password</span><input type="password" name="password" autocomplete="current-password" required></label>
        <button type="submit">Log in</button>
      </form>
    </div>`;
  main.querySelector('input')?.focus();
}

window.addEventListener('admin:logout', showLogin);
// The account menu closes when you click anywhere else.
document.addEventListener('click', (e) => {
  const menu = document.getElementById('acct-menu');
  if (menu?.open && !menu.contains(e.target)) menu.open = false;
});
document.getElementById('logout').addEventListener('click', async () => {
  await POST('/logout').catch(() => {});
  showLogin();
});

async function boot() {
  try {
    const me = await GET('/me');
    ctx.me = me;
    document.body.dataset.role = me.admin.role;
    if (me.testMode && !document.getElementById('test-badge')) {
      document.getElementById('brand').insertAdjacentHTML('afterend', '<span class="test-badge" id="test-badge" title="Emails, social posts and booking sync are off on this copy">Test system</span>');
    }
    setAccountLabel(me.admin);
    const biz = String(me.business || '').replace(/^the\s+/i, '');
    if (biz) document.getElementById('mark').textContent = biz[0].toUpperCase();
    document.getElementById('top').hidden = false;
    startQueueBadge();
    route();
  } catch {
    showLogin();
  }
}

// ---------- Account (your own login) ----------

async function accountPage() {
  const a = ctx.me.admin;
  const gms = a.gamemaster_id ? await GET('/gamemasters') : [];
  const gm = gms.find((m) => m.id === a.gamemaster_id);
  return {
    html: `
      <div class="head"><div><h1>Your account</h1><div class="muted">${esc(a.name || a.username)}</div></div></div>
      <div class="grid2">
        <div class="panel">
          <h2>Login</h2>
          <dl class="kv">
            <dt>Username</dt><dd>${esc(a.username)}</dd>
            <dt>Access</dt><dd>${a.role === 'admin' ? 'Admin: everything' : 'Staff: today, queue, games, photos, customers and signed waivers'}</dd>
            <dt>Game master</dt><dd>${gm ? `${esc(gm.name)} <span class="muted small">(preselected in the queue)</span>` : '<span class="muted">Not linked</span>'}</dd>
          </dl>
          <p class="muted small">${a.role === 'admin' ? 'Manage everyone\'s logins under <a href="#/setup/admins">Setup &rarr; Logins</a>.' : 'An admin can change your access or game master link.'}</p>
        </div>
        <form class="panel" data-form="password">
          <h2>Change your password</h2>
          <label class="f"><span>Current password</span><input type="password" name="current" autocomplete="current-password" required></label>
          <label class="f"><span>New password</span><input type="password" name="password" autocomplete="new-password" minlength="10" required><small class="muted">At least 10 characters.</small></label>
          <label class="f"><span>New password again</span><input type="password" name="confirm" autocomplete="new-password" minlength="10" required></label>
          <button type="submit">Change password</button>
          <p class="muted small">Any other computers or phones logged in as you will be logged out.</p>
        </form>
      </div>`,
    forms: {
      async password(f) {
        const d = formData(f);
        if (d.password !== d.confirm) return toast("The new passwords don't match.", true);
        await PUT('/account/password', { current: d.current, password: d.password });
        f.reset();
        toast('Password changed');
      },
    },
  };
}

// ---------- Today ----------

// "3 of 6 signed" when we know how many booked, else "3 signed".
const signedLabel = (g) => `${g.players}${g.booked_players ? ` of ${g.booked_players}` : ''} signed${g.booking_source ? ' &middot; booked' : ''}`;

async function todayPage({ q }) {
  const data = await GET(`/today${q.get('date') ? `?date=${q.get('date')}` : ''}`);
  const d = data.date;
  const isToday = d === ctx.me.today;
  return {
    html: `
      <div class="head">
        <div><h1>${isToday ? 'Today' : fmtDate(d, { weekday: 'long' })}</h1><div class="muted">${fmtDate(d, { month: 'long', day: 'numeric', year: 'numeric' })}</div></div>
        <div class="actions">
          <a class="btn btn-light" href="#/today?date=${addDays(d, -1)}">&larr;</a>
          <input type="date" value="${d}" data-change="date" style="width:auto">
          <a class="btn btn-light" href="#/today?date=${addDays(d, 1)}">&rarr;</a>
          ${isToday ? '' : '<a class="btn btn-light" href="#/today">Today</a>'}
        </div>
      </div>
      <div class="stats">
        <div class="stat"><b>${data.signedToday}</b>waivers for ${isToday ? 'today' : 'this day'}'s games</div>
        <div class="stat"><b>${data.schedule.reduce((n, r) => n + r.slots.filter((s) => s.game?.players).length, 0)}</b>games with players</div>
        ${data.unassigned ? `<a class="stat" href="#/signed?unassigned=1" style="color:inherit"><b style="color:var(--warn)">${data.unassigned}</b>waivers not in a game yet</a>` : ''}
      </div>
      <div class="grid2">
        ${data.schedule.map((r) => `
          <div class="panel room-card">
            <h2>${esc(r.room.name)}</h2>
            ${r.slots.length ? r.slots.map((s) => s.game ? `
              <a class="slot" href="#/games/${s.game.id}" style="color:inherit;text-decoration:none">
                <span class="time">${fmtTime(s.time)}</span>
                <span>${s.game.team_name ? `<b>${esc(s.game.team_name)}</b><br>` : s.game.booked_by ? `<b>${esc(s.game.booked_by)}</b><br>` : ''}<span class="muted small">${signedLabel(s.game)}${s.game.gamemaster_name ? ` &middot; GM ${esc(s.game.gamemaster_name)}` : ''}</span></span>
                <span>${s.game.status === 'open' && !s.game.cancelled_at && s.game.booked_players && s.game.players < s.game.booked_players ? `<span class="tag warn">${s.game.booked_players - s.game.players} to sign</span>` : statusTag(s.game)}</span>
              </a>` : `
              <div class="slot empty"><span class="time">${fmtTime(s.time)}</span><span class="small">No waivers yet</span><span></span></div>`).join('')
              : '<p class="muted">No time slots on this day.</p>'}
          </div>`).join('')}
      </div>`,
    changes: { date: (el) => { if (el.value) location.hash = `#/today?date=${el.value}`; } },
  };
}

// ---------- Queue ----------

function mmssInputs(seconds) {
  const m = seconds != null ? Math.floor(seconds / 60) : '', s = seconds != null ? seconds % 60 : '';
  return `<span class="mmss"><input type="number" name="min" min="0" max="180" placeholder="min" value="${m}">:<input type="number" name="sec" min="0" max="59" placeholder="sec" value="${s}"></span>`;
}

const clueOptions = (sel) => `<option value="">Clues</option>${Array.from({ length: 25 }, (_, i) => opt(i, `${i} clue${i === 1 ? '' : 's'}`, sel)).join('')}`;

// How far along a game's waivers are: everyone (booked or set player count) signed, some, or none.
export function waiverState(g) {
  const expected = g.player_count_override ?? g.booked_players ?? null;
  if (!g.players) return { cls: 'none', label: expected ? `0 of ${expected} signed` : 'No waivers yet' };
  if (expected && g.players < expected) return { cls: 'partial', label: `${g.players} of ${expected} signed` };
  if (expected) return { cls: 'full', label: `All ${expected} signed` };
  return { cls: 'full', label: `${g.players} signed`, title: 'No booking to compare with' };
}

const ICON = {
  crop: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/></svg>',
  note: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>',
  camera: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.5" r="3.5"/></svg>',
  trash: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>',
};

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

// Heads-up tidbits for game masters (services/insights.js): returning players, room repeats, birthdays...
const tidbitChip = (t) => `<span class="tidbit t-${esc(t.tone)}"><span aria-hidden="true">${esc(t.icon)}</span> ${esc(t.text)}</span>`;
function tidbitsLine(list, shown = 2) {
  if (!list?.length) return '';
  const rest = list.slice(shown);
  return `<div class="tidbits">${list.slice(0, shown).map(tidbitChip).join('')}${rest.length
    ? `<details class="more-tidbits"><summary>+${rest.length} more</summary><div class="tidbits-rest">${rest.map(tidbitChip).join('')}</div></details>` : ''}</div>`;
}

// The guests' notes for the game master ("anything we should know?"). On the Queue: a dropdown with
// the first few, shortened; the game page has every note in full.
const QUEUE_NOTES = 3, NOTE_CHARS = 160;
const openNotes = new Set(); // dropdowns left open stay open when the Queue refreshes
const noteText = (text, max) => (max && text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const notesList = (notes, max) => `<ul class="gm-notes-list">${notes.map((n) => `<li><b>${esc(n.name)}</b><span>${esc(noteText(n.text, max))}</span></li>`).join('')}</ul>`;
function queueNotes(g) {
  const notes = g.notes || [];
  if (!notes.length) return '';
  const shown = notes.slice(0, QUEUE_NOTES);
  const more = notes.length > QUEUE_NOTES || shown.some((n) => n.text.length > NOTE_CHARS);
  return `<details class="q-notes" data-id="${g.id}" ${openNotes.has(g.id) ? 'open' : ''}>
    <summary><span class="q-notes-count">${ICON.note} ${notes.length} note${notes.length === 1 ? '' : 's'}</span><span class="q-notes-peek"><b>${esc(notes[0].name)}:</b> ${esc(notes[0].text)}</span></summary>
    ${notesList(shown, NOTE_CHARS)}
    ${more ? `<a class="q-notes-more" href="#/games/${g.id}">${notes.length > QUEUE_NOTES ? `See all ${notes.length} notes` : 'Read them in full'} on the game page &rarr;</a>` : ''}
  </details>`;
}

async function queuePage({ q }) {
  const [data, gms] = await Promise.all([GET(`/queue${q.get('date') ? `?date=${q.get('date')}` : ''}`), GET('/gamemasters')]);
  const { games, today, date, earlier } = data;
  const send = data.send || { email: false, mail: false, social: false, socialAvailable: false, review: false, reviewAvailable: false };
  const activeGms = gms.filter((g) => g.active);
  // A login linked to a game master gets their name preselected on games nobody has set yet.
  const myGm = activeGms.some((m) => m.id === ctx.me.admin.gamemaster_id) ? ctx.me.admin.gamemaster_id : null;
  const onlySigned = store.get('queue.onlySigned') === '1';
  const keep = (list) => (onlySigned ? list.filter((g) => g.players > 0) : list);
  const shown = keep(games), shownEarlier = keep(earlier);
  const hidden = games.length - shown.length + earlier.length - shownEarlier.length;
  const isToday = date === today;
  const all = [...games, ...earlier];
  const counts = { full: 0, partial: 0, none: 0 };
  for (const g of all) counts[waiverState(g).cls]++;
  const emptyEarlier = earlier.filter((g) => !g.players).length;
  const after = data.social?.autoPost ? 'their results email and the Instagram/Facebook post go out' : 'their results email goes out';

  const phaseChip = (g) => {
    if (g.phase === 'overdue') return `<span class="phase overdue">${g.overdueMinutes != null ? `Overdue ${g.overdueMinutes < 60 ? `${g.overdueMinutes} min` : `${Math.floor(g.overdueMinutes / 60)}h ${g.overdueMinutes % 60}m`}` : 'Not completed'}</span>`;
    if (g.phase === 'ready') return '<span class="phase ready">Ready to complete</span>';
    if (g.phase === 'playing') return `<span class="phase playing">Playing &middot; ${g.minutesLeft} min left</span>`;
    if (g.phase === 'upcoming' && g.startsIn != null && g.startsIn <= 60) return `<span class="phase">Starts in ${g.startsIn} min</span>`;
    return '';
  };

  // Someone in the group asked not to be posted: unticked, and it can't be ticked (the server won't post it either).
  const socialOpt = (g) => {
    if (!send.socialAvailable) return '';
    if (g.socialOptOut) {
      return `<span class="q-opt-blocked" title="Someone in this group asked not to be posted on social media">
        <label class="q-opt"><input type="checkbox" name="send_social" disabled> 📣 Post on social</label><span class="tag warn">opted out</span></span>`;
    }
    return `<label class="q-opt"><input type="checkbox" name="send_social" ${send.social ? 'checked' : ''}> 📣 Post on social</label>`;
  };

  const row = (g) => {
    const ws = waiverState(g);
    const urgent = g.phase === 'overdue';
    return `
      <form class="queue-row ws-${ws.cls} ph-${g.phase}" data-form="complete" data-id="${g.id}">
        <div class="q-info">
          <div class="q-title"><a href="#/games/${g.id}" title="${esc(fmtTime(g.time))}"><b>${esc(g.room_name || 'Room')}</b></a></div>
          <div class="q-sub"><span class="ws-tag ws-${ws.cls}" ${ws.title ? `title="${esc(ws.title)}"` : ''}>${esc(ws.label)}</span>
            <span class="muted small">${g.team_name ? `"${esc(g.team_name)}"` : g.booked_by ? `Booked by ${esc(g.booked_by)}` : 'No team name yet'}</span></div>
          <button type="button" class="btn-light btn-sm q-photos" data-act="photos" data-id="${g.id}">${ICON.camera} ${g.photos ? `${g.photos} photo${g.photos === 1 ? '' : 's'}` : 'Add photos'}</button>
        </div>
        <select name="escaped" aria-label="Escaped?"><option value="">Escaped?</option>${opt('1', 'Escaped', g.escaped)}${opt('0', "Didn't", g.escaped)}</select>
        ${mmssInputs(g.escape_seconds)}
        <select name="clues" aria-label="Clues">${clueOptions(g.clues)}</select>
        <select name="gamemaster_id" aria-label="Game master"><option value="">Game master</option>${activeGms.map((m) => opt(m.id, m.name, g.gamemaster_id ?? myGm)).join('')}</select>
        <button type="submit" class="${urgent ? 'btn-urgent' : ''}">Complete</button>
        <button type="button" class="icon-btn" data-act="removeGame" data-id="${g.id}" title="Delete this game" aria-label="Delete this game">${ICON.trash}</button>
        <div class="q-send" role="group" aria-label="When completed">
          <span class="muted small">On complete:</span>
          <label class="q-opt" ${send.mail ? '' : 'title="Email sending is not set up yet"'}><input type="checkbox" name="send_email" ${send.email ? 'checked' : ''} ${send.mail ? '' : 'disabled'}> 📸 Email photos</label>
          ${socialOpt(g)}
          <label class="q-opt" ${send.reviewAvailable ? '' : 'title="Turn on review requests in Setup → Photos & results"'}><input type="checkbox" name="send_review" ${send.review ? 'checked' : ''} ${send.reviewAvailable ? '' : 'disabled'}> ⭐ Ask for a review</label>
        </div>
        ${tidbitsLine(g.insights)}
        ${queueNotes(g)}
      </form>`;
  };

  // Games at the same start time together (12:00, 1:45, ...), with the time and its timing on top.
  const plural = (n) => `${n} game${n === 1 ? '' : 's'}`;
  const timeGroups = (list) => {
    const groups = [];
    for (const g of list) {
      const last = groups[groups.length - 1];
      if (last && last.date === g.date && last.time === g.time) last.games.push(g);
      else groups.push({ date: g.date, time: g.time, games: [g] });
    }
    return groups.map((grp) => `
      <div class="q-time ph-${grp.games[0].phase}">
        <div class="q-time-head">
          <span class="q-time-label">${fmtTime(grp.time)}</span>
          ${phaseChip(grp.games[0])}
          <span class="q-time-count muted small">${plural(grp.games.length)}</span>
        </div>
        <div class="q-time-rows">${grp.games.map(row).join('')}</div>
      </div>`).join('');
  };

  const earlierDays = [...new Set(shownEarlier.map((g) => g.date))];
  return {
    html: `
      <div class="head">
        <div><h1>Queue</h1><div class="muted">${isToday ? 'Today, ' : ''}${fmtDate(date, { weekday: 'long', month: 'long', day: 'numeric' })}</div></div>
        <div class="actions">
          <a class="btn btn-light" href="#/queue?date=${addDays(date, -1)}" title="Previous day">&larr;</a>
          <input type="date" value="${date}" data-change="date" style="width:auto">
          <a class="btn btn-light" href="#/queue?date=${addDays(date, 1)}" title="Next day">&rarr;</a>
          ${isToday ? '' : '<a class="btn btn-light" href="#/queue">Today</a>'}
        </div>
      </div>
      <div class="queue-bar">
        <label class="check"><input type="checkbox" data-change="onlySigned" ${onlySigned ? 'checked' : ''}> Only games with waivers${hidden ? ` <span class="muted">(${hidden} hidden)</span>` : ''}</label>
        <div class="legend">
          <span><i class="dot full"></i>All signed <b>${counts.full}</b></span>
          <span><i class="dot partial"></i>Some signed <b>${counts.partial}</b></span>
          <span><i class="dot none"></i>None yet <b>${counts.none}</b></span>
        </div>
      </div>

      <section class="q-section">
        <h2 class="q-heading">${isToday ? 'Today' : fmtDate(date, { weekday: 'long', month: 'short', day: 'numeric' })} <span class="muted">${shown.length}</span></h2>
        ${shown.length ? timeGroups(shown) : `<div class="panel empty-state">${games.length ? 'Every game here is still waiting for waivers. Untick "Only games with waivers" to see them.' : `Nothing to complete ${isToday ? 'today' : 'on this day'}${isToday && earlier.length ? ' (but see the earlier games below)' : ''}.`}</div>`}
      </section>

      ${isToday && earlier.length ? `
      <section class="q-section q-earlier">
        <div class="q-heading-row">
          <h2 class="q-heading">Not completed from earlier days <span class="count-pill">${earlier.length}</span></h2>
          ${emptyEarlier ? `<button type="button" class="btn-light btn-sm" data-act="clearEmpty">Clear ${emptyEarlier} with no waivers</button>` : ''}
        </div>
        <p class="muted small" style="margin:-4px 0 12px">Complete these so the teams get their photos and the stats and leaderboard are right. No-shows and test bookings: delete them.</p>
        ${earlierDays.map((d) => `
          <h3 class="q-day">${fmtDate(d, { weekday: 'long', month: 'short', day: 'numeric' })}</h3>
          ${timeGroups(shownEarlier.filter((g) => g.date === d))}`).join('')}
        ${!shownEarlier.length ? '<p class="muted small">They all have no waivers (hidden by "Only games with waivers").</p>' : ''}
      </section>` : ''}

      <p class="muted small q-foot">Teams only get their photos once you press <b>Complete</b>: that's when ${after}. A game counts as overdue ${Number(data.gameMinutes)} minutes after it starts, plus a little grace time.</p>
      ${!activeGms.length ? '<p class="muted small" data-admin>Tip: add your game masters under Setup &rarr; Lists.</p>' : ''}`,
    after() {
      // Keep the timing up to date (playing → ready → overdue) unless someone is mid-entry.
      const main = document.getElementById('main');
      main.querySelectorAll('.queue-row').forEach((f) => f.addEventListener('input', () => { f.dataset.dirty = '1'; }));
      main.querySelectorAll('.q-notes').forEach((d) => d.addEventListener('toggle', () => {
        const id = Number(d.dataset.id);
        if (d.open) openNotes.add(id); else openNotes.delete(id);
      }));
      pageInterval(() => {
        if (document.getElementById('modal').open || main.querySelector('.queue-row[data-dirty]') || main.contains(document.activeElement) && document.activeElement.matches('input, select')) return;
        reload();
      }, 60_000);
    },
    changes: {
      date(el) { if (el.value) location.hash = `#/queue?date=${el.value}`; },
      onlySigned(el) { store.set('queue.onlySigned', el.checked ? '1' : '0'); reload(); },
    },
    actions: {
      photos(d) { return openPhotosModal(Number(d.id)); },
      async removeGame(d) {
        const g = all.find((x) => String(x.id) === d.id);
        const booked = Boolean(g.booking_ref);
        const msg = g.players
          ? `Delete ${g.room_name} at ${fmtTime(g.time)}? It has ${g.players} signed waiver${g.players === 1 ? '' : 's'}: the game is cancelled (left out of the queue and stats) and the waivers stay attached to it. If someone signs for it again, it comes back.`
          : booked
            ? `Delete ${g.room_name} at ${fmtTime(g.time)}? It came from a booking, so it's cancelled rather than erased (the booking sync would bring it back otherwise).`
            : `Delete ${g.room_name} at ${fmtTime(g.time)}?`;
        if (!(await confirmBox(msg, 'Delete'))) return;
        const r = await POST(`/games/${g.id}/remove`);
        toast(r.deleted ? 'Game deleted' : 'Game cancelled');
        refreshQueueBadge();
        reload();
      },
      async clearEmpty() {
        if (!(await confirmBox(`Clear the ${emptyEarlier} earlier game${emptyEarlier === 1 ? '' : 's'} nobody signed a waiver for? Booked ones are cancelled (kept for the record), walk-in ones deleted.`, 'Clear'))) return;
        const r = await POST('/queue/clear-empty');
        toast(`Cleared ${r.deleted + r.cancelled} game${r.deleted + r.cancelled === 1 ? '' : 's'}`);
        refreshQueueBadge();
        reload();
      },
    },
    forms: {
      async complete(f) {
        const d = formData(f);
        if (d.escaped === '') return toast('Choose whether they escaped.', true);
        const secs = d.min === '' && d.sec === '' ? null : Number(d.min || 0) * 60 + Number(d.sec || 0);
        const r = await PUT(`/games/${f.dataset.id}`, {
          status: 'completed', escaped: d.escaped === '1', escape_seconds: secs, clues: d.clues, gamemaster_id: d.gamemaster_id,
          send: { email: Boolean(d.send_email), social: Boolean(d.send_social), review: Boolean(d.send_review) },
        });
        const hadPhotos = all.find((x) => String(x.id) === f.dataset.id)?.photos;
        const grp = f.closest('.q-time');
        f.remove();
        const left = grp ? grp.querySelectorAll('.queue-row').length : 1;
        if (grp && !left) grp.remove();
        else if (grp) grp.querySelector('.q-time-count').textContent = plural(left);
        refreshQueueBadge();
        const out = [r.autoSent && 'photos', r.autoPosted && hadPhotos && 'social post', r.reviewRequested && 'review request'].filter(Boolean);
        toast(out.length ? `Game completed. Sending the ${out.join(', ').replace(/, ([^,]*)$/, ' and $1')}.`
          : d.send_email && !hadPhotos ? 'Game completed. No photos yet: add them on the game page to send the results.' : 'Game completed');
      },
    },
  };
}

// ---------- Games ----------

async function gamesPage({ q }) {
  const today = ctx.me.today;
  const from = q.get('from') || addDays(today, -14), to = q.get('to') || addDays(today, 7);
  const qs = new URLSearchParams({ from, to, room: q.get('room') || '', status: q.get('status') || '', q: q.get('q') || '' });
  const [games, rooms] = await Promise.all([GET(`/games?${qs}`), GET('/rooms')]);
  return {
    html: `
      <div class="head"><div><h1>Games</h1><div class="muted">${games.length} game${games.length === 1 ? '' : 's'}</div></div>
        <div class="actions"><button data-act="newGame">+ New game</button></div></div>
      <form class="panel inline" data-form="filter">
        <label>From <input type="date" name="from" value="${from}"></label>
        <label>To <input type="date" name="to" value="${to}"></label>
        <select name="room"><option value="">All rooms</option>${rooms.map((r) => opt(r.id, r.name, q.get('room'))).join('')}</select>
        <select name="status"><option value="">Any status</option>${opt('open', 'Open', q.get('status'))}${opt('completed', 'Completed', q.get('status'))}${opt('cancelled', 'Cancelled', q.get('status'))}</select>
        <input type="search" name="q" placeholder="Team name" value="${esc(q.get('q') || '')}" style="width:160px">
        <button type="submit">Filter</button>
      </form>
      <div class="table-wrap"><table>
        <thead><tr><th>Date</th><th>Time</th><th>Room</th><th>Team</th><th>Players</th><th>Result</th><th>GM</th></tr></thead>
        <tbody>${games.map((g) => `
          <tr class="click" data-href="#/games/${g.id}">
            <td class="nowrap">${fmtDate(g.date)}</td><td class="nowrap">${fmtTime(g.time)}</td><td>${esc(g.room_name || '')}</td>
            <td>${esc(g.team_name)}${!g.team_name && g.booked_by ? `<span class="muted">${esc(g.booked_by)}</span>` : ''}</td>
            <td class="nowrap">${g.players}${g.booked_players ? ` / ${g.booked_players}` : ''}</td>
            <td>${statusTag(g)} ${g.escape_seconds != null ? `<span class="muted small">${fmtDuration(g.escape_seconds)}</span>` : ''}</td>
            <td>${esc(g.gamemaster_name || '')}</td>
          </tr>`).join('') || '<tr><td colspan="7" class="empty-state">No games in this range.</td></tr>'}</tbody>
      </table></div>`,
    forms: {
      filter(f) { location.hash = `#/games?${new URLSearchParams(formData(f))}`; },
    },
    actions: {
      newGame() { newGameModal(rooms); },
    },
  };
}

export function newGameModal(rooms, { date = ctx.me.today, onCreated } = {}) {
  modal(`
    <h2>New game</h2>
    <form>
      <label class="f"><span>Room</span><select name="room_id" required>${rooms.filter((r) => r.active).map((r) => opt(r.id, r.name)).join('')}</select></label>
      <div class="row">
        <label class="f"><span>Date</span><input type="date" name="date" value="${date}" required></label>
        <label class="f"><span>Time</span><input type="time" name="time" required></label>
      </div>
      <div class="modal-actions"><button type="button" class="btn-light" data-mact="close">Cancel</button><button type="submit">Create</button></div>
    </form>`, {
    async submit(f, close) {
      const d = formData(f);
      const r = await POST('/games', { room_id: Number(d.room_id), date: d.date, time: d.time });
      close();
      if (onCreated) onCreated(r.id);
      else navigate(`#/games/${r.id}`);
    },
  });
}

// ---------- team photos (game page, and the pop-up from the queue) ----------

function socialRow(g) {
  const so = g.social;
  if (!so) return '';
  if (!so.connected) {
    return `<div class="results-row" data-admin><div><b>Instagram &amp; Facebook</b>
      <div class="small muted">Not connected. Connect under <a href="#/setup/social">Setup &rarr; Social media</a> to post team photos and tag players.</div></div></div>`;
  }
  const info = so.info || {};
  const links = [info.instagram?.url && `<a href="${esc(info.instagram.url)}" target="_blank" rel="noopener">Instagram &#8599;</a>`,
    info.facebook?.url && `<a href="${esc(info.facebook.url)}" target="_blank" rel="noopener">Facebook &#8599;</a>`].filter(Boolean).join(' &middot; ');
  const errors = [info.instagram?.error && `Instagram: ${info.instagram.error}`, info.facebook?.error && `Facebook: ${info.facebook.error}`].filter(Boolean);
  let line;
  if (so.postedAt) line = `Posted ${fmtStamp(so.postedAt)}${links ? ` &middot; ${links}` : ''}${info.tagged?.length ? ` &middot; tagged ${info.tagged.map((h) => `@${esc(h)}`).join(' ')}` : ''}${info.instagram?.tagsDropped ? ' (Instagram refused the tags)' : ''}.`;
  else if (so.optedOut) line = "Won't be posted: someone in this group asked not to be posted on social media.";
  else if (so.blocked) line = esc(so.blocked);
  else if (so.autoPost && g.status !== 'completed') line = 'Posts by itself when this game is completed.';
  else line = 'Not posted yet.';
  if (!so.postedAt && info.skipped) line += ` <span class="muted">(Auto-post skipped: ${esc(info.skipped)})</span>`;
  const where = [so.instagram && (so.igUsername ? `@${esc(so.igUsername)}` : 'Instagram'), so.facebook && esc(so.pageName || 'Facebook')].filter(Boolean).join(' and ');
  return `
    <div class="results-row">
      <div><b>Instagram &amp; Facebook</b> ${so.postedAt ? '<span class="tag ok">posted</span>' : so.optedOut ? '<span class="tag warn">opted out</span>' : ''}
        <div class="small muted">${line}${errors.length ? `<br><span class="tag danger">failed</span> ${esc(errors.join(' / '))}` : ''}
          ${!so.postedAt && so.handles?.length && !so.blocked ? `<br>Will tag ${so.handles.map((h) => `@${esc(h)}`).join(' ')}.` : ''}</div>
      </div>
      <button data-act="postSocial" ${so.blocked ? 'disabled' : ''} title="Posts to ${where}">${so.postedAt ? 'Post again' : 'Post now'}</button>
    </div>`;
}

// inModal: buttons use data-mact (handled by the modal), and the email/social rows are left out.
function photosPanel(g, { inModal = false } = {}) {
  const act = inModal ? 'data-mact' : 'data-act';
  const borders = g.borderStyle !== 'none';
  const img = (p, size) => `/api/admin/photos/${p.id}/image?border=${borders && p.use_border ? 1 : 0}${size ? `&size=${size}` : ''}&k=${g.overlayKey}${p.v ? `&v=${p.v}` : ''}`;
  const names = g.recipients.map((r) => `<span title="${esc(r.email)}">${esc(r.name)}${r.reason === 'parent' ? ' (parent)' : ''}</span>`).join(', ');
  let sendNote;
  if (!g.mailConfigured) sendNote = 'Email sending isn\'t set up yet (Setup &rarr; Email).';
  else if (g.results_sent_at) sendNote = `Sent ${fmtStamp(g.results_sent_at)}.`;
  else if (g.status !== 'completed' && g.autoSend) sendNote = 'Sends by itself when this game is completed, if it has photos.';
  else sendNote = 'Not sent yet.';
  return `
    <div class="${inModal ? '' : 'panel'}" id="photos-panel">
      <div class="head" style="margin-bottom:12px">
        <div>${inModal ? `<h2 style="margin:0">${esc(g.room_name || 'Game')} &middot; ${fmtTime(g.time)}</h2><div class="muted small">${g.team_name ? `"${esc(g.team_name)}" &middot; ` : ''}${g.photoList.length} photo${g.photoList.length === 1 ? '' : 's'}</div>`
          : `<h2 style="margin:0">Team photos (${g.photoList.length})</h2>`}</div>
        <div class="actions">
          <button class="btn-light" ${act}="uploadPhotos">Upload photos</button>
          ${g.googleConnected ? `<button class="btn-light" ${act}="googlePhotos">Add from Google Photos</button>` : '<a class="btn btn-light" href="#/setup/photos" data-admin>Connect Google Photos</a>'}
        </div>
      </div>
      <div class="photo-grid">
        ${g.photoList.map((p) => `
          <div class="photo-card ${p.selected ? '' : 'off'}">
            <a href="${img(p)}" target="_blank" rel="noopener" title="Open full size"><img src="${img(p, 'thumb')}" alt="Team photo" loading="lazy"></a>
            <button type="button" class="photo-edit ${p.edited ? 'edited' : ''}" ${act}="editPhoto" data-id="${p.id}" title="Crop it, zoom it or add space around it">${ICON.crop} ${p.edited ? 'Edited' : 'Edit'}</button>
            <div class="photo-tools">
              ${borders ? `<label class="check small"><input type="checkbox" data-change="photoBorder" data-id="${p.id}" ${p.use_border ? 'checked' : ''}> Border</label>` : ''}
              <label class="check small" title="Include in the results email and social posts"><input type="checkbox" data-change="photoSelected" data-id="${p.id}" ${p.selected ? 'checked' : ''}> Share</label>
              <a class="small" href="${img(p)}&download=1" title="Download">Save</a>
              <button class="link small" ${act}="rmPhoto" data-id="${p.id}" style="color:var(--danger)">Delete</button>
            </div>
          </div>`).join('')}
        <div class="photo-drop" id="photo-drop">Drop photos here<br><span class="small muted">or click to choose</span></div>
      </div>
      <div id="photo-status" class="small" style="margin-top:8px"></div>
      ${inModal ? `<p class="muted small" style="margin:14px 0 0">Photos ticked "Share" go in the results email${g.social?.autoPost && !g.social.optedOut ? ' and the Instagram/Facebook post' : ''} when the game is completed.${g.social?.connected && g.social.optedOut ? ' Someone in this group asked not to be posted on social media, so these stay off Instagram and Facebook.' : ''}</p>
        <div class="modal-actions"><button type="button" ${act}="close">Done</button></div>` : `
      <div class="results-row">
        <div>
          <b>Results email</b> ${g.results_sent_at ? '<span class="tag ok">sent</span>' : ''}
          <div class="small muted">${sendNote} ${g.recipients.length ? `Goes to ${g.recipients.length}: ${names}.` : 'Nobody on this team asked for the team photo email (or has an email address).'}
            ${g.tips ? `Includes "${esc(g.tips.heading)}".` : ''}</div>
        </div>
        <button data-act="sendResults" ${g.mailConfigured && g.recipients.length ? '' : 'disabled'}>${g.results_sent_at ? 'Send again' : 'Send results email'}</button>
      </div>
      ${socialRow(g)}
      ${g.ratings?.length ? `<div class="results-row"><div><b>Guest ratings</b>
        <div class="small">${g.ratings.filter((x) => x.stars).map((x) => `<span class="rating-pill" title="${esc(x.email || '')}"><span class="stars-cell">${'★'.repeat(x.stars)}${'☆'.repeat(5 - x.stars)}</span> ${esc(x.first_name || x.email || '')}${x.site_clicked ? ' <span class="muted">(went to review)</span>' : ''}</span>`).join(' ') || '<span class="muted">Asked, no ratings yet.</span>'}</div>
        ${g.ratings.filter((x) => x.feedback).map((x) => `<blockquote class="feedback-quote">"${esc(x.feedback)}" <span class="muted small">- ${esc(x.first_name || x.email || '')}</span></blockquote>`).join('')}
      </div></div>` : ''}`}
    </div>`;
}

async function uploadPhotoFiles(gameId, files, onDone = reload) {
  const status = document.getElementById('photo-status');
  const list = [...files].filter((f) => f.type.startsWith('image/') || /\.(hei[cf]|jpe?g|png|webp)$/i.test(f.name));
  if (!list.length) return;
  let done = 0;
  const errors = [];
  for (const f of list) {
    if (status) status.textContent = `Uploading ${done + 1} of ${list.length}...`;
    try {
      await POST(`/games/${gameId}/photos`, { dataUrl: await readImage(f, 2400, true) });
      done++;
    } catch (err) {
      errors.push(err.message);
    }
  }
  if (errors.length) toast(errors[0], true);
  if (done) { toast(`${done} photo${done === 1 ? '' : 's'} added`); await onDone(); } else if (status) status.textContent = '';
}

// Opens Google's picker in a new window, waits for "Done", then copies the picked photos in.
async function pickFromGoogle(gameId, onDone = reload) {
  const say = (html) => { const el = document.getElementById('photo-status'); if (el) el.innerHTML = html; };
  const popup = window.open('about:blank', 'gphotos', 'width=1100,height=800'); // must open during the click
  let session;
  try {
    session = await POST('/google/sessions');
  } catch (err) {
    popup?.close();
    throw err;
  }
  if (popup) popup.location.href = session.pickerUri; else window.open(session.pickerUri, '_blank');
  say('Pick the photos in the Google Photos window, then press <b>Done</b> there. Waiting...');
  const started = Date.now();
  let closedPolls = 0;
  while (Date.now() - started < 20 * 60_000) {
    await new Promise((r) => setTimeout(r, session.pollSeconds * 1000));
    const st = await GET(`/google/sessions/${encodeURIComponent(session.id)}`);
    if (st.done) {
      say('Copying your photos from Google Photos...');
      const r = await POST(`/google/sessions/${encodeURIComponent(session.id)}/import`, { gameId: Number(gameId) });
      if (r.errors?.length) toast(r.errors[0], true);
      toast(r.added ? `${r.added} photo${r.added === 1 ? '' : 's'} added from Google Photos` : 'No new photos were picked.');
      await onDone();
      return;
    }
    if (st.expired) break;
    if (popup && popup.closed && ++closedPolls > 3) break; // window closed without picking
  }
  say('Google Photos picking was cancelled.');
}

// Drag-and-drop + click-to-choose on the photo panel.
function bindPhotoDrop(gameId, onDone) {
  const panel = document.getElementById('photos-panel');
  const drop = document.getElementById('photo-drop');
  if (!panel || !drop) return;
  drop.addEventListener('click', async () => uploadPhotoFiles(gameId, await pickFiles(), onDone).catch((err) => toast(err.message, true)));
  panel.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  panel.addEventListener('dragleave', (e) => { if (!panel.contains(e.relatedTarget)) drop.classList.remove('over'); });
  panel.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    uploadPhotoFiles(gameId, e.dataTransfer.files, onDone).catch((err) => toast(err.message, true));
  });
}

async function photoChange(el, after) {
  if (el.dataset.change === 'photoBorder') { await PUT(`/photos/${el.dataset.id}`, { use_border: el.checked }); await after(); }
  if (el.dataset.change === 'photoSelected') { await PUT(`/photos/${el.dataset.id}`, { selected: el.checked }); el.closest('.photo-card').classList.toggle('off', !el.checked); }
}

// The photo panel in a pop-up, so photos can be added straight from the queue.
async function openPhotosModal(gameId) {
  const dlg = document.getElementById('modal');
  const body = document.getElementById('modal-body');
  let changed = false;
  const refresh = async () => {
    changed = true;
    const g = await GET(`/games/${gameId}`);
    body.innerHTML = photosPanel(g, { inModal: true });
    bindPhotoDrop(gameId, refresh);
  };
  const actions = {
    uploadPhotos: async () => uploadPhotoFiles(gameId, await pickFiles(), refresh),
    googlePhotos: () => pickFromGoogle(gameId, refresh),
    async rmPhoto(d) {
      if (!window.confirm('Delete this photo?')) return;
      await DEL(`/photos/${d.id}`);
      await refresh();
    },
    // The editor takes over this pop-up, then comes back to the photos.
    editPhoto: (d) => openPhotoEditor(Number(d.id), { onSaved: () => { changed = true; }, onBack: show }),
  };
  async function show() {
    const g = await GET(`/games/${gameId}`);
    modal(photosPanel(g, { inModal: true }), actions);
    bindPhotoDrop(gameId, refresh);
  }
  await show();
  dlg.classList.add('wide');
  body.onchange = (e) => {
    const el = e.target.closest('[data-change]');
    if (el) photoChange(el, refresh).then(() => { changed = true; }).catch((err) => toast(err.message, true));
  };
  dlg.addEventListener('close', () => {
    dlg.classList.remove('wide');
    body.onchange = null;
    if (changed) reload();
  }, { once: true });
}

async function gamePage({ params }) {
  const id = params[0];
  const [g, rooms, gms] = await Promise.all([GET(`/games/${id}`), GET('/rooms'), GET('/gamemasters')]);
  const minorsCount = g.participants.filter((p) => p.is_minor).length;
  return {
    html: `
      <div class="head">
        <div><a href="#/games" class="small">&larr; Games</a>
          <h1>${esc(g.room_name || 'Game')} &middot; ${fmtTime(g.time)}</h1>
          <div class="muted">${fmtDate(g.date, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })} &nbsp; ${statusTag(g)}
            ${g.status === 'completed' && g.completed_at ? `<span class="small">completed ${fmtStamp(g.completed_at)}${g.completedBy ? ` by ${esc(g.completedBy.name || g.completedBy.username)}` : g.completed_by_name ? ` by ${esc(g.completed_by_name)}` : ''}</span>` : ''}
            ${g.rank ? `<span class="tag brand">#${g.rank.position} of ${g.rank.total} ${esc(g.rank.label.toLowerCase())}</span>` : ''}
            ${g.leaderboard_hidden ? '<span class="tag">hidden from leaderboard</span>' : ''}
            ${g.publicUrl ? ` &nbsp; <a href="${esc(g.publicUrl)}" target="_blank" rel="noopener">Public game page &#8599;</a>` : ''}</div>
        </div>
        <div class="actions">${g.participants.length || g.booking ? '' : '<button class="btn-danger" data-act="deleteGame">Delete game</button>'}</div>
      </div>
      ${g.booking ? `
        <div class="panel">
          <div class="head" style="margin-bottom:6px"><h2 style="margin:0">Booking</h2>
            <span>${g.booking.players ? `<span class="tag ${g.participants.length >= g.booking.players ? 'ok' : 'warn'}">${g.participants.length} of ${g.booking.players} signed</span>` : ''}</span></div>
          <div class="grid2" style="gap:8px">
            <div class="small">
              <b>${esc(g.booking.customer_name || 'Unknown')}</b>${g.booking.players ? ` &middot; ${g.booking.players} players` : ''}<br>
              ${g.booking.customer_email ? `${esc(g.booking.customer_email)}<br>` : ''}${g.booking.customer_phone ? `${esc(g.booking.customer_phone)}<br>` : ''}
              <span class="muted">From ${esc(g.booking.source)}${g.booking.ref ? ` &middot; ref ${esc(g.booking.ref)}` : ''}${g.booking.invited_at ? ` &middot; waiver link emailed ${fmtStamp(g.booking.invited_at)}` : ''}</span>
              ${g.booking.invite_error ? `<br><span class="tag danger">invite failed</span> <span class="muted">${esc(g.booking.invite_error)}</span>` : ''}
            </div>
            <div>
              <div class="f-label">This group's waiver link</div>
              <span class="code">${esc(g.booking.groupLink)}</span>
              <div class="actions">
                <button class="btn-light btn-sm" data-act="copyLink" data-url="${esc(g.booking.groupLink)}">Copy link</button>
                ${g.booking.customer_email ? `<button class="btn-sm" data-act="invite" ${g.mailConfigured ? '' : 'disabled title="Email sending is not set up yet"'}>${g.booking.invited_at ? 'Re-send' : 'Email'} to booker</button>` : '<span class="muted small">No email for this booking (calendar bookings don\'t include one).</span>'}
              </div>
            </div>
          </div>
        </div>` : ''}
      ${g.insights?.people?.length ? `
        <div class="panel heads-up">
          <div class="head" style="margin-bottom:10px"><h2 style="margin:0">Heads-up for the game master</h2>${g.insights.summary ? `<span class="muted small">${esc(g.insights.summary)}</span>` : ''}</div>
          ${g.insights.notes?.length ? `<div class="gm-notes"><div class="f-label">${ICON.note} From the group</div>${notesList(g.insights.notes)}</div>` : ''}
          ${g.insights.tidbits.length ? `<div class="tidbits">${g.insights.tidbits.map(tidbitChip).join('')}</div>`
            : g.insights.notes?.length ? '' : '<p class="muted" style="margin:0">Nothing special to know: nobody here has a history with us yet.</p>'}
          ${g.insights.people.some((p) => p.notSigned) ? `<p class="muted small" style="margin:10px 0 0">Booked by ${g.insights.people.filter((p) => p.notSigned).map((p) => `<a href="#/customers/${p.id}">${esc(p.name)}</a>`).join(', ')} (matched by the booking's email; hasn't signed yet).</p>` : ''}
        </div>` : ''}
      ${photosPanel(g)}
      <div class="grid2">
        <div class="panel">
          <h2>Players (${g.participants.length}${minorsCount ? `, ${minorsCount} minor${minorsCount === 1 ? '' : 's'}` : ''})</h2>
          ${g.participants.length ? `<div class="table-wrap"><table>
            <thead><tr><th>Name</th><th>Waiver</th><th></th></tr></thead>
            <tbody>${g.participants.map((p) => `
              <tr>
                <td><a href="#/customers/${p.id}">${esc(p.first_name)} ${esc(p.last_name)}</a>
                  ${p.is_minor ? `<span class="tag brand">minor</span><br><span class="muted small">signed by ${esc(p.guardian_first || '')} ${esc(p.guardian_last || '')}</span>` : `<br><span class="muted small">${esc(p.email || '')}</span>`}
                  ${p.social_opt_out ? '<span class="tag warn" title="Asked not to be posted on social media">no social</span>' : ''}
                  ${(() => { const facts = g.insights?.people?.find((x) => x.id === p.id)?.facts || []; return facts.length ? `<div class="person-facts">${facts.map((f) => `<span>${esc(f.icon)} ${esc(f.text)}</span>`).join('')}</div>` : ''; })()}</td>
                <td>${p.signature_uid ? `<a href="/api/admin/signatures/${esc(p.signature_uid)}/pdf" target="_blank" rel="noopener">View PDF</a>` : '<span class="tag danger">no waiver</span>'}</td>
                <td class="right nowrap">
                  <button class="btn-light btn-sm" data-act="move" data-cid="${p.id}">Move</button>
                  <button class="btn-light btn-sm" data-act="remove" data-cid="${p.id}">Remove</button>
                </td>
              </tr>`).join('')}</tbody></table></div>` : '<p class="muted">Nobody has signed for this game yet.</p>'}
          <h3>Add a player</h3>
          <form class="inline" data-form="findPlayer">
            <input type="search" name="q" placeholder="Name or email of someone who has signed" style="flex:1;min-width:200px">
            <button type="submit" class="btn-light">Find</button>
          </form>
          <div id="player-results"></div>
        </div>
        <form class="panel" data-form="save">
          <h2>Game details</h2>
          <div class="row">
            <label class="f"><span>Room</span><select name="room_id">${rooms.map((r) => opt(r.id, r.name, g.room_id)).join('')}</select></label>
            <label class="f"><span>Date</span><input type="date" name="date" value="${g.date}"></label>
            <label class="f"><span>Time</span><input type="time" name="time" value="${g.time}"></label>
          </div>
          <label class="f"><span>Team name</span><input type="text" name="team_name" maxlength="40" value="${esc(g.team_name)}"></label>
          <div class="row">
            <label class="f"><span>Escaped?</span><select name="escaped"><option value="">Not set</option>${opt('1', 'Yes', g.escaped)}${opt('0', 'No', g.escaped)}</select></label>
            <label class="f"><span>Time (min:sec)</span>${mmssInputs(g.escape_seconds)}</label>
            <label class="f"><span>Clues</span><select name="clues">${clueOptions(g.clues)}</select></label>
          </div>
          <div class="row">
            <label class="f"><span>Game master</span><select name="gamemaster_id"><option value="">None</option>${gms.map((m) => opt(m.id, m.name, g.gamemaster_id)).join('')}</select></label>
            <label class="f"><span>Player count override</span><input type="number" name="player_count_override" min="0" max="100" value="${g.player_count_override ?? ''}" placeholder="${g.participants.length}"></label>
            <label class="f"><span>Status</span><select name="status">${opt('open', 'Open (in queue)', g.cancelled_at ? '' : g.status)}${opt('completed', 'Completed', g.cancelled_at ? '' : g.status)}${opt('cancelled', 'Cancelled', g.cancelled_at ? 'cancelled' : '')}</select></label>
          </div>
          <label class="f"><span>Notes</span><textarea name="notes">${esc(g.notes)}</textarea></label>
          <label class="check"><input type="checkbox" name="leaderboard_hidden" ${g.leaderboard_hidden ? 'checked' : ''}> Hide this game from the public leaderboard</label>
          ${g.booking_ref ? `<p class="muted small">Booking ${esc(g.booking_ref)}${g.booked_by ? ` by ${esc(g.booked_by)}` : ''}${g.booked_players ? `, ${g.booked_players} players booked` : ''}</p>` : ''}
          <button type="submit">Save</button>
        </form>
      </div>`,
    forms: {
      async save(f) {
        const d = formData(f);
        const secs = d.min === '' && d.sec === '' ? null : Number(d.min || 0) * 60 + Number(d.sec || 0);
        await PUT(`/games/${id}`, {
          room_id: d.room_id, date: d.date, time: d.time, team_name: d.team_name,
          escaped: d.escaped === '' ? null : d.escaped === '1', escape_seconds: secs, clues: d.clues,
          gamemaster_id: d.gamemaster_id, player_count_override: d.player_count_override, status: d.status, notes: d.notes,
          leaderboard_hidden: d.leaderboard_hidden,
        });
        toast('Saved');
        reload();
      },
      async findPlayer(f) {
        const term = f.q.value.trim();
        if (!term) return;
        const r = await GET(`/customers?q=${encodeURIComponent(term)}`);
        const box = document.getElementById('player-results');
        box.innerHTML = r.rows.length ? `<div class="table-wrap" style="margin-top:8px"><table><tbody>${r.rows.slice(0, 10).map((c) => `
          <tr><td>${esc(c.first_name)} ${esc(c.last_name)} ${c.is_minor ? '<span class="tag brand">minor</span>' : ''}<br><span class="muted small">${esc(c.email || '')}</span></td>
          <td class="right"><button class="btn-sm" data-act="add" data-cid="${c.id}">Add</button></td></tr>`).join('')}</tbody></table></div>`
          : '<p class="muted small">No one found. Only people who have signed a waiver can be added.</p>';
      },
    },
    after() { bindPhotoDrop(id, reload); },
    changes: {
      photoBorder: (el) => photoChange(el, reload),
      photoSelected: (el) => photoChange(el, reload),
    },
    actions: {
      async uploadPhotos() { await uploadPhotoFiles(id, await pickFiles()); },
      googlePhotos() { return pickFromGoogle(id); },
      editPhoto(d) { return openPhotoEditor(Number(d.id), { onSaved: reload }); },
      async rmPhoto(d) {
        if (!(await confirmBox('Delete this photo?', 'Delete'))) return;
        await DEL(`/photos/${d.id}`);
        reload();
      },
      async postSocial(_, btn) {
        const so = g.social;
        const where = [so.instagram && 'Instagram', so.facebook && 'Facebook'].filter(Boolean).join(' and ');
        const tags = so.handles.length ? ` It tags ${so.handles.map((h) => `@${h}`).join(' ')}.` : '';
        if (!(await confirmBox(so.postedAt ? `This was already posted. Post it to ${where} again?` : `Post the shared photos to ${where} now?${tags}`, so.postedAt ? 'Post again' : 'Post'))) return;
        btn.disabled = true;
        btn.textContent = 'Posting...';
        try {
          const r = await POST(`/games/${id}/social`, { again: Boolean(so.postedAt) });
          const failed = [r.info.instagram?.error, r.info.facebook?.error].filter(Boolean);
          toast(failed.length ? `Posted, but: ${failed[0]}` : 'Posted', Boolean(failed.length));
        } finally {
          reload();
        }
      },
      async sendResults(_, btn) {
        const n = g.recipients.length;
        if (!g.photoList.some((p) => p.selected) && !(await confirmBox('There are no photos in this email. Send it anyway?', 'Send'))) return;
        if (g.results_sent_at && !(await confirmBox(`This was already sent. Send it again to ${n} ${n === 1 ? 'person' : 'people'}?`, 'Send again'))) return;
        btn.disabled = true;
        try {
          const r = await POST(`/games/${id}/results`);
          toast(`Results email sent to ${r.sent} ${r.sent === 1 ? 'person' : 'people'}${r.failed?.length ? ` (${r.failed.length} failed)` : ''}`, Boolean(r.failed?.length));
          reload();
        } finally {
          btn.disabled = false;
        }
      },
      async add(d) {
        await POST(`/games/${id}/players`, { customerId: Number(d.cid) });
        toast('Player added');
        reload();
      },
      async remove(d) {
        if (!(await confirmBox('Remove this player from the game? Their signed waiver stays on their customer record.', 'Remove'))) return;
        await DEL(`/games/${id}/players/${d.cid}`);
        reload();
      },
      move(d) {
        modal(`
          <h2>Move player to another game</h2>
          ${g.nearby.length ? `<form><label class="f"><span>Game</span><select name="to">${g.nearby.map((n) => opt(n.id, `${fmtDate(n.date, { weekday: 'short', month: 'short', day: 'numeric' })} ${fmtTime(n.time)} - ${n.room_name}${n.team_name ? ` "${n.team_name}"` : ''} (${n.players})`)).join('')}</select></label>
            <div class="modal-actions"><button type="button" class="btn-light" data-mact="close">Cancel</button><button type="submit">Move</button></div></form>`
            : '<p>No other games within 3 days. Create the game first (Games &rarr; New game).</p><div class="modal-actions"><button data-mact="close">OK</button></div>'}`, {
          async submit(f, close) {
            await POST(`/games/${id}/players/${d.cid}/move`, { toGameId: Number(f.to.value) });
            close();
            toast('Player moved');
            reload();
          },
        });
      },
      async deleteGame() {
        if (!(await confirmBox('Delete this empty game?', 'Delete'))) return;
        await DEL(`/games/${id}`);
        navigate('#/games');
      },
      async copyLink(d) {
        await navigator.clipboard.writeText(d.url);
        toast('Link copied');
      },
      async invite() {
        await POST(`/bookings/${g.booking.id}/invite`);
        toast('Waiver link emailed to the booker');
        reload();
      },
    },
  };
}

boot();
