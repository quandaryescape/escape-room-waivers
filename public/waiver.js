// Public waiver page. One screen at a time:
// room -> (date) -> time -> been here before? -> (find me) -> who -> (how many minors) -> (guardian playing?) -> form -> team name -> done

import { wording, textOn } from '/theme.js';

const app = document.getElementById('app');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmtTime = (hm) => { const [h, m] = hm.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`; };
const parseYmd = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const fmtDate = (ymd, opts = { weekday: 'short', month: 'short', day: 'numeric' }) => parseYmd(ymd).toLocaleDateString('en-US', { timeZone: 'UTC', ...opts });
const addDays = (ymd, n) => { const d = parseYmd(ymd); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

async function api(path, body) {
  const res = await fetch(`/api/public/${path}`, body
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
    : undefined);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Please try again.'), { field: data.field });
  return data;
}

const params = new URLSearchParams(location.search);
const BOOKING_TOKEN = location.pathname.match(/^\/b\/([\w-]{6,})/)?.[1] || null;
const MODE = BOOKING_TOKEN ? 'booking'
  : ['true', '1'].includes(params.get('justSign')) ? 'justSign'
  : location.pathname.replace(/\/+$/, '') === '/date' ? 'advance'
  : location.pathname.replace(/\/+$/, '') === '/live' ? 'live' : 'kiosk';
// /live is the kiosk with a different first screen: the games starting around now.
// Signing from home (sign-ahead or a booking link): no kiosk timers.
const REMOTE = MODE === 'advance' || MODE === 'booking';

let C = null;          // config from the server
let t = wording();     // guest-facing lines (Setup → Wording)
let S = null;          // this guest's progress
let sigPad = null;
let doneTimer = null;
let lastActivity = Date.now();
const waiverCache = new Map();

const TEAM_A = ['Clever', 'Mighty', 'Sneaky', 'Puzzled', 'Fearless', 'Midnight', 'Curious', 'Cosmic', 'Lucky', 'Sly', 'Brainy', 'Daring', 'Secret', 'Mystery', 'Golden', 'Electric', 'Rogue', 'Turbo', 'Locked-In', 'Unstoppable'];
const TEAM_B = ['Detectives', 'Lockpickers', 'Riddlers', 'Codebreakers', 'Sleuths', 'Escape Artists', 'Owls', 'Raccoons', 'Masterminds', 'Puzzlers', 'Wizards', 'Bandits', 'Unicorns', 'Ninjas', 'Navigators', 'Investigators', 'Llamas', 'Penguins'];
const randomTeam = () => `The ${TEAM_A[Math.floor(Math.random() * TEAM_A.length)]} ${TEAM_B[Math.floor(Math.random() * TEAM_B.length)]}`;

function newState(keepGame = false) {
  const s = { step: null, history: [], room: null, date: null, time: null, checkin: null, who: null, minorCount: 0, guardianPresent: null, result: null, draft: null, sigData: null, detailsOpen: false };
  if (keepGame && S) Object.assign(s, { room: S.room, date: S.date, time: S.time });
  return s;
}

// ---------- navigation ----------

function go(step, { replace = false } = {}) {
  if (S.step === 'form') saveDraft();
  if (S.step && !replace) S.history.push(S.step);
  S.step = step;
  render();
  window.scrollTo({ top: 0 });
}

function back() {
  if (S.step === 'form') saveDraft();
  S.step = S.history.pop() || firstStep();
  render();
}

// Questions shown every time, even when a returning guest's details are collapsed.
// Custom questions aren't saved on the profile, so they're asked every visit too.
const alwaysShown = (q) => !q.builtin || ['gm_note', 'team_photo', 'marketing', 'social_opt_out', 'instagram'].includes(q.key) || q.type === 'attest';

function startOver(keepGame = false) {
  clearInterval(doneTimer);
  const booking = S?.booking;
  // A booking link always stays on its own game.
  S = newState(keepGame || MODE === 'booking');
  S.booking = booking;
  go(keepGame || MODE === 'booking' ? afterGame() : firstStep(), { replace: true });
}

const firstStep = () => (MODE === 'justSign' || MODE === 'booking' ? afterGame() : MODE === 'live' ? 'live' : 'room');
const afterGame = () => (C.waiver.returningCheckin ? 'returning' : 'who');

// ---------- views ----------

const initials = (name) => name.split(/\s+/).filter((w) => /^[A-Za-z0-9]/.test(w) && !/^(the|to|of|at|a)$/i.test(w)).map((w) => w[0]).join('').slice(0, 3).toUpperCase();
const roomPic = (r) => `<span class="pic" ${r.image ? `style="background-image:url('${esc(r.image)}')"` : ''}>${r.image ? '' : esc(initials(r.name))}</span>`;
// "Booked · 3 of 6 signed" under a time.
const bookedLabel = (s) => {
  if (!s.booked) return '';
  if (!s.signed) return t('slotBooked');
  return `${t('slotBooked')} &middot; ${signedLabel(s)}`;
};
const signedLabel = (s) => (s.players ? t('slotSignedOf', { signed: s.signed, players: s.players }) : t('slotSigned', { signed: s.signed }));
const CHEVRON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';

const views = {
  // The live page's first screen: today's games starting around now, grouped by start time.
  async live() {
    S.liveAt = Date.now(); // before loading, so a failed load is retried too
    const L = await api('live');
    const groups = [];
    for (const g of L.games) {
      let group = groups.find((x) => x.time === g.time);
      if (!group) groups.push(group = { time: g.time, minutes: g.minutes, games: [] });
      group.games.push(g);
    }
    const anyBooked = L.games.some((g) => g.booked);
    const when = (m) => (m > 2 ? ['', t('liveStartsIn', { minutes: m })]
      : m >= -2 ? ['now', t('liveStartsNow')]
      : ['past', t('liveStarted', { minutes: -m })]);
    const sub = (g) => (g.team ? [esc(g.team), g.signed ? signedLabel(g) : ''].filter(Boolean).join(' &middot; ') : bookedLabel(g));
    return `
      <h1 class="center">${t('liveHeading')}</h1>
      <p class="muted center">${L.later ? t('liveLater') : groups.length ? t('liveNote') : t('liveNone')}</p>
      ${groups.map((grp) => {
        const [cls, label] = L.later ? ['', ''] : when(grp.minutes);
        return `
        <section class="live-group">
          <div class="live-time"><b>${fmtTime(grp.time)}</b>${label ? `<span class="live-when ${cls}">${label}</span>` : ''}</div>
          <div class="live-games">
            ${grp.games.map((g) => `
              <button class="live-game${anyBooked && !g.booked ? ' open' : ''}" data-act="liveGame" data-room="${g.roomId}" data-name="${esc(g.room)}" data-date="${L.date}" data-time="${g.time}">
                ${roomPic({ name: g.room, image: g.image })}
                <span class="lg-body"><span class="name">${esc(g.room)}</span>${sub(g) ? `<span class="lg-sub">${sub(g)}</span>` : ''}</span>
                <span class="lg-go">${CHEVRON}</span>
              </button>`).join('')}
          </div>
        </section>`;
      }).join('')}
      <p class="center live-other"><button class="btn-link" data-act="liveOther">${t('liveOther')}</button></p>`;
  },

  room() {
    return `
      ${S.history.length ? nav() : ''}
      <h1 class="center">${t('roomHeading')}</h1>
      <div class="rooms">
        ${C.rooms.map((r) => `
          <button class="room" data-act="room" data-id="${r.id}">
            ${roomPic(r)}
            <span class="name">${esc(r.name)}</span>
          </button>`).join('')}
      </div>`;
  },

  date() {
    const days = Array.from({ length: 7 }, (_, i) => addDays(C.today, i));
    const label = (d, i) => (i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : fmtDate(d));
    return `
      ${nav()}
      <h1>${t('dateHeading')}</h1>
      <p class="muted">${t('dateNote')}</p>
      <div class="date-quick">
        ${days.map((d, i) => `<button data-act="date" data-date="${d}" class="${S.date === d ? 'on' : ''}">${label(d, i)}</button>`).join('')}
      </div>
      <div class="field">
        <label for="date-other">${t('dateOther')}</label>
        <input type="date" id="date-other" min="${C.today}" max="${addDays(C.today, C.waiver.advanceDays)}" value="${esc(S.date || '')}">
      </div>
      <button data-act="dateOther">${t('continue')}</button>`;
  },

  async time() {
    const { slots, filtered } = await api(`slots?room=${S.room.id}&date=${S.date}${S.allTimes ? '&all=1' : ''}`);
    const anyBooked = slots.some((s) => s.booked);
    const label = (s) => (s.booked ? `<span class="slot-sub">${bookedLabel(s)}</span>` : '');
    return `
      ${nav()}
      <h1>${t('timeHeading')}</h1>
      <p class="muted">${esc(S.room.name)} &middot; ${fmtDate(S.date, { weekday: 'long', month: 'long', day: 'numeric' })}</p>
      ${slots.length
        ? `<div class="choices">${slots.map((s) => `<button data-act="time" data-time="${s.time}" class="${anyBooked && !s.booked ? 'btn-ghost' : ''}">${fmtTime(s.time)}${label(s)}</button>`).join('')}</div>`
        : `<div class="card soft">${t('noGames')}</div>`}
      ${filtered ? `<p class="center"><button class="btn-link" data-act="allTimes">${t('showAllTimes')}</button></p>` : ''}`;
  },

  returning() {
    const b = S.booking;
    return `
      ${nav()}
      ${b ? `<div class="card soft"><b>${esc(b.room)}</b> &middot; ${fmtDate(b.date)} &middot; ${fmtTime(b.time)}${b.firstName ? `<br><span class="muted small">${esc(b.firstName)}'s booking${b.players ? ` for ${b.players}` : ''}${b.signed ? ` &middot; ${b.signed} signed so far` : ''}</span>` : ''}</div>` : ''}
      <h1>${t('returningHeading')}</h1>
      <p class="muted">${t('returningNote')}</p>
      <div class="choices wide">
        <button data-act="returning" data-v="been">${t('returningYes')}</button>
        <button data-act="returning" data-v="new" class="btn-ghost" style="font-size:18px;padding:18px">${t('returningNo')}</button>
      </div>`;
  },

  lookup() {
    const r = S.lookupResult;
    let results = '';
    if (r && r.matches.length > 1) {
      results = `<h2>${t('whichOne')}</h2><div class="choices wide">${r.matches.map((m, i) => `
        <button data-act="pickMatch" data-i="${i}">${esc(m.customer.first_name)} ${esc(m.customer.last_name)}</button>`).join('')}</div>`;
    } else if (r && !r.matches.length) {
      results = `
        <div class="card soft">
          <p><b>${t('lookupNotFound')}</b> ${t('lookupNotFoundNote')}</p>
          <button data-act="newGuest" class="btn-ghost">${t('continueNew')}</button>
        </div>`;
    }
    return `
      ${nav()}
      <h1>${t('lookupHeading')}</h1>
      <p class="muted">${t('lookupNote')}</p>
      <form data-form="lookup" class="card">
        <div class="field"><label for="lk-email">${t('email')}</label><input type="email" id="lk-email" name="email" autocomplete="email" inputmode="email" required value="${esc(S.lookupEmail || '')}"></div>
        <div class="field"><label for="lk-last">${t('lastName')}</label><input type="text" id="lk-last" name="lastName" autocomplete="family-name" required value="${esc(S.lookupLast || '')}"></div>
        <button type="submit" class="btn-big">${t('lookupButton')}</button>
      </form>
      ${results}`;
  },

  who() {
    if (!C.waiver.minorsEnabled) { S.who = 'adult'; queueMicrotask(() => go('form', { replace: true })); return ''; }
    const hi = S.checkin ? `<p>Hi ${esc(S.checkin.customer.first_name)}!</p>` : '';
    return `
      ${nav()}
      ${hi}
      <h1>${t('whoHeading')}</h1>
      <div class="choices wide">
        <button data-act="who" data-v="adult">${t('whoAdult')}<br><span class="small" style="font-weight:400">${t('whoAdultNote', { age: C.waiver.adultAge })}</span></button>
        <button data-act="who" data-v="minors">${t('whoMinors')}<br><span class="small" style="font-weight:400">${t('whoMinorsNote', { age: C.waiver.adultAge })}</span></button>
      </div>`;
  },

  minorCount() {
    const n = Array.from({ length: C.waiver.maxMinors }, (_, i) => i + 1);
    return `
      ${nav()}
      <h1>${t('minorCountHeading')}</h1>
      <div class="choices nums">${n.map((i) => `<button data-act="minors" data-n="${i}">${i}</button>`).join('')}</div>`;
  },

  guardian() {
    return `
      ${nav()}
      <h1>${t('guardianHeading')}</h1>
      <p class="muted">${t('guardianNote')}</p>
      <div class="choices">
        <button data-act="guardian" data-v="yes">Yes</button>
        <button data-act="guardian" data-v="no">No</button>
      </div>`;
  },

  async form() {
    const w = await loadWaiver();
    const pre = prefill();
    const minorsMode = S.who === 'minors';
    const missing = missingRequired(pre);
    const showSummary = S.checkin && !S.detailsOpen && !missing;
    const c = S.checkin?.customer;
    return `
      ${nav()}
      <h1>${S.checkin ? t('formHeadingReturning', { name: c.first_name }) : t('formHeading')}</h1>
      ${S.room ? `<p class="muted">${esc(S.room.name)} &middot; ${fmtDate(S.date)} &middot; ${fmtTime(S.time)}</p>` : ''}
      <form data-form="sign" novalidate>
        ${showSummary ? `
          <div class="card soft summary">
            <dl>
              <dt>${t('summaryName')}</dt><dd>${esc(c.first_name)} ${esc(c.last_name)}</dd>
              <dt>${t('email')}</dt><dd>${esc(c.email || '')}</dd>
              ${typeof c.onFile?.phone === 'string' ? `<dt>${t('summaryPhone')}</dt><dd>${t('endingIn', { digits: c.onFile.phone })}</dd>` : ''}
            </dl>
            <button type="button" class="btn-ghost" data-act="editDetails">${t('editDetails')}</button>
          </div>` : ''}
        <div id="details" ${showSummary ? 'hidden' : ''}>
          <h2>${minorsMode ? t('guardianDetailsHeading') : t('detailsHeading')}</h2>
          <div class="row2">
            ${input('first_name', t.raw('firstName'), pre.first_name, { required: true, auto: 'given-name' })}
            ${input('last_name', t.raw('lastName'), pre.last_name, { required: true, auto: 'family-name' })}
          </div>
          ${input('email', t.raw('email'), pre.email, { type: 'email', required: C.waiver.emailRequired, auto: 'email' })}
          ${C.questions.filter((q) => !alwaysShown(q)).map((q) => question(q, pre)).join('')}
        </div>
        ${optionalQuestions(pre)}
        ${minorsMode ? minorsSection(pre) : ''}
        <h2>${t('readHeading')}</h2>
        <div class="waiver-text">${paragraphs(w.body)}</div>
        ${minorsMode && w.guardianText ? `<div class="card soft fine" style="margin-top:12px">${paragraphs(w.guardianText)}</div>` : ''}
        <h2>${t('signHeading')}</h2>
        ${w.esignText ? `<p class="fine">${esc(w.esignText)}</p>` : ''}
        <label class="check strong"><input type="checkbox" name="consent" ${pre.consent ? 'checked' : ''}> ${t('consentLabel')}</label>
        <label class="check"><input type="checkbox" name="email_copy" ${pre.email_copy ? 'checked' : ''}> ${t('emailCopyLabel')}</label>
        <div class="field" style="margin-top:16px">
          <div class="label req">${t('signHere')}</div>
          <div class="sig-wrap" id="sig-wrap"><canvas id="sig"></canvas><span class="hint" id="sig-hint">${t('signHint')}</span></div>
          <div class="sig-actions"><button type="button" class="btn-link" data-act="clearSig">${t('clearSignature')}</button></div>
        </div>
        <div id="form-error" class="error" hidden></div>
        <button type="submit" class="btn-big" id="submit-btn">${t('signButton')}</button>
      </form>`;
  },

  team() {
    const g = S.result.game;
    return `
      <h1>${t('teamHeading')}</h1>
      <p>${t('teamQuestion')}</p>
      <form data-form="team" class="card">
        <div class="field">
          <label for="team-name">${t('teamLabel')}</label>
          <input type="text" id="team-name" name="teamName" maxlength="40" required value="${esc(S.teamDraft || '')}" placeholder="${esc(randomTeam())}">
        </div>
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <button type="button" class="btn-ghost" data-act="randomTeam">${t('teamRandom')}</button>
          <button type="submit" style="flex:1">${t('teamSave')}</button>
        </div>
      </form>
      <p class="center"><button class="btn-link" data-act="skipTeam">${t('teamSkip')}</button></p>
      <p class="muted center small">${esc(g.room)} &middot; ${fmtTime(g.time)}</p>`;
  },

  done() {
    const r = S.result;
    const g = r.game;
    const a = r.achievements;
    const stats = (r.stats && r.stats.played > 0
      ? `<div class="stat-row"><div class="stat"><b>${r.stats.played}</b>${t('statPlayed')}</div><div class="stat"><b>${r.stats.escaped || 0}</b>${t('statEscaped')}</div>${a ? `<div class="stat"><b>${a.points}</b>${t('statPoints')}</div>` : ''}</div>` : '')
      + (a && a.earned.length ? `<div class="badges">${a.earned.map((x) => `<span class="badge" title="${esc(x.desc)}">${esc(x.icon)} ${esc(x.name)}</span>`).join('')}</div>` : '');
    const kiosk = !REMOTE;
    const signedCount = (n) => (n === 1 ? t('signedOne') : t('signedMany', { n }));
    const team = (name) => t('teamIs', { team: '\u0000' }).replace('\u0000', `<b>${esc(name)}</b>`);
    if (MODE === 'booking') {
      return `
      <div class="done">
        <div class="tick">&#10003;</div>
        <h1>${t('doneHeading', { name: r.firstName })}</h1>
        <p>${t('doneRemote', { room: g?.room || S.booking?.room || '', date: fmtDate(S.date), time: fmtTime(S.time) })}</p>
        ${g ? `<div class="card soft">${g.teamName ? `${team(g.teamName)}<br>` : ''}<span class="muted small">${signedCount(g.players)}</span></div>` : ''}
        ${r.returning ? `<p>${t('returningThanks')}</p>${stats}` : ''}
        <p class="muted small">${t('doneShareNote')}</p>
        <div class="choices wide" style="margin-top:16px">
          ${navigator.share ? `<button data-act="share">${t('shareButton')}</button>` : ''}
          <button data-act="nextGuest" class="btn-ghost" style="font-size:18px;padding:16px">${t('signAnother')}</button>
        </div>
      </div>`;
    }
    return `
      <div class="done">
        <div class="tick">&#10003;</div>
        <h1>${t('doneHeading', { name: r.firstName })}</h1>
        <p>${t('doneMessage')}</p>
        ${g ? `<div class="card soft"><b>${esc(g.room)}</b> &middot; ${fmtDate(g.date)} &middot; ${fmtTime(g.time)}${g.teamName ? `<br>${team(g.teamName)}` : ''}<br><span class="muted small">${signedCount(g.players)}</span></div>` : ''}
        ${r.returning ? `<p>${t('returningThanks')}</p>${stats}` : ''}
        <div class="choices wide" style="margin-top:24px">
          ${g ? `<button data-act="nextGuest">${t('nextInGroup')}</button>` : ''}
          <button data-act="startOver" class="btn-ghost" style="font-size:18px;padding:16px">${kiosk ? t('startOver') : t('signAnother')}</button>
        </div>
        ${kiosk ? `<p class="muted small" id="countdown"></p>` : ''}
      </div>`;
  },
};

function nav() {
  const backBtn = S.history.length ? `<button class="btn-ghost" data-act="back">&larr; ${t('back')}</button>` : '<span></span>';
  return `<div class="topnav">${backBtn}<button class="btn-reset" data-act="reset">${t('startOver')}</button></div>`;
}

function paragraphs(text) {
  return String(text || '').split(/\n\s*\n/).map((p) => `<p>${esc(p.trim()).replace(/\n/g, '<br>')}</p>`).join('');
}

const helpText = (help) => (help ? `<div class="fine" style="margin-top:4px">${esc(help)}</div>` : '');

function input(name, label, value, { type = 'text', required = false, auto = 'off', extra = '', help = '' } = {}) {
  const id = `f-${name}`;
  return `<div class="field"><label for="${id}" class="${required ? 'req' : ''}">${esc(label)}</label>
    <input type="${type}" id="${id}" name="${name}" value="${esc(value ?? '')}" autocomplete="${auto}" ${type === 'email' ? 'inputmode="email"' : ''} ${type === 'tel' ? 'inputmode="tel"' : ''} ${extra}>${helpText(help)}</div>`;
}

function pills(name, options, value) {
  return `<div class="pills" role="radiogroup">${options.map((o) => {
    const [v, l] = Array.isArray(o) ? o : [o, o];
    return `<label><input type="radio" name="${name}" value="${esc(v)}" ${String(value) === String(v) ? 'checked' : ''}> ${esc(l)}</label>`;
  }).join('')}</div>`;
}

// A returning guest's personal details stay on the server (the check-in only says they're on
// file); left blank, the saved value is kept. Returns the "on file" note, or '' if not on file.
const ON_FILE = ['phone', 'emergency_phone', 'birthdate', 'gender', 'postal_code', 'country', 'state', 'instagram'];
function onFileNote(q) {
  const col = q.type === 'birthday' ? (q.mode === 'birthdate' ? 'birthdate' : null) : (ON_FILE.includes(q.key) ? q.key : null);
  const v = col && q.builtin !== false ? S.checkin?.customer?.onFile?.[col] : null;
  if (!v) return '';
  return typeof v === 'string' ? t.raw('onFilePhone', { digits: v }) : t.raw('onFile');
}

function question(q, pre) {
  const name = `q_${q.key}`;
  const v = pre[name];
  const kept = onFileNote(q);
  if (kept) q = { ...q, required: false, help: q.help ? `${kept} ${q.help}` : kept };
  const req = q.required ? 'req' : '';
  const help = helpText(q.help);
  const check = (label, strong) => `<div class="field" data-q="${name}" style="margin-bottom:8px"><label class="check ${strong ? 'strong' : ''}" style="margin:0"><input type="checkbox" name="${name}" ${v ? 'checked' : ''}> ${esc(label)}</label>${help}</div>`;
  switch (q.type) {
    case 'birthday':
      if (q.mode === 'birthdate') return input(name, t.raw('birthdate'), v, { type: 'date', required: !kept, auto: 'bday', extra: `max="${C.today}"`, help: q.help });
      return check(t.raw('ageCheck', { age: C.waiver.adultAge }));
    case 'gender':
      return `<div class="field" data-q="${name}"><div class="label ${req}">${esc(q.label)}</div>${pills(name, C.genderOptions, v)}${help}</div>`;
    case 'yesno':
      return `<div class="field" data-q="${name}"><div class="label ${req}">${esc(q.label)}</div>${pills(name, [['yes', 'Yes'], ['no', 'No']], v)}${help}</div>`;
    case 'select':
      return `<div class="field"><label for="f-${name}" class="${req}">${esc(q.label)}</label><select id="f-${name}" name="${name}">
        <option value="">Choose...</option>${(q.options || []).map((o) => `<option ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>${help}</div>`;
    case 'referral':
      return `<div class="field"><label for="f-${name}" class="${req}">${esc(q.label)}</label><select id="f-${name}" name="${name}">
        <option value="">Choose...</option>${C.referralSources.map((o) => `<option value="${o.id}" ${String(o.id) === String(v) ? 'selected' : ''}>${esc(o.name)}</option>`).join('')}</select>${help}</div>`;
    case 'checkbox':
    case 'marketing':
      return check(q.label, false);
    case 'attest':
      return check(q.label, true);
    case 'textarea':
      return `<div class="field"><label for="f-${name}" class="${req}">${esc(q.label)}</label><textarea id="f-${name}" name="${name}" rows="3" maxlength="1000">${esc(v ?? '')}</textarea>${help}</div>`;
    case 'tel':
      return input(name, q.label, v, { type: 'tel', required: q.required, auto: q.key === 'phone' ? 'tel' : 'off', help: q.help });
    default:
      if (q.key === 'instagram') {
        const handle = String(v ?? '').trim();
        return input(name, q.label, handle && !handle.startsWith('@') ? `@${handle}` : handle, {
          required: q.required, help: q.help, extra: 'placeholder="@yourhandle" autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="60"',
        });
      }
      return input(name, q.label, v, { required: q.required, auto: q.key === 'postal_code' ? 'postal-code' : 'off', help: q.help });
  }
}

// The questions shown to everyone (also returning guests). The Instagram handle sits right under
// "don't post me on social media" and hides when that's ticked.
function optionalQuestions(pre) {
  const list = C.questions.filter(alwaysShown);
  const ig = list.find((q) => q.key === 'instagram');
  const optOut = list.some((q) => q.key === 'social_opt_out');
  return list.filter((q) => !(q === ig && optOut)).map((q) => {
    const html = question(q, pre);
    if (q.key !== 'social_opt_out' || !ig) return html;
    return `${html}<div data-ig ${pre.q_social_opt_out ? 'hidden' : ''}>${question(ig, pre)}</div>`;
  }).join('');
}

function minorsSection(pre) {
  const saved = S.checkin?.minors || [];
  const bd = C.waiver.requireMinorBirthdate;
  const rows = pre.minors;
  return `
    <h2>${t('minorsHeading')}</h2>
    <div class="card" id="minors">
      ${saved.length ? `<p class="muted small">${t('tapMinors')}</p>${saved.map((m) => `
        <label class="check"><input type="checkbox" name="saved_minor" value="${m.id}" ${pre.savedMinors.includes(String(m.id)) ? 'checked' : ''}> ${esc(m.first_name)} ${esc(m.last_name)}</label>`).join('')}` : ''}
      ${rows.map((m, i) => `
        <div class="minor ${bd ? 'has-bd' : ''}">
          ${input(`minor_first_${i}`, t.raw('minorFirst', { n: saved.length + i + 1 }), m.first_name, { required: true })}
          ${input(`minor_last_${i}`, t.raw('minorLast'), m.last_name ?? pre.last_name, { required: true })}
          ${bd ? input(`minor_bd_${i}`, t.raw('minorBirthdate'), m.birthdate, { type: 'date', required: true, extra: `max="${C.today}"` }) : ''}
          <button type="button" class="btn-link rm" data-act="rmMinor" data-i="${i}">${t('removeMinor')}</button>
        </div>`).join('')}
      <button type="button" class="btn-ghost" data-act="addMinor">${saved.length || rows.length ? t('addAnotherMinor') : t('addMinor')}</button>
    </div>`;
}

// What the form starts with: what they've typed so far, else their saved details (check-in).
function prefill() {
  const c = S.checkin?.customer || {};
  const p = {
    first_name: c.first_name, last_name: c.last_name, email: c.email,
    consent: false, email_copy: false, savedMinors: [], minors: [],
  };
  for (const q of C.questions) {
    const k = `q_${q.key}`;
    if (q.type === 'birthday') p[k] = q.mode === 'birthdate' ? c.birthdate : Boolean(S.checkin);
    else if (q.key === 'referral') p[k] = c.referral_source_id;
    else if (q.key === 'marketing') p[k] = Boolean(c.marketing_opt_in);
    else if (q.key === 'team_photo') p[k] = c.photo_opt_in === undefined || c.photo_opt_in === null ? q.default !== false : Boolean(c.photo_opt_in);
    else if (q.key === 'social_opt_out') p[k] = Boolean(c.social_opt_out);
    else if (q.type === 'checkbox' && q.default) p[k] = true;
    else if (c[q.key] !== undefined) p[k] = c[q.key];
  }
  if (S.who === 'minors' && !(S.checkin?.minors || []).length) {
    p.minors = Array.from({ length: S.minorCount || 1 }, () => ({}));
  }
  if (S.draft) {
    const { minors, ...rest } = S.draft;
    Object.assign(p, rest);
    if (Array.isArray(minors)) p.minors = minors;
  }
  return p;
}

function missingRequired(p) {
  if (!p.first_name || !p.last_name || (C.waiver.emailRequired && !p.email)) return true;
  return C.questions.some((q) => {
    const v = p[`q_${q.key}`];
    return q.required && !alwaysShown(q) && !onFileNote(q) && (v === undefined || v === null || v === '' || v === false);
  });
}

function collectForm() {
  const f = app.querySelector('form[data-form="sign"]');
  if (!f) return S.draft || {};
  const d = { savedMinors: [], minors: [] };
  for (const el of f.elements) {
    if (!el.name) continue;
    if (el.name === 'saved_minor') { if (el.checked) d.savedMinors.push(el.value); continue; }
    const m = /^minor_(first|last|bd)_(\d+)$/.exec(el.name);
    if (m) {
      const row = (d.minors[Number(m[2])] ||= {});
      row[{ first: 'first_name', last: 'last_name', bd: 'birthdate' }[m[1]]] = el.value.trim();
      continue;
    }
    if (el.type === 'checkbox') d[el.name] = el.checked;
    else if (el.type === 'radio') { if (el.checked) d[el.name] = el.value; else if (!(el.name in d)) d[el.name] = ''; }
    else d[el.name] = el.value.trim();
  }
  d.minors = d.minors.filter(Boolean);
  if (d.q_social_opt_out) d.q_instagram = ''; // opted out of social: no tagging
  return d;
}

function saveDraft() {
  if (!app.querySelector('form[data-form="sign"]')) return;
  S.draft = collectForm();
  if (sigPad && !sigPad.isEmpty()) S.sigData = sigPad.toData();
}

async function loadWaiver() {
  const key = S.room?.id || 'default';
  if (!waiverCache.has(key)) waiverCache.set(key, await api(`waiver${S.room ? `?room=${S.room.id}` : ''}`));
  return waiverCache.get(key);
}

// ---------- rendering ----------

let renderSeq = 0;
async function render() {
  const seq = ++renderSeq;
  clearInterval(doneTimer);
  try {
    const html = await views[S.step]();
    if (seq !== renderSeq) return; // a newer render started while this one was loading
    app.innerHTML = html;
  } catch (err) {
    if (seq !== renderSeq) return;
    app.innerHTML = `${nav()}<div class="error">${esc(err.message)}</div>`;
    return;
  }
  if (S.step === 'form') setupSignature();
  if (S.step === 'done') startDoneCountdown();
  const first = app.querySelector('form input:not([type=hidden]):not([type=checkbox]):not([type=radio])');
  if (first && ['lookup', 'team'].includes(S.step)) first.focus();
}

function setupSignature() {
  const canvas = document.getElementById('sig');
  if (!canvas || !window.SignaturePad) return;
  const size = () => {
    const data = sigPad && !sigPad.isEmpty() ? sigPad.toData() : S.sigData;
    const ratio = Math.max(window.devicePixelRatio || 1, 1);
    canvas.width = canvas.offsetWidth * ratio;
    canvas.height = canvas.offsetHeight * ratio;
    canvas.getContext('2d').scale(ratio, ratio);
    sigPad.clear();
    if (data && data.length) { sigPad.fromData(data); document.getElementById('sig-hint').hidden = true; }
  };
  sigPad = new window.SignaturePad(canvas, { backgroundColor: 'rgb(255,255,255)', penColor: '#111', minWidth: 0.8, maxWidth: 2.6 });
  sigPad.addEventListener('beginStroke', () => {
    document.getElementById('sig-hint').hidden = true;
    document.getElementById('sig-wrap').classList.remove('invalid');
  });
  size();
  window.onresize = () => { if (S.step === 'form') size(); };
}

function startDoneCountdown() {
  const el = document.getElementById('countdown');
  if (!el || REMOTE) return;
  let left = C.waiver.kioskResetSeconds;
  const tick = () => {
    el.textContent = t.raw('countdown', { seconds: left });
    if (left-- <= 0) startOver();
  };
  tick();
  doneTimer = setInterval(tick, 1000);
}

function showFormError(err) {
  const box = document.getElementById('form-error');
  box.textContent = err.message;
  box.hidden = false;
  app.querySelectorAll('.invalid').forEach((el) => el.classList.remove('invalid'));
  let target = null;
  const f = err.field;
  if (f === 'signature') target = document.getElementById('sig-wrap');
  else if (f === 'minors') target = document.getElementById('minors');
  else if (f) {
    const name = ['first_name', 'last_name', 'email', 'consent'].includes(f) ? f : `q_${f}`;
    target = app.querySelector(`[data-q="${name}"]`) || app.querySelector(`[name="${name}"]`);
    if (target && document.getElementById('details')?.contains(target)) {
      document.getElementById('details').hidden = false;
    }
  }
  if (target) {
    target.classList.add('invalid');
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } else {
    box.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}

// ---------- actions ----------

const actions = {
  back,
  reset: () => startOver(),
  startOver: () => startOver(),
  nextGuest: () => startOver(true),

  room(d) {
    S.room = C.rooms.find((r) => String(r.id) === d.id);
    if (MODE === 'advance') go('date');
    else { S.date = C.today; go('time'); }
  },
  date(d) { S.date = d.date; go('time'); },
  dateOther() {
    const v = document.getElementById('date-other').value;
    if (!v) return;
    S.date = v;
    go('time');
  },
  time(d) { S.time = d.time; go(afterGame()); },
  liveGame(d) {
    S.room = C.rooms.find((r) => String(r.id) === d.room) || { id: Number(d.room), name: d.name };
    S.date = d.date;
    S.time = d.time;
    go(afterGame());
  },
  liveOther() { S.date = C.today; go('room'); },
  allTimes() { S.allTimes = true; render(); },
  share() {
    navigator.share?.({ title: C.business.name, text: t.raw('shareMessage', { room: S.booking?.room || C.business.name }), url: `${location.origin}${location.pathname}` }).catch(() => {});
  },

  returning(d) {
    S.checkin = null;
    S.lookupResult = null;
    go(d.v === 'been' ? 'lookup' : 'who');
  },
  pickMatch(d) { useMatch(S.lookupResult.matches[Number(d.i)]); },
  newGuest() {
    S.checkin = null;
    S.draft = { email: S.lookupEmail, last_name: S.lookupLast };
    go('who');
  },

  who(d) {
    S.who = d.v;
    if (d.v === 'adult') return go('form');
    if (S.checkin?.minors?.length) return go('guardian');
    go('minorCount');
  },
  minors(d) {
    S.minorCount = Number(d.n);
    if (S.draft?.minors) S.draft.minors = Array.from({ length: S.minorCount }, (_, i) => S.draft.minors[i] || {});
    go('guardian');
  },
  guardian(d) { S.guardianPresent = d.v === 'yes'; go('form'); },

  editDetails() {
    S.detailsOpen = true;
    document.getElementById('details').hidden = false;
    app.querySelector('.summary')?.remove();
  },
  addMinor() {
    saveDraft();
    const max = C.waiver.maxMinors - (S.checkin?.minors?.length || 0);
    if (S.draft.minors.length >= max) return;
    S.draft.minors.push({ last_name: S.draft.last_name || '' });
    render();
  },
  rmMinor(d) {
    saveDraft();
    S.draft.minors.splice(Number(d.i), 1);
    render();
  },
  clearSig() {
    sigPad?.clear();
    S.sigData = null;
    document.getElementById('sig-hint').hidden = false;
  },

  randomTeam() {
    const el = document.getElementById('team-name');
    el.value = randomTeam();
    el.focus();
  },
  skipTeam() { go('done', { replace: true }); },
};

function useMatch(m) {
  S.checkin = m;
  S.draft = null;
  S.detailsOpen = false;
  go('who');
}

async function submitLookup(form) {
  const email = form.email.value.trim(), lastName = form.lastName.value.trim();
  if (!email || !lastName) return;
  S.lookupEmail = email;
  S.lookupLast = lastName;
  const btn = form.querySelector('button[type=submit]');
  btn.disabled = true;
  btn.innerHTML = `<span class="spinner"></span> ${t('looking')}`;
  try {
    S.lookupResult = await api('lookup', { email, lastName });
    if (S.lookupResult.matches.length === 1) return useMatch(S.lookupResult.matches[0]);
    render();
  } catch (err) {
    btn.disabled = false;
    btn.textContent = t.raw('lookupButton');
    alertBox(form, err.message);
  }
}

function alertBox(after, msg) {
  let el = after.parentElement.querySelector('.error');
  if (!el) { el = document.createElement('div'); el.className = 'error'; after.after(el); }
  el.textContent = msg;
}

async function submitSign(form) {
  const d = collectForm();
  const w = await loadWaiver();
  if (!d.consent) return showFormError({ message: t.raw('needConsent'), field: 'consent' });
  if (!sigPad || sigPad.isEmpty()) return showFormError({ message: t.raw('needSignature'), field: 'signature' });

  const answers = {};
  for (const q of C.questions) answers[q.key] = d[`q_${q.key}`];
  const saved = (S.checkin?.minors || []).filter((m) => d.savedMinors.includes(String(m.id)));
  const minors = S.who === 'minors'
    ? [...saved, ...d.minors.filter((m) => m.first_name || m.last_name)]
    : [];

  const payload = {
    roomId: S.room?.id ?? null,
    date: S.date,
    time: S.time,
    justSign: MODE === 'justSign',
    waiverVersionId: w.versionId,
    signer: { first_name: d.first_name, last_name: d.last_name, email: d.email },
    answers,
    withMinors: S.who === 'minors',
    minors,
    guardianPresent: S.who === 'minors' ? S.guardianPresent : undefined,
    consent: true,
    emailCopy: Boolean(d.email_copy),
    signature: sigPad.toDataURL('image/png'),
    checkinToken: S.checkin?.checkinToken,
  };

  const btn = document.getElementById('submit-btn');
  btn.disabled = true;
  btn.innerHTML = `<span class="spinner"></span> ${t('saving')}`;
  try {
    S.result = await api('sign', payload);
    S.draft = null;
    S.sigData = null;
    const g = S.result.game;
    go(g && C.waiver.askTeamName && !g.teamName ? 'team' : 'done', { replace: true });
    S.history = [];
  } catch (err) {
    btn.disabled = false;
    btn.textContent = t.raw('signButton');
    showFormError(err);
  }
}

async function submitTeam(form) {
  const name = form.teamName.value.trim();
  if (!name) return form.teamName.focus();
  const btn = form.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    const r = await api('team-name', { token: S.result.game.teamToken, teamName: name });
    S.result.game.teamName = r.teamName;
    go('done', { replace: true });
  } catch (err) {
    btn.disabled = false;
    alertBox(form, err.message);
  }
}

app.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  e.preventDefault();
  actions[el.dataset.act]?.(el.dataset, el);
});

app.addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target;
  if (f.dataset.form === 'lookup') submitLookup(f);
  if (f.dataset.form === 'sign') submitSign(f);
  if (f.dataset.form === 'team') submitTeam(f);
});

app.addEventListener('change', (e) => {
  if (e.target.name === 'q_social_opt_out') {
    const box = app.querySelector('[data-ig]');
    if (box) box.hidden = e.target.checked;
  }
});

app.addEventListener('input', (e) => {
  if (S.step === 'team' && e.target.name === 'teamName') S.teamDraft = e.target.value;
  // Minors' last names follow the parent's until someone edits them.
  if (e.target.name === 'last_name') {
    app.querySelectorAll('input[name^="minor_last_"]').forEach((el) => {
      if (!el.value || el.dataset.auto === '1') { el.value = e.target.value; el.dataset.auto = '1'; }
    });
  }
  if (e.target.name?.startsWith('minor_last_')) delete e.target.dataset.auto;
  e.target.classList?.remove('invalid');
  e.target.closest('.invalid')?.classList.remove('invalid');
});

// Kiosk: if someone walks away mid-waiver, start over after 3 minutes of no activity.
['pointerdown', 'keydown'].forEach((ev) => document.addEventListener(ev, () => { lastActivity = Date.now(); }, { passive: true }));
setInterval(() => {
  if (['kiosk', 'live'].includes(MODE) && S && ![firstStep(), 'done'].includes(S.step) && Date.now() - lastActivity > 180_000) startOver();
  // The live page keeps its list current while it sits on the first screen.
  if (S?.step === 'live' && Date.now() - S.liveAt > 60_000 && Date.now() - lastActivity > 20_000) render();
}, 15_000);

// ---------- start ----------

async function init() {
  try {
    C = await api('config');
    t = wording(C.text);
    if (C.testMode) document.body.insertAdjacentHTML('afterbegin', '<div class="test-banner">Test system: waivers signed here are not real.</div>');
  } catch (err) {
    app.innerHTML = `<div class="error">${esc(err.message)}</div>`;
    return;
  }
  const root = document.documentElement.style;
  const col = C.colors;
  root.setProperty('--bg', col.background);
  root.setProperty('--text', col.text);
  root.setProperty('--btn', col.button);
  root.setProperty('--btn-text', col.buttonText);
  root.setProperty('--bar', col.bar);
  root.setProperty('--bar-text', textOn(col.bar));
  root.setProperty('--reset', col.reset);
  root.setProperty('--reset-text', col.resetText);
  document.title = `Waiver - ${C.business.name}`;
  if (C.business.logo) {
    const img = document.getElementById('logo');
    img.src = C.business.logo;
    img.alt = C.business.name;
    img.hidden = false;
  } else {
    document.getElementById('bizname').textContent = C.business.name;
  }

  S = newState();

  // A booking's own link: /b/<token>, optionally ?me=<token> for the booker (pre-fills their details).
  if (BOOKING_TOKEN) {
    try {
      const b = await api(`booking/${BOOKING_TOKEN}`);
      S.booking = b;
      S.room = C.rooms.find((r) => r.id === b.roomId) || { id: b.roomId, name: b.room };
      S.date = b.date;
      S.time = b.time;
    } catch (err) {
      // Unknown/old link: fall back to the normal sign-ahead flow with a note.
      app.innerHTML = `<div class="card soft">${esc(err.message)}</div><p><a class="btn" href="/date">${t('formHeading')}</a></p>`;
      return;
    }
    const me = params.get('me');
    // Drop the personal part from the address bar, so copying the link to share it is safe.
    if (me) history.replaceState(null, '', location.pathname);
    if (me) {
      const { match } = await api('booking-me', { token: me }).catch(() => ({ match: null }));
      if (match) { S.checkin = match; return go('who'); }
    }
    return go(afterGame());
  }

  // Links can preselect the game: /?room=2&date=2026-11-25&time=15:30
  const room = C.rooms.find((r) => String(r.id) === params.get('room'));
  if (room && MODE !== 'justSign') {
    S.room = room;
    S.date = params.get('date') || C.today;
    if (params.get('time')) { S.time = params.get('time'); return go(afterGame()); }
    return go('time');
  }
  go(firstStep());
}

init();
