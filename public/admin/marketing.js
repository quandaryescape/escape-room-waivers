// Marketing: campaigns (editor with live preview + audience builder, reports), the birthday and
// win-back automations, and sending settings. Admin only (the server enforces it too).

import { esc, GET, POST, PUT, DEL, toast, modal, confirmBox, formData, fmtStamp, opt, readImage, pickFile } from './core.js';
import { navigate, reload } from './admin.js';

const num = (v) => Number(v || 0).toLocaleString();
const pct = (v) => (v === null || v === undefined ? '-' : `${v}%`);
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const hourLabel = (h) => (h === 0 || h === 24 ? '12 am' : h === 12 ? '12 pm' : h < 12 ? `${h} am` : `${h - 12} pm`);

const STATUS = {
  draft: ['Draft', ''], scheduled: ['Scheduled', 'brand'], sending: ['Sending', 'warn'], paused: ['Paused', 'warn'],
  sent: ['Sent', 'ok'], cancelled: ['Cancelled', 'danger'], active: ['On', 'ok'], off: ['Off', ''],
};
const statusTag = (s) => `<span class="tag ${STATUS[s]?.[1] || ''}">${STATUS[s]?.[0] || esc(s)}</span>`;

const AUTO_INFO = {
  birthday: { title: 'Birthday', icon: '🎂', what: (o) => `${o.daysBefore ? `${o.daysBefore} day${o.daysBefore === 1 ? '' : 's'} before` : 'On'} their birthday, once a year.` },
  winback: { title: 'Win-back', icon: '👋', what: (o) => `When it's been ${o.months || 6} months since their last visit.` },
};

function tabs(on) {
  return `<nav class="subnav">${[['', 'Campaigns'], ['automations', 'Automations'], ['settings', 'Settings']]
    .map(([k, l]) => `<a href="#/marketing${k ? `/${k}` : ''}" class="${k === on ? 'on' : ''}">${l}</a>`).join('')}</nav>`;
}

function head(sub = '') {
  return `<div class="head"><div><h1>Marketing</h1><div class="muted">Emails to customers who said yes to promotions.</div></div>
    <div class="actions">${sub}</div></div>`;
}

function warnings(d) {
  const out = [];
  if (!d.mailConfigured) out.push('<div class="notice warn">Email sending isn\'t set up yet. Do that first under <a href="#/setup/email">Setup &rarr; Email</a>.</div>');
  if (!d.settings.address) out.push('<div class="notice warn">Add your <b>postal address</b> under <a href="#/marketing/settings">Settings</a>. US law (CAN-SPAM) requires it at the bottom of every marketing email, so nothing sends without it.</div>');
  return out.join('');
}

function sendingLine(st) {
  if (!st.configured) return 'Email not set up';
  if (st.backoffUntil) return `Waiting after a sending error, retrying at ${fmtStamp(st.backoffUntil)}`;
  if (!st.inWindow) return `Outside sending hours (${hourLabel(st.startHour)} to ${hourLabel(st.endHour)})`;
  if (st.marketingBudget <= 0) return 'Daily limit reached, continues tomorrow';
  return `${num(st.marketingBudget)} more can go out today`;
}

export async function marketingPage({ params }) {
  const [section, id] = params;
  if (section === 'campaign' && id) return campaignPage(Number(id));
  if (section === 'automations') return automationsPage();
  if (section === 'settings') return settingsPage();
  return overviewPage();
}

// ---------- overview: campaigns ----------

async function overviewPage() {
  const d = await GET('/marketing');
  const st = d.sending;
  return {
    html: `
      ${head('<button data-act="newCampaign">New campaign</button>')}
      ${tabs('')}
      ${warnings(d)}
      <div class="stats">
        <div class="stat"><b>${num(d.audience.optedIn)}</b>people you can email</div>
        <div class="stat"><b>${num(st.sentLast24h)} <small>/ ${num(st.dailyLimit)}</small></b>emails sent in the last 24 hours</div>
        <div class="stat"><b class="stat-text">${esc(sendingLine(st))}</b>sending status</div>
      </div>
      ${d.campaigns.length ? `<div class="table-wrap"><table class="num-table">
        <thead><tr><th>Campaign</th><th>Status</th><th class="right">Sent</th><th class="right">Opened</th><th class="right">Clicked</th><th class="right">Unsubscribed</th><th>Updated</th></tr></thead>
        <tbody>${d.campaigns.map((c) => `
          <tr class="click" data-href="#/marketing/campaign/${c.id}">
            <td><b>${esc(c.name)}</b><br><span class="muted small">${esc(c.subject || 'No subject yet')}</span></td>
            <td>${statusTag(c.status)}${c.status === 'scheduled' ? `<br><span class="muted small">${fmtStamp(c.scheduled_at)}</span>` : ''}</td>
            <td class="right">${c.stats.total ? `${num(c.stats.sent)}${c.stats.queued ? ` <span class="muted small">of ${num(c.stats.total)}</span>` : ''}` : '<span class="muted">-</span>'}</td>
            <td class="right">${c.stats.sent ? pct(c.stats.openRate) : '<span class="muted">-</span>'}</td>
            <td class="right">${c.stats.sent ? pct(c.stats.clickRate) : '<span class="muted">-</span>'}</td>
            <td class="right">${c.stats.sent ? num(c.stats.unsubscribed) : '<span class="muted">-</span>'}</td>
            <td class="nowrap small muted">${fmtStamp(c.updated_at)}</td>
          </tr>`).join('')}</tbody></table></div>`
        : `<div class="panel empty-state">
            <p><b>No campaigns yet.</b></p>
            <p>Write an email, choose who gets it (for example people who haven't visited in 6 months, or who haven't tried your newest room), and send it now or later.</p>
            <button data-act="newCampaign">New campaign</button></div>`}
      <p class="muted small" style="margin-top:12px">Only people who ticked "send me promotions" on a waiver are emailed, never minors, and never anyone who unsubscribed.
        Sending is paced to stay inside your email service's daily limit; big campaigns carry on the next day.</p>`,
    actions: {
      newCampaign() {
        modal(`<h2>New campaign</h2><p class="muted">Start from a layout. You can change everything afterwards.</p>
          <div class="layout-grid">${(d.layouts || []).map(([k, l, desc]) => `<button type="button" class="layout-card" data-mact="pick" data-k="${k}"><b>${esc(l)}</b><span>${esc(desc)}</span></button>`).join('')}</div>
          <div class="modal-actions"><button type="button" class="btn-light" data-mact="close">Cancel</button></div>`, {
          async pick(dd, el, close) {
            const r = await POST('/marketing/campaigns', { template: dd.k });
            close();
            navigate(`#/marketing/campaign/${r.id}`);
          },
        });
      },
    },
  };
}

// ---------- automations ----------

async function automationsPage() {
  const d = await GET('/marketing');
  return {
    html: `
      ${head()}
      ${tabs('automations')}
      ${warnings(d)}
      <div class="grid2">
        ${d.automations.map((a) => {
          const info = AUTO_INFO[a.kind];
          return `<div class="panel auto-card">
            <div class="auto-top"><span class="auto-icon" aria-hidden="true">${info.icon}</span>
              <div><h2>${info.title}</h2><p class="muted">${esc(info.what(a.options))}</p></div>
              <label class="toggle" title="Switch ${info.title.toLowerCase()} emails on or off"><input type="checkbox" data-change="toggle" data-id="${a.id}" ${a.status === 'active' ? 'checked' : ''}><span></span></label></div>
            <p class="auto-subject">"${esc(a.subject)}"</p>
            <div class="mini-stats"><span><b>${num(a.stats.sent)}</b> sent</span><span><b>${pct(a.stats.openRate)}</b> opened</span><span><b>${pct(a.stats.clickRate)}</b> clicked</span>${a.stats.queued ? `<span><b>${num(a.stats.queued)}</b> waiting</span>` : ''}</div>
            <a class="btn btn-light btn-sm" href="#/marketing/campaign/${a.id}">Edit email</a>
          </div>`;
        }).join('')}
      </div>
      <p class="muted small">Automations check once a day when the sending hours start, and email whoever is due that day. Each person gets the birthday email
        at most once a year, and the win-back email once per lapse (if they come back and later lapse again, they'll get it again).
        Customers who lapsed long ago aren't emailed all at once: reach them with a campaign ("Haven't visited in 12 months").</p>`,
    changes: {
      async toggle(el) {
        try {
          await POST(`/marketing/campaigns/${el.dataset.id}/automation`, { active: el.checked });
          toast(el.checked ? 'Switched on' : 'Switched off');
        } catch (err) { el.checked = !el.checked; throw err; }
      },
    },
  };
}

// ---------- settings ----------

async function settingsPage() {
  const d = await GET('/marketing');
  const s = d.settings;
  const hours = (name, sel, from, to) => `<select name="${name}">${Array.from({ length: to - from + 1 }, (_, i) => opt(from + i, hourLabel(from + i), sel)).join('')}</select>`;
  return {
    html: `
      ${head()}
      ${tabs('settings')}
      <form data-form="save" class="grid2">
        <div class="panel">
          <h2>Footer</h2>
          <label class="f"><span>Postal address</span><textarea name="address" rows="3" placeholder="Your Escape Room&#10;123 Example St&#10;Springfield, ST 12345">${esc(s.address)}</textarea>
            <small class="muted">Required by law in every marketing email (CAN-SPAM). A PO box is fine.</small></label>
          <label class="f"><span>Why they're getting it</span><textarea name="footer" rows="2">${esc(s.footer)}</textarea>
            <small class="muted">{business} becomes your business name. The unsubscribe link is always added.</small></label>
        </div>
        <div class="panel">
          <h2>Sending</h2>
          <div class="row">
            <label class="f"><span>Daily email limit</span><input type="number" name="dailyLimit" min="1" value="${s.dailyLimit}"><small class="muted">All emails in 24 hours. Brevo's free plan: 300.</small></label>
            <label class="f"><span>Keep back</span><input type="number" name="reserve" min="0" value="${s.reserve}"><small class="muted">For waiver copies, invites and team photos.</small></label>
          </div>
          <div class="row">
            <label class="f"><span>Send between</span>${hours('startHour', s.startHour, 0, 23)}</label>
            <label class="f"><span>and</span>${hours('endHour', s.endHour, 1, 24)}</label>
            <label class="f"><span>Per minute</span><input type="number" name="perMinute" min="1" max="200" value="${s.perMinute}"></label>
          </div>
          <p class="muted small">So marketing can send up to <b>${num(Math.max(0, s.dailyLimit - s.reserve))}</b> emails a day. A campaign to more people than that
            carries on the next day by itself.</p>
        </div>
        <div><button type="submit">Save settings</button></div>
      </form>`,
    forms: {
      async save(f) {
        await PUT('/marketing/settings', formData(f));
        toast('Saved');
        reload();
      },
    },
  };
}

// ---------- one campaign / automation ----------

async function campaignPage(id) {
  const [d, rooms] = await Promise.all([GET(`/marketing/campaigns/${id}`), GET('/rooms')]);
  const c = d.campaign;
  const isAuto = c.kind !== 'campaign';
  if (!isAuto && !['draft', 'scheduled'].includes(c.status)) return reportPage(d);
  return editorPage(d, rooms.filter((r) => r.active));
}

function audienceForm(a, rooms, isAuto) {
  const roomChecks = (name, sel) => rooms.map((r) => `<label class="check chip"><input type="checkbox" name="${name}" value="${r.id}" ${sel.includes(r.id) ? 'checked' : ''}> ${esc(r.name)}</label>`).join('');
  return `
    <div class="aud-grid">
      <label class="f"><span>Last visit</span>
        <span class="inline"><select name="lastVisit">${opt('any', 'Any time', a.lastVisit)}${opt('within', 'Visited in the last', a.lastVisit)}${opt('notWithin', "Hasn't visited in", a.lastVisit)}</select>
        <input type="number" name="months" min="1" max="240" value="${a.months}" style="width:72px" ${a.lastVisit === 'any' ? 'hidden' : ''}> <span class="months-label" ${a.lastVisit === 'any' ? 'hidden' : ''}>months</span></span></label>
      <label class="f"><span>Visits</span><select name="visits">${opt('any', 'Anyone', a.visits)}${opt('first', 'First-timers (1 visit)', a.visits)}${opt('repeat', 'Regulars (2+ visits)', a.visits)}</select></label>
      ${isAuto ? '' : `<label class="f"><span>Birthday</span><select name="birthdayMonth">${opt('', 'Any month', a.birthdayMonth)}${opt('this', 'This month', a.birthdayMonth)}${opt('next', 'Next month', a.birthdayMonth)}${MONTHS.map((m, i) => opt(i + 1, m, a.birthdayMonth)).join('')}</select></label>`}
      <label class="f"><span>Age</span><span class="inline"><input type="number" name="ageMin" min="18" max="120" placeholder="18" value="${a.ageMin ?? ''}" style="width:72px"> to <input type="number" name="ageMax" min="18" max="120" placeholder="any" value="${a.ageMax ?? ''}" style="width:72px"></span></label>
      <label class="f"><span>Customers from</span><select name="source">${opt('any', 'Everyone', a.source)}${opt('imported', 'The old system (imported)', a.source)}${opt('new', 'Signed a waiver here', a.source)}</select></label>
    </div>
    ${rooms.length ? `<div class="f"><span class="f-label">Has played</span><div class="chips">${roomChecks('played', a.played)}</div></div>
    <div class="f"><span class="f-label">Hasn't played</span><div class="chips">${roomChecks('notPlayed', a.notPlayed)}</div></div>` : ''}`;
}

function readAudience(form) {
  const v = (n) => form.elements[n]?.value ?? '';
  const checked = (n) => [...form.querySelectorAll(`input[name="${n}"]:checked`)].map((i) => Number(i.value));
  return {
    lastVisit: v('lastVisit'), months: v('months'), visits: v('visits'), birthdayMonth: v('birthdayMonth'),
    ageMin: v('ageMin'), ageMax: v('ageMax'), source: v('source'), played: checked('played'), notPlayed: checked('notPlayed'),
  };
}

function readEmail(form, blocks) {
  const d = formData(form);
  const out = { name: d.name, subject: d.subject, preheader: d.preheader, blocks, audience: readAudience(form) };
  if (d.daysBefore !== undefined) out.options = { daysBefore: d.daysBefore };
  if (d.months_auto !== undefined) out.options = { months: d.months_auto };
  return out;
}

function editorPage(d, rooms) {
  const c = d.campaign;
  const isAuto = c.kind !== 'campaign';
  const info = AUTO_INFO[c.kind];
  const localNow = new Date(Date.now() - new Date().getTimezoneOffset() * 60e3);
  const minWhen = localNow.toISOString().slice(0, 16);
  const scheduledLocal = c.scheduled_at ? new Date(new Date(c.scheduled_at).getTime() - new Date().getTimezoneOffset() * 60e3).toISOString().slice(0, 16) : '';
  let previewTimer, audienceTimer, dirty = false;
  let builder = { get: () => c.blocks || [] };

  const html = `
    <div class="head">
      <div><div class="crumbs"><a href="#/marketing${isAuto ? '/automations' : ''}">Marketing</a> &rsaquo; ${isAuto ? 'Automations' : 'Campaigns'}</div>
        <h1>${esc(isAuto ? `${info.icon} ${info.title} email` : c.name)}</h1>
        <div class="muted">${statusTag(c.status)} ${c.status === 'scheduled' ? `Sends ${fmtStamp(c.scheduled_at)}` : isAuto ? esc(info.what(c.options)) : 'Not sent yet'}</div></div>
      <div class="actions">
        ${isAuto ? '' : '<button class="btn-light" data-act="duplicate">Duplicate</button><button class="btn-danger" data-act="remove">Delete</button>'}
        <button data-act="save">Save</button>
      </div>
    </div>
    <form class="mk-editor" data-form="save" data-image="${esc(c.image || '')}" autocomplete="off">
      <div class="mk-left">
        <section class="panel">
          <h2>Email</h2>
          ${isAuto ? '' : `<label class="f"><span>Campaign name <small class="muted">(only you see this)</small></span><input type="text" name="name" value="${esc(c.name)}" maxlength="120"></label>`}
          <label class="f"><span>Subject line</span><input type="text" name="subject" value="${esc(c.subject)}" maxlength="200"></label>
          <label class="f"><span>Preview text <small class="muted">(the grey line after the subject in the inbox)</small></span><input type="text" name="preheader" value="${esc(c.preheader)}" maxlength="200"></label>
        </section>

        <section class="panel">
          <h2>Content</h2>
          <div id="builder"></div>
        </section>

        <section class="panel">
          <h2>${isAuto ? 'When and who' : 'Who gets it'}</h2>
          ${c.kind === 'birthday' ? `<label class="f"><span>Send</span><span class="inline"><input type="number" name="daysBefore" min="0" max="30" value="${c.options.daysBefore ?? 7}" style="width:72px"> days before their birthday <small class="muted">(0 = on the day)</small></span></label>` : ''}
          ${c.kind === 'winback' ? `<label class="f"><span>Send when it's been</span><span class="inline"><input type="number" name="months_auto" min="1" max="60" value="${c.options.months ?? 6}" style="width:72px"> months since their last visit</span></label>` : ''}
          ${isAuto ? '<p class="muted small">Optionally narrow it down:</p>' : ''}
          ${audienceForm(c.audience, rooms, isAuto)}
          <div class="aud-count" aria-live="polite"><b id="aud-n">${num(d.audience.count)}</b> <span id="aud-label">${isAuto ? 'people match these filters (before the birthday / last-visit rule)' : `${d.audience.count === 1 ? 'person' : 'people'} will get this`}</span>
            <div class="muted small" id="aud-sample">${sampleLine(d.audience)}</div></div>
        </section>

        <section class="panel">
          <h2>${isAuto ? 'Test and switch on' : 'Test and send'}</h2>
          <div class="f"><span class="f-label">Send a test to</span>
            <div class="inline"><input type="email" name="testTo" placeholder="you@example.com" style="flex:1;min-width:200px"><button type="button" class="btn-light" data-act="test">Send test</button></div>
            <small class="muted">The test uses "Alex" as the first name. Check it on your phone too.</small></div>
          ${isAuto ? `<div class="send-row"><label class="check"><input type="checkbox" name="active" data-change="toggleAuto" ${c.status === 'active' ? 'checked' : ''}> <b>Switched on</b>: sends automatically every day</label></div>` : `
            <div class="send-row">
              <label class="check"><input type="radio" name="when" value="now" ${c.status === 'scheduled' ? '' : 'checked'}> Send now</label>
              <label class="check"><input type="radio" name="when" value="later" ${c.status === 'scheduled' ? 'checked' : ''}> Schedule for</label>
              <input type="datetime-local" name="at" min="${minWhen}" value="${scheduledLocal}" style="width:auto">
            </div>
            <div class="inline" style="margin-top:12px">
              <button type="button" data-act="send" class="btn-big">${c.status === 'scheduled' ? 'Update schedule' : 'Send campaign'}</button>
              ${c.status === 'scheduled' ? '<button type="button" class="btn-light" data-act="unschedule">Unschedule</button>' : ''}
            </div>`}
        </section>
      </div>

      <div class="mk-right">
        <div class="preview-shell">
          <div class="preview-bar">
            <div class="preview-meta"><div class="preview-subject" id="pv-subject"></div><div class="muted small" id="pv-pre"></div></div>
            <div class="seg" role="group" aria-label="Preview width">
              <button type="button" class="on" data-act="width" data-w="desktop">Desktop</button><button type="button" data-act="width" data-w="mobile">Phone</button></div>
          </div>
          <iframe id="pv" class="preview-frame" sandbox title="Email preview"></iframe>
        </div>
      </div>
    </form>`;

  const form = () => document.querySelector('.mk-editor');
  async function refreshPreview() {
    const f = form(); if (!f) return;
    const r = await POST('/marketing/preview', { id: c.id, ...readEmail(f, builder.get()) });
    const frame = document.getElementById('pv');
    if (!frame) return;
    frame.srcdoc = r.html;
    document.getElementById('pv-subject').textContent = r.subject;
    document.getElementById('pv-pre').textContent = f.elements.preheader.value;
  }
  async function refreshAudience() {
    const f = form(); if (!f) return;
    const r = await POST('/marketing/audience', { audience: readAudience(f) });
    document.getElementById('aud-n').textContent = num(r.count);
    if (!isAuto) document.getElementById('aud-label').textContent = `${r.count === 1 ? 'person' : 'people'} will get this`;
    document.getElementById('aud-sample').innerHTML = sampleLine(r);
  }
  async function save({ quiet = false } = {}) {
    await PUT(`/marketing/campaigns/${c.id}`, readEmail(form(), builder.get()));
    dirty = false;
    if (!quiet) toast('Saved');
  }

  return {
    html,
    after() {
      const f = form();
      builder = mountBuilder(document.getElementById('builder'), c.blocks || [], rooms, () => {
        dirty = true;
        clearTimeout(previewTimer);
        previewTimer = setTimeout(() => refreshPreview().catch(() => {}), 350);
      });
      refreshPreview().catch(() => {});
      f.addEventListener('input', (e) => {
        if (['testTo', 'when', 'at', 'active'].includes(e.target.name) || e.target.closest('#builder')) return;
        dirty = true;
        clearTimeout(previewTimer);
        previewTimer = setTimeout(() => refreshPreview().catch(() => {}), 350);
        if (e.target.closest('.aud-grid, .chips')) { clearTimeout(audienceTimer); audienceTimer = setTimeout(() => refreshAudience().catch(() => {}), 350); }
      });
      f.addEventListener('change', (e) => {
        if (e.target.name === 'lastVisit') {
          const any = e.target.value === 'any';
          f.elements.months.hidden = any; f.querySelector('.months-label').hidden = any;
        }
        if (e.target.closest('.aud-grid, .chips')) { clearTimeout(audienceTimer); audienceTimer = setTimeout(() => refreshAudience().catch(() => {}), 150); }
        if (e.target.name === 'at' && e.target.value) f.querySelector('input[name=when][value=later]').checked = true;
      });
      window.onbeforeunload = () => (dirty ? true : undefined);
      window.addEventListener('hashchange', () => { window.onbeforeunload = null; }, { once: true });
    },
    forms: { async save() { await save(); } },
    actions: {
      async save() { await save(); },
      width(d, el) {
        document.querySelectorAll('.seg button').forEach((b) => b.classList.toggle('on', b === el));
        document.getElementById('pv').classList.toggle('mobile', d.w === 'mobile');
      },
      async test() {
        const to = form().elements.testTo.value.trim();
        if (!to) return toast('Enter the email address to send the test to.', true);
        await save({ quiet: true });
        await POST(`/marketing/campaigns/${c.id}/test`, { to });
        toast(`Test sent to ${to}`);
      },
      async send() {
        const f = form();
        await save({ quiet: true });
        const later = f.querySelector('input[name=when][value=later]').checked;
        let when = 'now';
        if (later) {
          if (!f.elements.at.value) return toast('Choose a date and time.', true);
          when = new Date(f.elements.at.value).toISOString();
        }
        const a = await POST('/marketing/audience', { audience: readAudience(f) });
        const msg = later
          ? `Schedule "${f.elements.subject.value}" to ${num(a.count)} ${a.count === 1 ? 'person' : 'people'} on ${fmtStamp(when)}?`
          : `Send "${f.elements.subject.value}" to ${num(a.count)} ${a.count === 1 ? 'person' : 'people'} now? This can't be undone, but you can pause it while it's sending.`;
        if (!(await confirmBox(msg, later ? 'Schedule' : 'Send now'))) return;
        const r = await POST(`/marketing/campaigns/${c.id}/send`, { when });
        toast(r.scheduled ? 'Scheduled' : `Sending to ${num(r.queued)} people`);
        navigate(`#/marketing/campaign/${c.id}`);
      },
      async unschedule() {
        await POST(`/marketing/campaigns/${c.id}/cancel`);
        toast('Back to draft');
        reload();
      },
      async duplicate() {
        await save({ quiet: true });
        const r = await POST(`/marketing/campaigns/${c.id}/duplicate`);
        navigate(`#/marketing/campaign/${r.id}`);
      },
      async remove() {
        if (!(await confirmBox(`Delete "${c.name}"?`, 'Delete'))) return;
        await DEL(`/marketing/campaigns/${c.id}`);
        dirty = false;
        navigate('#/marketing');
      },
    },
    changes: {
      async toggleAuto(el) {
        try {
          await save({ quiet: true });
          await POST(`/marketing/campaigns/${c.id}/automation`, { active: el.checked });
          toast(el.checked ? 'Switched on' : 'Switched off');
        } catch (err) { el.checked = !el.checked; throw err; }
      },
    },
  };
}

function sampleLine(a) {
  if (!a.count) return a.optedIn ? 'Nobody matches. Try fewer filters.' : 'Nobody has opted in to emails yet.';
  return `For example ${a.sample.map((p) => `<a href="#/customers/${p.id}">${esc(p.name)}</a>`).join(', ')}${a.count > a.sample.length ? ' &hellip;' : ''}`;
}

// ---------- report for a sent / sending campaign ----------

function reportPage(d) {
  const c = d.campaign, s = d.stats, st = d.sending;
  const done = s.sent + s.failed + s.skipped;
  const progress = s.total ? Math.round((done / s.total) * 100) : 0;
  const perDay = Math.max(1, st.dailyLimit - st.reserve);
  const daysLeft = s.queued ? Math.ceil(s.queued / perDay) : 0;
  return {
    html: `
      <div class="head">
        <div><div class="crumbs"><a href="#/marketing">Marketing</a> &rsaquo; Campaigns</div>
          <h1>${esc(c.name)}</h1><div class="muted">${statusTag(c.status)} &ldquo;${esc(c.subject)}&rdquo;</div></div>
        <div class="actions">
          <button class="btn-light" data-act="view">View email</button>
          ${c.status === 'sending' ? '<button class="btn-light" data-act="pause">Pause</button>' : ''}
          ${c.status === 'paused' ? '<button data-act="resume">Resume</button>' : ''}
          ${['sending', 'paused'].includes(c.status) ? '<button class="btn-danger" data-act="cancel">Stop for good</button>' : ''}
          <button class="btn-light" data-act="duplicate">Duplicate</button>
        </div>
      </div>
      ${c.last_error && c.status !== 'sent' ? `<div class="notice danger">The last attempt failed: ${esc(c.last_error)}. It retries by itself every 10 minutes.</div>` : ''}
      ${['sending', 'paused'].includes(c.status) ? `<div class="panel">
        <div class="progress-head"><b>${num(done)} of ${num(s.total)}</b> <span class="muted">${c.status === 'paused' ? 'Paused' : esc(sendingLine(st))}</span></div>
        <div class="progress" role="progressbar" aria-valuenow="${progress}" aria-valuemin="0" aria-valuemax="100"><span style="width:${progress}%"></span></div>
        ${s.queued ? `<p class="muted small" style="margin:8px 0 0">${num(s.queued)} still to send. At up to ${num(perDay)} a day, about ${daysLeft} day${daysLeft === 1 ? '' : 's'} to go.</p>` : ''}
      </div>` : ''}
      <div class="stats">
        <div class="stat"><b>${num(s.sent)}</b>sent${c.finished_at ? ` <span class="muted small">${fmtStamp(c.finished_at)}</span>` : ''}</div>
        <div class="stat"><b>${pct(s.openRate)}</b>opened <span class="muted small">(${num(s.opened)})</span></div>
        <div class="stat"><b>${pct(s.clickRate)}</b>clicked <span class="muted small">(${num(s.clicked)})</span></div>
        <div class="stat"><b>${num(s.unsubscribed)}</b>unsubscribed</div>
        ${s.failed ? `<div class="stat"><b>${num(s.failed)}</b>couldn't be delivered</div>` : ''}
      </div>
      <p class="muted small">Opens are approximate: Apple Mail loads every email (so it counts as opened), and some apps block it. Clicks are reliable.</p>
      <div class="panel">
        <h2>Recent</h2>
        ${d.recent.length ? `<div class="table-wrap"><table>
          <thead><tr><th>Customer</th><th>Status</th><th>Sent</th><th>Opened</th><th>Clicked</th></tr></thead>
          <tbody>${d.recent.map((r) => `<tr>
            <td>${r.customer_id ? `<a href="#/customers/${r.customer_id}">${esc(`${r.first_name || ''} ${r.last_name || ''}`.trim() || r.email)}</a>` : esc(r.email)}</td>
            <td>${r.unsubscribed_at ? '<span class="tag danger">Unsubscribed</span>' : r.status === 'sent' ? '<span class="tag ok">Sent</span>' : r.status === 'failed' ? `<span class="tag danger" title="${esc(r.error || '')}">Failed</span>` : `<span class="tag" title="${esc(r.error || '')}">Skipped</span>`}</td>
            <td class="small nowrap">${fmtStamp(r.sent_at)}</td><td>${r.opened_at ? '&#10003;' : ''}</td><td>${r.clicked_at ? '&#10003;' : ''}</td></tr>`).join('')}</tbody></table></div>`
          : '<p class="muted">Nothing sent yet.</p>'}
      </div>`,
    after() {
      // Keep the numbers fresh while it's sending.
      if (c.status !== 'sending') return;
      const t = setInterval(() => { if (location.hash === `#/marketing/campaign/${c.id}`) reload(); }, 30_000);
      window.addEventListener('hashchange', () => clearInterval(t), { once: true });
    },
    actions: {
      async view() {
        const r = await POST('/marketing/preview', { id: c.id });
        modal(`<h2>${esc(r.subject)}</h2><iframe class="preview-frame modal-frame" sandbox title="Email"></iframe>
          <div class="modal-actions"><button type="button" class="btn-light" data-mact="close">Close</button></div>`);
        document.querySelector('#modal-body iframe').srcdoc = r.html;
      },
      async pause() { await POST(`/marketing/campaigns/${c.id}/pause`); toast('Paused'); reload(); },
      async resume() { await POST(`/marketing/campaigns/${c.id}/send`, { when: 'now' }); toast('Resumed'); reload(); },
      async cancel() {
        if (!(await confirmBox(`Stop "${c.name}" for good? The ${num(s.queued)} emails not sent yet won't be sent.`, 'Stop'))) return;
        await POST(`/marketing/campaigns/${c.id}/cancel`); reload();
      },
      async duplicate() {
        const r = await POST(`/marketing/campaigns/${c.id}/duplicate`);
        navigate(`#/marketing/campaign/${r.id}`);
      },
    },
  };
}

// ---------- email builder: blocks ----------

const BLOCKS = {
  heading: ['Heading', 'H', () => ({ type: 'heading', text: '', size: 'large', align: 'left' })],
  text: ['Text', '¶', () => ({ type: 'text', text: '', align: 'left' })],
  image: ['Image', '🖼', () => ({ type: 'image', src: '', alt: '', link: '', width: 'full' })],
  button: ['Button', '▭', () => ({ type: 'button', text: 'Book now', url: '{{book_url}}', align: 'left', style: 'solid' })],
  coupon: ['Coupon code', '🏷', () => ({ type: 'coupon', code: '', caption: 'Use this code when you book' })],
  room: ['Room spotlight', '🚪', () => ({ type: 'room', room_id: null, text: '', button: '' })],
  callout: ['Highlight box', '❝', () => ({ type: 'callout', text: '' })],
  divider: ['Divider', '—', () => ({ type: 'divider' })],
  spacer: ['Spacer', '↕', () => ({ type: 'spacer', size: 'medium' })],
};

const seg = (k, value, options) => `<span class="mini-seg">${options.map(([v, l]) => `<button type="button" data-bset="${k}" data-v="${v}" class="${String(value) === v ? 'on' : ''}">${l}</button>`).join('')}</span>`;

function blockFields(b, rooms) {
  const input = (k, placeholder = '', max = 200) => `<input type="text" data-k="${k}" value="${esc(b[k] || '')}" placeholder="${esc(placeholder)}" maxlength="${max}">`;
  const area = (k, placeholder = '', rows = 4, max = 5000) => `<textarea data-k="${k}" rows="${rows}" maxlength="${max}" placeholder="${esc(placeholder)}">${esc(b[k] || '')}</textarea>`;
  const align = seg('align', b.align || 'left', [['left', 'Left'], ['center', 'Center']]);
  switch (b.type) {
    case 'heading': return `${input('text', 'Hi {{first_name|there}}!')}<div class="blk-opts">${seg('size', b.size, [['large', 'Big'], ['medium', 'Smaller']])}${align}</div>`;
    case 'text': return `${area('text', 'Write your message. **bold**, [link text](https://...), "- " for a list.', 5)}<div class="blk-opts">${align}</div>`;
    case 'callout': return area('text', 'Something to stand out, like the date and time.', 3, 1000);
    case 'image': return `<div class="blk-image">${b.src ? `<img src="/${esc(b.src)}" alt="">` : '<span class="muted small">No image yet</span>'}
        <button type="button" class="btn-light btn-sm" data-bact="upload">${b.src ? 'Change image' : 'Upload image'}</button></div>
      <div class="row">${input('alt', 'Describe the image (for screen readers)', 120)}${input('link', 'Link when tapped (optional) https://', 500)}</div>
      <div class="blk-opts">${seg('width', b.width, [['full', 'Full width'], ['medium', 'Smaller']])}</div>`;
    case 'button': return `<div class="row">${input('text', 'Book now', 60)}${input('url', 'https://... or {{book_url}}', 500)}</div><div class="blk-opts">${seg('style', b.style, [['solid', 'Filled'], ['outline', 'Outline']])}${align}</div>`;
    case 'coupon': return `<div class="row">${input('code', 'ESCAPE20', 40)}${input('caption', 'Use this code when you book', 200)}</div>`;
    case 'room': return `<select data-k="room_id"><option value="">Choose a room</option>${rooms.map((r) => `<option value="${r.id}" ${String(r.id) === String(b.room_id) ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>
      ${area('text', 'What makes this room special?', 3, 500)}${input('button', 'Button text (default: Book <room>)', 60)}
      <p class="muted small" style="margin:6px 0 0">Uses the room's picture (Setup &rarr; Rooms) and your booking link.</p>`;
    case 'spacer': return `<div class="blk-opts">${seg('size', b.size, [['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']])}</div>`;
    default: return '<p class="muted small" style="margin:0">A thin line between sections.</p>';
  }
}

function builderHtml(blocks, rooms) {
  return `${blocks.map((b, i) => `
    <div class="blk" data-i="${i}">
      <div class="blk-head"><span class="blk-grip" draggable="true" title="Drag to move">⋮⋮</span>
        <span class="blk-type"><span class="blk-icon">${BLOCKS[b.type]?.[1] || ''}</span>${BLOCKS[b.type]?.[0] || b.type}</span>
        <span class="blk-tools">
          <button type="button" data-bact="up" title="Move up" ${i === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" data-bact="down" title="Move down" ${i === blocks.length - 1 ? 'disabled' : ''}>↓</button>
          <button type="button" data-bact="dup" title="Duplicate">⧉</button>
          <button type="button" data-bact="del" title="Delete">✕</button>
        </span></div>
      <div class="blk-body">${blockFields(b, rooms)}</div>
    </div>`).join('')}
    <div class="blk-add"><span class="f-label">Add a block</span>
      <div class="blk-palette">${Object.entries(BLOCKS).map(([k, [label, icon]]) => `<button type="button" class="btn-light btn-sm" data-badd="${k}"><span class="blk-icon">${icon}</span>${label}</button>`).join('')}</div>
      <details class="format-help small"><summary>Formatting and personalising</summary>
        <table><tbody>
          <tr><td><code>**bold**</code></td><td><b>bold</b></td></tr>
          <tr><td><code>[our rooms](https://...)</code></td><td>a link</td></tr>
          <tr><td><code>- item</code></td><td>a bulleted list (one per line)</td></tr>
          <tr><td><code>{{first_name}}</code></td><td>their first name; <code>{{first_name|there}}</code> uses "there" when it's missing</td></tr>
          <tr><td><code>{{book_url}}</code> <code>{{business}}</code></td><td>your booking link and business name</td></tr>
        </tbody></table></details>
    </div>`;
}

// Wires up a builder in `el`; onChange() runs after every edit. Returns { get() } for the blocks.
function mountBuilder(el, initial, rooms, onChange) {
  let blocks = initial.map((b) => ({ ...b }));
  const render = () => { el.innerHTML = builderHtml(blocks, rooms); };
  const changed = (rerender) => { if (rerender) render(); onChange(); };
  render();
  el.addEventListener('input', (e) => {
    const k = e.target.dataset.k;
    const i = Number(e.target.closest('.blk')?.dataset.i);
    if (!k || Number.isNaN(i)) return;
    blocks[i][k] = k === 'room_id' ? (Number(e.target.value) || null) : e.target.value;
    changed(false);
  });
  el.addEventListener('change', (e) => { if (e.target.dataset.k === 'room_id') el.dispatchEvent(new Event('input')); });
  el.addEventListener('click', async (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    const i = Number(t.closest('.blk')?.dataset.i);
    if (t.dataset.badd) {
      blocks.push(BLOCKS[t.dataset.badd][2]());
      changed(true);
      el.querySelector(`.blk[data-i="${blocks.length - 1}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      el.querySelector(`.blk[data-i="${blocks.length - 1}"] input, .blk[data-i="${blocks.length - 1}"] textarea`)?.focus();
      return;
    }
    if (t.dataset.bset) { blocks[i][t.dataset.bset] = t.dataset.v; changed(true); return; }
    const act = t.dataset.bact;
    if (act === 'up' && i > 0) { [blocks[i - 1], blocks[i]] = [blocks[i], blocks[i - 1]]; changed(true); }
    if (act === 'down' && i < blocks.length - 1) { [blocks[i + 1], blocks[i]] = [blocks[i], blocks[i + 1]]; changed(true); }
    if (act === 'dup') { blocks.splice(i + 1, 0, { ...blocks[i] }); changed(true); }
    if (act === 'del') { blocks.splice(i, 1); changed(true); }
    if (act === 'upload') {
      const file = await pickFile('image/png,image/jpeg,image/webp');
      if (!file) return;
      const r = await POST('/marketing/image', { image: await readImage(file, 1200, true) });
      blocks[i].src = r.image;
      changed(true);
    }
  });
  // Drag a block by its handle to move it.
  let from = null;
  el.addEventListener('dragstart', (e) => {
    const blk = e.target.closest('.blk');
    if (!blk || !e.target.classList.contains('blk-grip')) return;
    from = Number(blk.dataset.i);
    blk.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setDragImage(blk, 20, 20);
  });
  el.addEventListener('dragover', (e) => {
    if (from === null) return;
    const blk = e.target.closest('.blk');
    if (!blk) return;
    e.preventDefault();
    el.querySelectorAll('.blk').forEach((x) => x.classList.toggle('drop-target', x === blk));
  });
  el.addEventListener('drop', (e) => {
    const blk = e.target.closest('.blk');
    if (from === null || !blk) return;
    e.preventDefault();
    const to = Number(blk.dataset.i);
    const [moved] = blocks.splice(from, 1);
    blocks.splice(to, 0, moved);
    from = null;
    changed(true);
  });
  el.addEventListener('dragend', () => { from = null; el.querySelectorAll('.blk').forEach((x) => x.classList.remove('dragging', 'drop-target')); });
  return { get: () => blocks };
}
