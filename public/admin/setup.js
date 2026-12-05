// Setup pages: rooms + time slots, waiver text, waiver form settings, lists, links/QR, logins.

import { esc, GET, POST, PUT, DEL, toast, modal, confirmBox, formData, fmtDate, fmtTime, fmtStamp, opt, readImage, pickFile, WEEKDAYS } from './core.js';
import { ctx, reload, navigate, setAccountLabel, onLeave } from './admin.js';

// Setup sections, grouped (shown as a sidebar; a dropdown on small screens).
const GROUPS = [
  ['Business', [['brand', 'Personalization'], ['wording', 'Wording'], ['rooms', 'Rooms & times'], ['lists', 'Game masters & lists'], ['admins', 'Logins']]],
  ['Waiver', [['waivers', 'Waiver text'], ['questions', 'Questions'], ['form', 'Waiver form']]],
  ['Games & photos', [['queue', 'Queue & reminders'], ['photos', 'Photos & results'], ['leaderboard', 'Leaderboard']]],
  ['Connections', [['bookings', 'Bookings (Resova)'], ['email', 'Email'], ['social', 'Social media'], ['discord', 'Discord bot']]],
  ['Data & sharing', [['import', 'Import customers'], ['links', 'Links & QR code'], ['flyer', 'QR flyer']]],
];
const SECTIONS = GROUPS.flatMap(([, items]) => items);

function shell(section, inner) {
  const label = SECTIONS.find(([k]) => k === section)?.[1] || 'Setup';
  return `
    <div class="head"><h1>Setup</h1></div>
    <div class="setup-layout">
      <nav class="setup-side" aria-label="Setup sections">
        ${GROUPS.map(([g, items]) => `<div class="side-group"><div class="side-title">${g}</div>
          ${items.map(([k, l]) => `<a href="#/setup/${k}" class="${k === section ? 'on' : ''}">${l}</a>`).join('')}</div>`).join('')}
      </nav>
      <select class="setup-select" data-change="setupJump" aria-label="Setup section">
        ${GROUPS.map(([g, items]) => `<optgroup label="${g}">${items.map(([k, l]) => `<option value="${k}" ${k === section ? 'selected' : ''}>${l}</option>`).join('')}</optgroup>`).join('')}
      </select>
      <div class="setup-main">
        <h2 class="setup-title">${label}</h2>
        ${inner}
      </div>
    </div>`;
}

export async function setupPage({ params, q }) {
  const section = params[0] || 'brand';
  const id = params[1] || q;
  const pages = { rooms: params[1] ? roomSlotsPage : roomsPage, waivers: params[1] ? waiverEditPage : waiversPage, questions: questionsPage, bookings: bookingsPage, email: emailPage, photos: photosPage, leaderboard: leaderboardPage, import: importPage, form: formPage, lists: listsPage, links: linksPage, admins: adminsPage, social: socialPage, queue: queueSetupPage, discord: discordPage, brand: brandPage, wording: wordingPage, flyer: flyerPage };
  const page = await (pages[section] || brandPage)(id, q);
  return {
    ...page,
    html: shell(pages[section] ? section : 'brand', page.html),
    changes: { ...(page.changes || {}), setupJump: (el) => { location.hash = `#/setup/${el.value}`; } },
  };
}

// ---------- rooms ----------

async function roomsPage() {
  const [rooms, waivers] = await Promise.all([GET('/rooms'), GET('/waivers')]);
  return {
    html: `
      <div class="panel">
        <div class="head" style="margin-bottom:8px"><h2>Rooms</h2><button data-act="add">+ Add room</button></div>
        <div class="table-wrap"><table>
          <thead><tr><th>Photo</th><th>Name</th><th>Capacity</th><th>Waiver</th><th>Order</th><th>Shown</th><th></th></tr></thead>
          <tbody>${rooms.map((r) => `
            <tr data-id="${r.id}">
              <td><button class="link" data-act="image" data-id="${r.id}" title="Change photo"><span class="thumb" style="${r.image ? `background-image:url('/${esc(r.image)}')` : ''}"></span></button></td>
              <td><input type="text" name="name" value="${esc(r.name)}"></td>
              <td style="width:90px"><input type="number" name="capacity" min="1" max="100" value="${r.capacity}"></td>
              <td><select name="waiver_id"><option value="">Default waiver</option>${waivers.map((w) => opt(w.id, w.name, r.waiver_id)).join('')}</select></td>
              <td style="width:80px"><input type="number" name="sort" value="${r.sort}"></td>
              <td><input type="checkbox" name="active" ${r.active ? 'checked' : ''}></td>
              <td class="right nowrap">
                <a class="btn btn-light btn-sm" href="#/setup/rooms/${r.id}">Time slots (${r.slot_count})</a>
                <button class="btn-sm" data-act="save" data-id="${r.id}">Save</button>
              </td>
            </tr>`).join('')}</tbody>
        </table></div>
        <p class="muted small" style="margin-top:8px">Rooms that aren't "shown" are hidden from the waiver page but keep their history.</p>
      </div>`,
    actions: {
      async save(d) {
        const tr = document.querySelector(`tr[data-id="${d.id}"]`);
        const v = (n) => tr.querySelector(`[name=${n}]`);
        await PUT(`/rooms/${d.id}`, { name: v('name').value, capacity: v('capacity').value, waiver_id: v('waiver_id').value, sort: v('sort').value, active: v('active').checked });
        toast('Room saved');
        reload();
      },
      async image(d) {
        const file = await pickFile();
        if (!file) return;
        await POST(`/rooms/${d.id}/image`, { dataUrl: await readImage(file, 900) });
        toast('Photo updated');
        reload();
      },
      add() {
        modal(`<h2>Add room</h2><form>
          <label class="f"><span>Name</span><input type="text" name="name" required></label>
          <label class="f"><span>Capacity</span><input type="number" name="capacity" value="10" min="1"></label>
          <div class="modal-actions"><button type="button" class="btn-light" data-mact="close">Cancel</button><button type="submit">Add</button></div></form>`, {
          async submit(f, close) {
            const r = await POST('/rooms', formData(f));
            close();
            navigate(`#/setup/rooms/${r.id}`);
          },
        });
      },
    },
  };
}

async function roomSlotsPage(roomId) {
  const [rooms, { days }] = await Promise.all([GET('/rooms'), GET(`/rooms/${roomId}/slots`)]);
  const room = rooms.find((r) => String(r.id) === String(roomId));
  const state = days.map((d) => [...d]);
  const draw = () => {
    document.getElementById('slots').innerHTML = state.map((times, wd) => `
      <div class="day">
        <h3>${WEEKDAYS[wd]} <button class="link small" data-act="copy" data-wd="${wd}" title="Copy this day to other days">Copy</button></h3>
        ${times.sort().map((t, i) => `<div class="slot-chip">${fmtTime(t)}<button data-act="rm" data-wd="${wd}" data-i="${i}" aria-label="Remove">&times;</button></div>`).join('') || '<p class="muted small">Closed</p>'}
        <div class="add"><input type="time" id="add-${wd}"><button data-act="addTime" data-wd="${wd}">+</button></div>
      </div>`).join('');
  };
  return {
    html: `
      <div class="head"><div><a href="#/setup/rooms" class="small">&larr; Rooms</a><h2 style="margin:4px 0 0">${esc(room?.name || 'Room')} time slots</h2>
        <div class="muted small">These are the times guests can pick on the waiver page for each day of the week.</div></div>
        <div class="actions"><button data-act="save">Save time slots</button></div></div>
      <div class="slots-grid" id="slots"></div>`,
    after: draw,
    actions: {
      addTime(d) {
        const v = document.getElementById(`add-${d.wd}`).value;
        if (!v) return;
        if (!state[d.wd].includes(v)) state[d.wd].push(v);
        draw();
      },
      rm(d) { state[d.wd].sort().splice(Number(d.i), 1); draw(); },
      copy(d) {
        const from = Number(d.wd);
        modal(`<h2>Copy ${WEEKDAYS[from]}'s times to...</h2><form>
          ${WEEKDAYS.map((w, i) => (i === from ? '' : `<label class="check"><input type="checkbox" name="d${i}" checked> ${w}</label>`)).join('')}
          <div class="modal-actions"><button type="button" class="btn-light" data-mact="close">Cancel</button><button type="submit">Copy</button></div></form>`, {
          submit(f, close) {
            const dd = formData(f);
            WEEKDAYS.forEach((_, i) => { if (dd[`d${i}`]) state[i] = [...state[from]]; });
            close();
            draw();
            toast('Copied. Remember to save.');
          },
        });
      },
      async save() {
        await PUT(`/rooms/${roomId}/slots`, { days: state });
        toast('Time slots saved');
      },
    },
  };
}

// ---------- waivers ----------

async function waiversPage() {
  const waivers = await GET('/waivers');
  return {
    html: `
      <div class="panel">
        <div class="head" style="margin-bottom:8px"><h2>Waivers</h2><button data-act="add">+ New waiver</button></div>
        <p class="muted small">The default waiver is used for every room unless a room has its own (set under Rooms &amp; times). Every edit is kept as a new version, and each signed waiver records the exact version that was signed.</p>
        <div class="table-wrap"><table>
          <thead><tr><th>Name</th><th>Used by</th><th>Signatures</th><th>Versions</th><th>Last edited</th></tr></thead>
          <tbody>${waivers.map((w) => `
            <tr class="click" data-href="#/setup/waivers/${w.id}">
              <td><b>${esc(w.name)}</b> ${w.is_default ? '<span class="tag brand">default</span>' : ''}</td>
              <td>${esc(w.rooms || (w.is_default ? 'All other rooms' : '-'))}</td>
              <td>${w.signatures}</td><td>${w.versions}</td><td>${fmtStamp(w.updated_at)}</td>
            </tr>`).join('')}</tbody>
        </table></div>
      </div>`,
    actions: {
      add() {
        modal(`<h2>New waiver</h2><form>
          <label class="f"><span>Name (staff only)</span><input type="text" name="name" required placeholder="e.g. Kids party waiver"></label>
          <div class="modal-actions"><button type="button" class="btn-light" data-mact="close">Cancel</button><button type="submit">Create</button></div></form>`, {
          async submit(f, close) {
            const def = (await GET('/waivers')).find((w) => w.is_default);
            const base = def ? await GET(`/waivers/${def.id}`) : null;
            const r = await POST('/waivers', { name: f.name.value, body: base?.current?.body || 'Waiver text here.', guardian_text: base?.current?.guardian_text || '', esign_text: base?.current?.esign_text || '' });
            close();
            navigate(`#/setup/waivers/${r.id}`);
          },
        });
      },
    },
  };
}

const PLACEHOLDER_RE = /\[[^\]\n]{2,60}\]/g;

async function waiverEditPage(id) {
  const w = await GET(`/waivers/${id}`);
  const v = w.current || { body: '', guardian_text: '', esign_text: '' };
  const placeholders = [...new Set((v.body.match(PLACEHOLDER_RE) || []))];
  return {
    html: `
      <div class="head"><div><a href="#/setup/waivers" class="small">&larr; Waivers</a><h2 style="margin:4px 0 0">${esc(w.name)} ${w.is_default ? '<span class="tag brand">default</span>' : ''}</h2></div>
        <div class="actions">
          ${w.is_default ? '' : '<button class="btn-light" data-act="makeDefault">Make default</button>'}
          <a class="btn btn-light" href="/" target="_blank" rel="noopener">Preview waiver page</a>
        </div></div>
      ${placeholders.length ? `<div class="notice warn"><b>This waiver still has blanks to fill in:</b> ${placeholders.map(esc).join(', ')}. Customers see these exactly as written.</div>` : ''}
      <form class="panel" data-form="save">
        <label class="f"><span>Name (staff only)</span><input type="text" name="name" value="${esc(w.name)}" required></label>
        <label class="f"><span>Waiver text</span><textarea name="body" class="big">${esc(v.body)}</textarea></label>
        <p class="muted small">Leave a blank line between paragraphs.</p>
        <label class="f"><span>Parent / guardian agreement (shown when signing for minors)</span><textarea name="guardian_text">${esc(v.guardian_text)}</textarea></label>
        <label class="f"><span>Electronic signature consent</span><textarea name="esign_text">${esc(v.esign_text)}</textarea></label>
        <div class="notice info small">Saving changed text creates a new version. Waivers already signed keep the version they signed. Have your lawyer review any changes.</div>
        <button type="submit">Save waiver</button>
      </form>
      <div class="panel">
        <h2>Version history</h2>
        <div class="table-wrap"><table><thead><tr><th>Version</th><th>Saved</th><th>By</th><th>Signatures</th><th></th></tr></thead><tbody>
          ${w.history.map((h) => `<tr><td>#${h.id} ${h.id === w.current_version_id ? '<span class="tag ok">current</span>' : ''}</td><td>${fmtStamp(h.created_at)}</td><td>${esc(h.created_by)}</td><td>${h.signatures}</td>
            <td class="right"><button class="btn-light btn-sm" data-act="viewVersion" data-vid="${h.id}">View</button></td></tr>`).join('')}
        </tbody></table></div>
        ${w.is_default ? '' : '<p style="margin-top:12px"><button class="btn-danger btn-sm" data-act="delete">Delete waiver</button></p>'}
      </div>`,
    forms: {
      async save(f) {
        const r = await PUT(`/waivers/${id}`, formData(f));
        toast(r.versionId !== w.current_version_id ? `Saved as version #${r.versionId}` : 'Saved (text unchanged)');
        reload();
      },
    },
    actions: {
      async makeDefault() { await POST(`/waivers/${id}/default`); toast('This is now the default waiver'); reload(); },
      async viewVersion(d) {
        const ver = await GET(`/waiver-versions/${d.vid}`);
        modal(`<h2>Version #${ver.id}</h2><p class="muted small">Saved ${fmtStamp(ver.created_at)} &middot; SHA-256 ${esc(ver.sha256.slice(0, 16))}...</p>
          <div style="white-space:pre-wrap;font-size:13px;max-height:55vh;overflow:auto;border:1px solid var(--line);border-radius:8px;padding:10px">${esc(ver.body)}</div>
          <div class="modal-actions"><button data-mact="close">Close</button></div>`);
      },
      async delete() {
        if (!(await confirmBox('Delete this waiver? This only works if nobody has signed it.', 'Delete'))) return;
        await DEL(`/waivers/${id}`);
        navigate('#/setup/waivers');
      },
    },
  };
}

// ---------- waiver form settings ----------

async function formPage() {
  const { settings: s, mailConfigured } = await GET('/settings');
  return {
    html: `
      <form data-form="save">
        <div class="grid2">
          <div class="panel">
            <h2>Minors</h2>
            <label class="check"><input type="checkbox" name="w_minorsEnabled" ${s.waiver.minorsEnabled ? 'checked' : ''}> Parents/guardians can sign for minors</label>
            <div class="row">
              <label class="f"><span>Adults are this age or older</span><input type="number" name="w_adultAge" min="13" max="25" value="${s.waiver.adultAge}"></label>
              <label class="f"><span>Most minors per waiver</span><input type="number" name="w_maxMinors" min="1" max="30" value="${s.waiver.maxMinors}"></label>
            </div>
            <label class="check"><input type="checkbox" name="w_requireMinorBirthdate" ${s.waiver.requireMinorBirthdate ? 'checked' : ''}> Require each minor's birthdate</label>
          </div>
          <div class="panel">
            <h2>Check-in &amp; flow</h2>
            <label class="check"><input type="checkbox" name="w_returningCheckin" ${s.waiver.returningCheckin ? 'checked' : ''}> Returning guests can check in with email + last name</label>
            <label class="check"><input type="checkbox" name="w_askTeamName" ${s.waiver.askTeamName ? 'checked' : ''}> Ask the first signer for a team name</label>
            <label class="check"><input type="checkbox" name="w_emailRequired" ${s.waiver.emailRequired ? 'checked' : ''}> Email address is required</label>
            <div class="row">
              <label class="f"><span>Gender choices</span><select name="w_genderOptions">${opt('full', 'Male, Female, Nonbinary, Other, Prefer not to say', s.waiver.genderOptions)}${opt('simple', 'Male, Female, Prefer not to say', s.waiver.genderOptions)}</select></label>
            </div>
            <div class="row">
              <label class="f"><span>Sign-ahead link: days ahead</span><input type="number" name="w_advanceDays" min="1" max="365" value="${s.waiver.advanceDays}"></label>
              <label class="f"><span>Kiosk resets after (seconds)</span><input type="number" name="w_kioskResetSeconds" min="10" max="600" value="${s.waiver.kioskResetSeconds}"></label>
            </div>
          </div>
          <div class="panel">
            <h2>Email</h2>
            ${mailConfigured ? '<div class="notice info small">Email sending is set up.</div>' : '<div class="notice warn small">Email sending isn\'t set up yet, so waiver copies are logged but not sent.</div>'}
            <a class="btn btn-light" href="#/setup/email">Email settings &rarr;</a>
          </div>
        </div>
        <div class="notice info small">The questions guests answer are under <a href="#/setup/questions">Questions</a>. Every line of text on the waiver screens, like the message after signing, is under <a href="#/setup/wording">Wording</a>. The business name, logo and colours are under <a href="#/setup/brand">Personalization</a>.</div>
        <button type="submit">Save waiver form settings</button>
      </form>`,
    forms: {
      async save(f) {
        const d = formData(f);
        const pick = (prefix) => Object.fromEntries(Object.entries(d).filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), v]));
        await PUT('/settings', { waiver: pick('w_') });
        toast('Settings saved. The waiver page uses them right away.');
        reload();
      },
    },
  };
}

// ---------- questions ----------

const TYPES = {
  text: ['Short answer', 'A one-line text box.'],
  textarea: ['Long answer', 'A bigger text box for a few sentences.'],
  yesno: ['Yes / No', 'Two buttons: Yes or No.'],
  select: ['Choice list', 'Pick one from a list you write.'],
  checkbox: ['Checkbox', 'A single tick box (optional unless required).'],
  attest: ['Must agree', 'A tick box they have to tick to sign (e.g. a health statement).'],
  tel: ['Phone number', ''],
  birthday: ['Age check', ''],
  gender: ['Gender', ''],
  referral: ['Referral list', 'Choices come from Setup → Lists.'],
  marketing: ['Promotions opt-in', 'Starts unticked, as consent rules require.'],
};
const CUSTOM_TYPE_KEYS = ['text', 'textarea', 'yesno', 'select', 'checkbox', 'attest'];
const alwaysRequired = (q) => q.type === 'birthday' || q.type === 'attest';

async function questionsPage() {
  const { settings: s } = await GET('/settings');
  const qs = s.questions.map((q) => ({ ...q }));
  let dirty = false;

  const card = (q, i) => `
    <div class="q-card ${q.active ? '' : 'off'}" data-i="${i}">
      <div class="q-move">
        <button type="button" class="link" data-act="up" data-i="${i}" title="Move up" ${i === 0 ? 'disabled' : ''}>&uarr;</button>
        <button type="button" class="link" data-act="down" data-i="${i}" title="Move down" ${i === qs.length - 1 ? 'disabled' : ''}>&darr;</button>
      </div>
      <div class="q-main">
        <div class="q-top">
          <input type="text" data-q="label" value="${esc(q.label)}" aria-label="Question text" placeholder="Question text">
          <label class="switch"><input type="checkbox" data-q="active" ${q.active ? 'checked' : ''}> <span>${q.active ? 'Asked' : 'Off'}</span></label>
        </div>
        <div class="q-meta">
          ${q.key === 'gm_note'
            ? `<span class="tag">${esc(TYPES[q.type][0])}</span><span class="tag brand" title="Kept with each signed waiver, so it's asked every visit. Shown on the Queue and the game page.">for the game master</span>`
            : q.builtin
            ? `<span class="tag">${esc(TYPES[q.type]?.[0] || q.type)}</span><span class="tag brand" title="Saved on the customer's profile and filled in for returning guests">saved to profile</span>`
            : `<select data-q="type" aria-label="Answer type">${CUSTOM_TYPE_KEYS.map((t) => opt(t, TYPES[t][0], q.type)).join('')}</select><span class="tag warn" title="Kept with each signed waiver, so it's asked every visit">asked every visit</span>`}
          ${q.type === 'birthday' ? `<select data-q="mode" aria-label="How to check age">${opt('age_check', `Tick box: "I am ${s.waiver.adultAge} or older"`, q.mode)}${opt('birthdate', 'Ask for their birthdate', q.mode)}</select>` : ''}
          <label class="check small"><input type="checkbox" data-q="required" ${q.required || alwaysRequired(q) ? 'checked' : ''} ${alwaysRequired(q) ? 'disabled' : ''}> Required</label>
          ${q.type === 'checkbox' ? `<label class="check small"><input type="checkbox" data-q="default" ${q.default ? 'checked' : ''}> Starts ticked</label>` : ''}
          ${q.builtin ? '' : `<button type="button" class="link" data-act="rmQ" data-i="${i}" style="color:var(--danger);margin-left:auto">Delete</button>`}
        </div>
        ${q.type === 'select' ? `<label class="f small" style="margin:8px 0 0"><span>Choices (one per line)</span><textarea data-q="options" rows="3">${esc((q.options || []).join('\n'))}</textarea></label>` : ''}
        <input type="text" data-q="help" value="${esc(q.help || '')}" placeholder="Optional help text shown under the question" class="q-help">
        ${q.key === 'gm_note' ? '<div class="muted small">Answers show on the Queue (under each game) and on the game page.</div>'
          : TYPES[q.type]?.[1] ? `<div class="muted small">${esc(TYPES[q.type][1])}</div>` : ''}
      </div>
    </div>`;

  const draw = () => {
    document.getElementById('questions').innerHTML = qs.map(card).join('');
    document.getElementById('q-count').textContent = `${qs.filter((q) => q.active).length} of ${qs.length} asked`;
  };
  const read = () => {
    document.querySelectorAll('#questions .q-card').forEach((row) => {
      const q = qs[Number(row.dataset.i)];
      row.querySelectorAll('[data-q]').forEach((el) => {
        const k = el.dataset.q;
        if (el.type === 'checkbox') { if (!el.disabled) q[k] = el.checked; }
        else if (k === 'options') q.options = el.value.split(/\n|,/).map((x) => x.trim()).filter(Boolean);
        else q[k] = el.value;
      });
    });
  };
  const change = (fn) => { read(); fn(); dirty = true; draw(); };

  return {
    html: `
      <div class="head">
        <div><h2 style="margin:0">Questions on the waiver</h2>
          <div class="muted small">Name, email, the waiver text and the signature are always there. Everything else is up to you. <span id="q-count"></span></div></div>
        <div class="actions">
          <a class="btn btn-light" href="/" target="_blank" rel="noopener">Preview waiver page</a>
          <button type="button" class="btn-light" data-act="addQ">+ Add question</button>
          <button type="button" data-act="save">Save questions</button>
        </div>
      </div>
      <div class="notice info small"><b>Saved to profile</b> questions are filled in for returning guests. <b>Asked every visit</b> questions (ones you add) are shown each time, so use them for things like health statements or "what's the occasion today?".</div>
      <div id="questions"></div>
      <div class="actions" style="margin-top:12px"><button type="button" class="btn-light" data-act="addQ">+ Add question</button><button type="button" data-act="save">Save questions</button></div>`,
    after() {
      draw();
      const box = document.getElementById('questions');
      box.addEventListener('input', () => { dirty = true; });
      box.addEventListener('change', (e) => {
        if (['active', 'type'].includes(e.target.dataset.q)) change(() => {});
      });
      window.onbeforeunload = () => (dirty ? true : undefined);
      window.addEventListener('hashchange', () => { window.onbeforeunload = null; }, { once: true });
    },
    actions: {
      up(d) { change(() => { const i = Number(d.i); if (i > 0) [qs[i - 1], qs[i]] = [qs[i], qs[i - 1]]; }); },
      down(d) { change(() => { const i = Number(d.i); if (i < qs.length - 1) [qs[i + 1], qs[i]] = [qs[i], qs[i + 1]]; }); },
      async rmQ(d) {
        read();
        if (!(await confirmBox(`Delete "${qs[Number(d.i)].label}"? Answers already given stay on the signed waivers.`, 'Delete'))) return;
        change(() => qs.splice(Number(d.i), 1));
      },
      addQ() {
        read();
        modal(`
          <h2>Add a question</h2>
          <form>
            <label class="f"><span>Question</span><input type="text" name="label" required placeholder="e.g. What's the occasion?"></label>
            <label class="f"><span>Answer type</span><select name="type" id="new-q-type">${CUSTOM_TYPE_KEYS.map((t) => opt(t, `${TYPES[t][0]} - ${TYPES[t][1]}`, 'text')).join('')}</select></label>
            <label class="f" id="new-q-opts" hidden><span>Choices (one per line)</span><textarea name="options" rows="4"></textarea></label>
            <label class="check"><input type="checkbox" name="required"> Required</label>
            <div class="modal-actions"><button type="button" class="btn-light" data-mact="close">Cancel</button><button type="submit">Add</button></div>
          </form>`, {
          submit(f, close) {
            const d = formData(f);
            const options = d.options.split(/\n|,/).map((x) => x.trim()).filter(Boolean);
            if (d.type === 'select' && !options.length) return toast('Add at least one choice.', true);
            qs.push({ key: '', type: d.type, label: d.label.trim(), options: d.type === 'select' ? options : undefined, active: true, required: d.required || d.type === 'attest', builtin: false });
            dirty = true;
            close();
            draw();
            document.querySelector('#questions .q-card:last-child')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            toast('Question added. Remember to save.');
          },
        });
        document.getElementById('new-q-type').addEventListener('change', (e) => { document.getElementById('new-q-opts').hidden = e.target.value !== 'select'; });
      },
      async save() {
        read();
        const r = await PUT('/settings', { questions: qs.map((q) => ({ ...q, required: alwaysRequired(q) ? true : Boolean(q.required) })) });
        qs.splice(0, qs.length, ...r.settings.questions.map((q) => ({ ...q })));
        dirty = false;
        draw();
        toast('Questions saved. The waiver page uses them right away.');
      },
    },
  };
}

// ---------- bookings (Resova sync) ----------

async function bookingsPage() {
  const d = await GET('/bookings');
  const s = d.settings;
  const st = d.status;
  const dayLabel = (ymd) => fmtDate(ymd, { weekday: 'short', month: 'short', day: 'numeric' });
  return {
    html: `
      <div class="grid2">
        <div class="panel">
          <h2>1. Resova's booking calendar</h2>
          <p class="small">Paste Resova's <b>iCal calendar link</b> (the <i>yourname.resova.us</i> address), or the secret iCal address of the
            Google Calendar Resova writes bookings to. Bookings are read every ${s.syncMinutes} minutes; "All Blocked" times are ignored.</p>
          ${st ? `<div class="notice ${st.ok ? 'info' : 'warn'} small"><b>${st.ok ? 'Last sync' : 'Sync problem'}</b> (${fmtStamp(st.at)}): ${esc(st.message)}</div>` : ''}
          ${d.envCalendar ? '<div class="notice info small">Using the calendar address from the server settings (BOOKINGS_ICAL_URL).</div>' : ''}
          <form data-form="calendar">
            <label class="f"><span>Secret iCal address</span><input type="text" name="icalUrl" value="${esc(s.icalUrl)}" placeholder="https://calendar.google.com/calendar/ical/.../private-.../basic.ics" autocomplete="off"></label>
            <div class="row">
              <label class="f"><span>Check every (minutes)</span><input type="number" name="syncMinutes" min="2" max="240" value="${s.syncMinutes}"></label>
              <label class="f"><span>Days ahead to read</span><input type="number" name="daysAhead" min="7" max="365" value="${s.daysAhead}"></label>
            </div>
            <div class="actions"><button type="submit">Save</button><button type="button" class="btn-light" data-act="sync">Sync now</button></div>
          </form>
        </div>
        <div class="panel">
          <h2>2. Resova webhook (instant, adds emails)</h2>
          <p class="small">The calendar doesn't include the booker's email. Add this address in <b>Resova &rarr; Settings &rarr; General Settings &rarr; Webhooks</b>
            with the booking events (<i>transaction.created</i>, <i>booking.update</i>, <i>booking.cancelled</i>). New bookings then show up instantly, with the booker's email and phone.</p>
          <span class="code">${esc(d.webhookUrls.resova)}</span>
          <div class="actions"><button class="btn-light btn-sm" data-act="copy" data-url="${esc(d.webhookUrls.resova)}">Copy</button>
            <button class="btn-light btn-sm" data-act="newToken">Make a new address</button></div>
          <h3>Other booking software</h3>
          <p class="small muted">Changing booking systems later? Anything that can send a webhook (or Make.com/Zapier) can post bookings here. Flat JSON is fine:
            <span class="code" style="display:inline">{"room":"Haunted Mansion","date":"2026-12-05","time":"15:30","name":"Pat Smith","email":"pat@example.com","players":6}</span></p>
          <span class="code">${esc(d.webhookUrls.generic)}</span>
        </div>
      </div>

      <form class="panel" data-form="options">
        <h2>3. How bookings are used</h2>
        <label class="check"><input type="checkbox" name="onlyBookedTimes" ${s.onlyBookedTimes ? 'checked' : ''}> On the waiver page, only show <b>booked</b> times
          <span class="muted small">(stops guests picking the wrong time; they can still tap "show all times")</span></label>
        <label class="check"><input type="checkbox" name="autoInvite" ${s.autoInvite ? 'checked' : ''}> Email each booker their waiver links as soon as they book
          <span class="muted small">(needs the webhook for their email${d.mailConfigured ? '' : ', and email sending set up'})</span></label>
        ${d.mailConfigured ? '' : '<div class="notice warn small">Email sending isn\'t set up yet, so invite emails can\'t go out. Add the SMTP settings to the server.</div>'}
        <label class="f"><span>Invite subject</span><input type="text" name="inviteSubject" value="${esc(s.inviteSubject)}"></label>
        <label class="f"><span>Invite message</span><textarea name="inviteMessage" rows="9">${esc(s.inviteMessage)}</textarea></label>
        <p class="muted small">You can use {name}, {room}, {date}, {time}, {business}, {myLink} (the booker's own link: fills in their details if they've been before) and {groupLink} (to forward to their group).</p>
        <button type="submit">Save</button>
      </form>

      <div class="panel">
        <h2>4. Room names in Resova</h2>
        <p class="small muted">Bookings are matched to rooms by name. If Resova calls a room something else (e.g. "Haunted Mansion - Private Booking"), add that here.</p>
        ${d.rooms.map((r) => `
          <div class="inline" style="margin-bottom:8px" data-room="${r.id}">
            <b style="min-width:150px">${esc(r.name)}</b>
            <input type="text" value="${esc(r.booking_names)}" placeholder="Other names, separated by commas" style="flex:1">
            <button class="btn-light btn-sm" data-act="saveNames" data-id="${r.id}">Save</button>
          </div>`).join('')}
        ${d.unmatched.length ? `
          <div class="notice warn small" style="margin-top:12px"><b>${d.unmatched.length} upcoming booking${d.unmatched.length === 1 ? '' : 's'} didn't match a room:</b>
            ${d.unmatched.map((b) => `<br>"${esc(b.item_name)}" &middot; ${dayLabel(b.date)} ${fmtTime(b.time)}${b.customer_name ? ` &middot; ${esc(b.customer_name)}` : ''}`).join('')}
            <br>If these are rooms, add the name above. Party packages and other non-room items can be ignored.</div>` : ''}
      </div>

      <div class="panel">
        <h2>Upcoming bookings (${d.upcoming.filter((b) => !b.cancelled).length})</h2>
        ${d.upcoming.length ? `<div class="table-wrap"><table>
          <thead><tr><th>When</th><th>Room</th><th>Booked by</th><th>Signed</th><th>From</th><th></th></tr></thead>
          <tbody>${d.upcoming.map((b) => `
            <tr ${b.game_id ? `class="click" data-href="#/games/${b.game_id}"` : ''} style="${b.cancelled ? 'opacity:.5' : ''}">
              <td class="nowrap">${dayLabel(b.date)} ${fmtTime(b.time)}</td>
              <td>${esc(b.room_name || b.item_name)} ${b.room_id ? '' : '<span class="tag warn">no room</span>'}</td>
              <td>${esc(b.customer_name)}${b.customer_email ? `<br><span class="muted small">${esc(b.customer_email)}</span>` : ''}</td>
              <td>${b.cancelled ? '<span class="tag danger">cancelled</span>' : `${b.signed}${b.players ? ` / ${b.players}` : ''}`}</td>
              <td><span class="tag">${esc(b.source)}</span>${b.invited_at ? ' <span class="tag ok">invited</span>' : ''}</td>
              <td class="right nowrap">${!b.cancelled && b.customer_email ? `<button class="btn-light btn-sm" data-act="invite" data-id="${b.id}">${b.invited_at ? 'Re-send' : 'Email'} waiver link</button>` : ''}</td>
            </tr>`).join('')}</tbody></table></div>`
          : '<p class="muted">No upcoming bookings yet. Add the calendar address or webhook above.</p>'}
      </div>`,
    forms: {
      async calendar(f) {
        const v = formData(f);
        await PUT('/bookings/settings', { icalUrl: v.icalUrl, syncMinutes: v.syncMinutes, daysAhead: v.daysAhead });
        toast('Saved. Syncing...');
        if (v.icalUrl) await POST('/bookings/sync');
        reload();
      },
      async options(f) {
        await PUT('/bookings/settings', formData(f));
        toast('Saved');
        reload();
      },
    },
    actions: {
      async sync() {
        toast('Syncing...');
        const r = await POST('/bookings/sync');
        toast(r.status.message, !r.status.ok);
        reload();
      },
      async copy(dd) { await navigator.clipboard.writeText(dd.url); toast('Copied'); },
      async newToken() {
        if (!(await confirmBox('Make a new webhook address? The old one stops working, so you\'ll need to update it in Resova.', 'Make new address'))) return;
        await POST('/bookings/webhook-token');
        reload();
      },
      async saveNames(dd) {
        const val = document.querySelector(`[data-room="${dd.id}"] input`).value;
        const r = await PUT(`/rooms/${dd.id}/booking-names`, { booking_names: val });
        toast(r.matched ? `Saved. ${r.matched} booking${r.matched === 1 ? '' : 's'} matched.` : 'Saved');
        reload();
      },
      async invite(dd) {
        await POST(`/bookings/${dd.id}/invite`);
        toast('Waiver link emailed');
        reload();
      },
    },
  };
}

// ---------- email ----------

const PROVIDERS = {
  brevo: {
    label: 'Brevo (recommended)', host: 'smtp-relay.brevo.com', port: 587, secure: false,
    help: 'In Brevo: <b>SMTP &amp; API &rarr; SMTP</b>. The username is the "SMTP login" shown there (looks like <i>1a2b3c001@smtp-brevo.com</i>); the password is an <b>SMTP key</b> you generate on that page. '
      + 'Also authenticate your website\'s domain under <b>Senders, Domains &amp; Dedicated IPs</b> and add your From address as a sender, or emails may land in spam.',
  },
  google: {
    label: 'Google Workspace / Gmail', host: 'smtp.gmail.com', port: 587, secure: false,
    help: 'Username: the full Google address. Password: an <b>App password</b> (Google Account &rarr; Security &rarr; 2-Step Verification &rarr; App passwords), not your normal password. The From address must be that address or one of its aliases. Limit about 2,000 emails a day.',
  },
  microsoft: {
    label: 'Microsoft 365 / Outlook', host: 'smtp.office365.com', port: 587, secure: false,
    help: 'Username: the full mailbox address. "Authenticated SMTP" has to be allowed for that mailbox in the Microsoft 365 admin center.',
  },
  ses: {
    label: 'Amazon SES (us-east-1)', host: 'email-smtp.us-east-1.amazonaws.com', port: 587, secure: false,
    help: 'Use the SMTP credentials created in the SES console (not your AWS login), and verify your domain in SES first.',
  },
  other: { label: 'Other', host: '', port: 587, secure: false, help: 'Use the SMTP details from your email provider.' },
};

async function emailPage() {
  const d = await GET('/settings/email');
  const e = d.email;
  const current = Object.entries(PROVIDERS).find(([k, p]) => k !== 'other' && p.host === e.smtpHost)?.[0] || (e.smtpHost ? 'other' : 'brevo');
  const status = d.configured
    ? `<div class="notice info"><b>Email sending is on</b>${d.source === 'server' ? ' (using the SMTP settings in the server\'s .env file; anything saved here takes over)' : ''}. Use "Send test email" to check it works.</div>`
    : '<div class="notice warn"><b>Email sending is off.</b> Waiver copies and booking invites are logged but not sent until this is filled in.</div>';
  return {
    html: `
      ${status}
      <div class="grid2">
        <form class="panel" data-form="save" autocomplete="off">
          <h2>Sending service</h2>
          <label class="f"><span>Provider</span><select name="provider" data-change="provider">${Object.entries(PROVIDERS).map(([k, p]) => opt(k, p.label, current)).join('')}</select></label>
          <p class="small muted" id="provider-help">${PROVIDERS[current].help}</p>
          <div class="row">
            <label class="f" style="grid-column:span 2"><span>SMTP server</span><input type="text" name="smtpHost" value="${esc(e.smtpHost || (current === 'brevo' ? PROVIDERS.brevo.host : ''))}" placeholder="smtp-relay.brevo.com"></label>
            <label class="f"><span>Port</span><input type="number" name="smtpPort" value="${esc(e.smtpPort || 587)}"></label>
          </div>
          <label class="f"><span>Security</span><select name="smtpSecure">${opt('false', 'STARTTLS (port 587, usual)', String(Boolean(e.smtpSecure)))}${opt('true', 'SSL/TLS (port 465)', String(Boolean(e.smtpSecure)))}</select></label>
          <label class="f"><span>Username / SMTP login</span><input type="text" name="smtpUser" value="${esc(e.smtpUser)}" autocomplete="off"></label>
          <label class="f"><span>Password / SMTP key</span><input type="password" name="smtpPass" value="" autocomplete="new-password" placeholder="${e.passSet ? 'Saved. Leave blank to keep it.' : 'Paste the SMTP key or app password'}"></label>
          ${e.passSet ? '<label class="check small"><input type="checkbox" name="clearPass"> Remove the saved password</label>' : ''}
          <p class="muted small">The password is stored encrypted on the server and is never shown again.</p>
          <h3>Emails come from</h3>
          <div class="row">
            <label class="f"><span>From address</span><input type="email" name="fromAddress" value="${esc(e.fromAddress)}" placeholder="waivers@yourdomain.com"></label>
            <label class="f"><span>From name</span><input type="text" name="fromName" value="${esc(e.fromName)}"></label>
          </div>
          <label class="f"><span>Replies go to (optional)</span><input type="email" name="replyTo" value="${esc(e.replyTo)}" placeholder="info@yourdomain.com"></label>
          <p class="muted small">The wording of the waiver copy email is under <a href="#/setup/wording">Wording</a>.</p>
          <button type="submit">Save</button>
        </form>
        <div>
          <div class="panel">
            <h2>Send a test email</h2>
            <p class="small muted">Saves the settings, then sends a short test message.</p>
            <div class="inline">
              <input type="email" id="test-to" placeholder="you@example.com" value="${esc(e.replyTo || e.fromAddress || '')}" style="flex:1;min-width:200px">
              <button data-act="test">Send test email</button>
            </div>
            <div id="test-result" style="margin-top:10px"></div>
          </div>
          <div class="panel">
            <h2>What gets emailed</h2>
            <ul class="small" style="margin:0;padding-left:18px">
              <li>A copy of the signed waiver (PDF), when the guest ticks "email me a copy".</li>
              <li>Waiver links to bookers (Setup &rarr; Bookings), automatically or from a game page.</li>
              <li>Coming next: team photos and results after the game.</li>
            </ul>
          </div>
        </div>
      </div>`,
    changes: {
      provider(el) {
        const p = PROVIDERS[el.value];
        const f = el.form;
        if (p.host) f.smtpHost.value = p.host;
        f.smtpPort.value = p.port;
        f.smtpSecure.value = String(p.secure);
        document.getElementById('provider-help').innerHTML = p.help;
      },
    },
    forms: {
      async save(f) {
        await saveEmail(f);
        toast('Email settings saved');
        reload();
      },
    },
    actions: {
      async test(_, btn) {
        const to = document.getElementById('test-to').value.trim();
        const box = document.getElementById('test-result');
        if (!to) return toast('Enter an address to send the test to.', true);
        btn.disabled = true;
        box.innerHTML = '<span class="muted small">Saving and sending...</span>';
        try {
          await saveEmail(document.querySelector('form[data-form="save"]'));
          await POST('/settings/email/test', { to });
          box.innerHTML = `<div class="notice info small">Sent to ${esc(to)}. Check that inbox (and spam).</div>`;
        } catch (err) {
          box.innerHTML = `<div class="notice danger small">${esc(err.message)}</div>`;
        } finally {
          btn.disabled = false;
        }
      },
    },
  };
}

function saveEmail(f) {
  const v = formData(f);
  return PUT('/settings/email', {
    smtpHost: v.smtpHost, smtpPort: v.smtpPort, smtpSecure: v.smtpSecure === 'true', smtpUser: v.smtpUser,
    smtpPass: v.smtpPass, clearPass: Boolean(v.clearPass), fromAddress: v.fromAddress, fromName: v.fromName,
    replyTo: v.replyTo,
  });
}

// ---------- photos & results ----------

async function photosPage(q) {
  const [{ settings: s, mailConfigured }, g, rooms] = await Promise.all([GET('/settings'), GET('/google/status'), GET('/rooms')]);
  const roomLook = (r) => { try { return r.overlay ? JSON.parse(r.overlay) : null; } catch { return null; } };
  const STYLE_NAMES = { banner: 'Border + banner', frame: 'Frame image', none: 'No border' };
  const o = s.overlay, r = s.results;
  const notice = q?.get?.('google') === 'connected' ? `<div class="notice info"><b>Google Photos connected${g.accountEmail ? ` (${esc(g.accountEmail)})` : ''}.</b> Use "Add from Google Photos" on any game.</div>`
    : q?.get?.('google_error') ? `<div class="notice danger"><b>Google Photos didn't connect:</b> ${esc(q.get('google_error'))}</div>` : '';
  const chk = (name, label, on) => `<label class="check small"><input type="checkbox" name="${name}" ${on ? 'checked' : ''}> ${label}</label>`;
  const col = (name, label) => `<label class="inline small" style="margin:4px 14px 4px 0"><input type="color" name="${name}" value="${esc(o[name])}"> ${label}</label>`;
  const previewUrl = (failed) => `/api/admin/overlay-preview?t=${Date.now()}${failed ? '&failed=1' : ''}`;
  return {
    html: `
      ${notice}
      <div class="grid2">
        <form class="panel" data-form="overlay">
          <h2>Photo border</h2>
          <label class="f"><span>Style</span><select name="style">
            ${opt('banner', 'Border + banner with logo, team name and result', o.style)}
            ${opt('frame', 'My own frame image (PNG with a see-through middle)', o.style)}
            ${opt('none', 'No border', o.style)}</select></label>
          <div>${col('barColor', 'Border/banner')}${col('textColor', 'Text')}${col('accentColor', 'Result badge')}</div>
          <div class="row">
            <label class="f"><span>Border thickness (% of width)</span><input type="number" name="borderWidth" min="0" max="10" step="0.5" value="${o.borderWidth}"></label>
            <label class="f"><span>Banner height (% of height)</span><input type="number" name="barHeight" min="8" max="30" value="${o.barHeight}"></label>
          </div>
          <div class="inline" style="gap:14px">${chk('showLogo', 'Logo', o.showLogo)}${chk('showTeam', 'Team name', o.showTeam)}${chk('showRoom', 'Room', o.showRoom)}${chk('showDate', 'Date', o.showDate)}${chk('showResult', 'Result', o.showResult)}</div>
          <div class="row">
            <label class="f"><span>Escaped badge ({time} = their time)</span><input type="text" name="escapedText" maxlength="40" value="${esc(o.escapedText)}"></label>
            <label class="f"><span>Didn't-escape badge</span><input type="text" name="failedText" maxlength="40" value="${esc(o.failedText)}"></label>
          </div>
          <div class="f-label">Frame image</div>
          <div class="inline">${o.frameImage ? `<img src="/${esc(o.frameImage)}" alt="" style="max-height:60px;border:1px solid var(--line);border-radius:6px">` : '<span class="muted small">None uploaded</span>'}
            <button type="button" class="btn-light btn-sm" data-act="frame">Upload frame PNG</button>
            ${o.frameImage ? '<button type="button" class="btn-light btn-sm" data-act="rmFrame">Remove</button>' : ''}</div>
          ${chk('frameText', 'Write the team name and result on my frame too', o.frameText)}
          ${chk('defaultBorder', 'New photos start with the border on (each photo can be switched)', o.defaultBorder)}
          <div class="row" style="margin-top:12px">
            <label class="f"><span>Photos that aren't the frame's shape</span><select name="fit">
              ${opt('crop', 'Crop to fit (keeps the best part)', o.fit || 'crop')}
              ${opt('pad', 'Show it all, with space around it', o.fit)}</select></label>
            <label class="f"><span>Added space</span><select name="fill">
              ${opt('blur', 'Soft blur of the photo', o.fill || 'blur')}
              ${opt('white', 'White', o.fill)}
              ${opt('black', 'Black', o.fill)}</select></label>
          </div>
          <p class="muted small">Any photo can be fixed by hand too: <b>Edit</b> on the photo moves it, crops it or adds space (more room above heads, say).
            The logo comes from Setup &rarr; Waiver form.</p>
          <button type="submit">Save border</button>
        </form>
        <div class="panel">
          <div class="head" style="margin-bottom:8px"><h2 style="margin:0">Preview</h2>
            <span class="actions"><button class="btn-light btn-sm" data-act="preview" data-failed="0">Escaped</button><button class="btn-light btn-sm" data-act="preview" data-failed="1">Didn't escape</button></span></div>
          <img id="overlay-preview" class="overlay-preview" src="${previewUrl(false)}" alt="Border preview">
          <p class="muted small" style="margin-top:6px">Uses your newest team photo (or a placeholder) with a sample team.</p>
        </div>
      </div>

      <div class="panel">
        <h2>A different frame for each room</h2>
        <p class="muted small">Give a room its own frame image, colours or style. Photos from that room use it automatically: in the results email, on the game page and in social posts.</p>
        <div class="table-wrap"><table>
          <thead><tr><th>Room</th><th>Look</th><th></th></tr></thead>
          <tbody>${rooms.filter((r) => r.active).map((r) => {
            const own = roomLook(r);
            return `<tr><td><b>${esc(r.name)}</b></td>
              <td>${own ? `<span class="tag brand">Own: ${esc(STYLE_NAMES[own.style || o.style])}</span>${own.frameImage ? ` <img src="/${esc(own.frameImage)}" alt="" class="frame-thumb">` : ''}` : '<span class="muted">Same as the default</span>'}</td>
              <td class="right"><button type="button" class="btn-light btn-sm" data-act="roomFrame" data-id="${r.id}">${own ? 'Edit' : 'Customize'}</button></td></tr>`;
          }).join('')}</tbody></table></div>
      </div>

      <form class="panel" data-form="results">
        <h2>Results email</h2>
        ${mailConfigured ? '' : '<div class="notice warn small">Email sending isn\'t set up yet (Setup &rarr; Email).</div>'}
        ${chk('autoSendOnComplete', '<b>Send automatically</b> when a game is completed in the Queue, if it has photos. (You can always send from the game page.)', r.autoSendOnComplete)}
        <p class="small muted">Goes to every adult player who ticked "Email me our team photo", and to the parents of minors who played. You can use {team}, {room}, {date}, {time}, {clues}, {name}, {business}.</p>
        <label class="f"><span>Subject</span><input type="text" name="subject" value="${esc(r.subject)}"></label>
        <div class="row">
          <label class="f"><span>Message when they escape</span><textarea name="escapedMessage" rows="3">${esc(r.escapedMessage)}</textarea></label>
          <label class="f"><span>Message when they don't</span><textarea name="failedMessage" rows="3">${esc(r.failedMessage)}</textarea></label>
        </div>
        <h3>Reviews</h3>
        <label class="f"><span>How to ask</span><select name="reviewMode">
          ${opt('rating', 'Star rating first: guests who rate you highly get one-tap review buttons', r.reviewMode || 'rating')}
          ${opt('links', 'Review buttons straight in the email', r.reviewMode)}
          ${opt('off', "Don't ask for reviews", r.reviewMode)}</select></label>
        <div class="row">
          <label class="f"><span>Rating question</span><input type="text" name="ratingQuestion" value="${esc(r.ratingQuestion || 'How was your game?')}"></label>
          <label class="f"><span>Ask for a public review at</span><select name="reviewThreshold">
            ${[5, 4, 3].map((n) => opt(n, n === 5 ? '5 stars only' : `${n} stars or more`, r.reviewThreshold ?? 5)).join('')}</select></label>
        </div>
        <label class="f"><span>Below that</span><select name="belowThreshold" data-change="belowThreshold">
          ${opt('feedback_link', 'Ask what we could do better, plus a small "or review us publicly" link', r.belowThreshold || 'feedback_link')}
          ${opt('feedback', 'Ask what we could do better (no review links)', r.belowThreshold)}
          ${opt('thanks', 'Just say thanks', r.belowThreshold)}</select></label>
        <div class="notice warn small" id="gating-note" ${(r.belowThreshold || 'feedback_link') === 'feedback_link' ? 'hidden' : ''}>
          Heads-up: Google's review policy doesn't allow asking only happy customers for reviews ("review gating"); it can remove reviews or flag your listing.
          Yelp doesn't allow asking for reviews at all. Keeping the small public-review link for everyone stays within Google's rules.</div>
        <div class="row">
          <label class="f"><span>Message for guests who rate you highly</span><textarea name="reviewPrompt" rows="2">${esc(r.reviewPrompt || '')}</textarea></label>
          <label class="f"><span>Message for everyone else</span><textarea name="feedbackPrompt" rows="2">${esc(r.feedbackPrompt || '')}</textarea></label>
        </div>
        <div class="row">
          <label class="f"><span>Email their private feedback to</span><input type="text" name="feedbackNotifyTo" value="${esc(r.feedbackNotifyTo || '')}" placeholder="Blank = the end-of-day report address"></label>
          <div class="f"><span class="f-label">In the Queue</span>${chk('reviewOnComplete', 'Tick "Ask for a review" by default', r.reviewOnComplete !== false)}</div>
        </div>
        <div class="row">
          ${['google', 'tripadvisor', 'yelp', 'facebook'].map((k) => `<label class="f"><span>${{ google: 'Google', tripadvisor: 'Tripadvisor', yelp: 'Yelp', facebook: 'Facebook' }[k]} review link</span><input type="text" name="rl_${k}" value="${esc(r.reviewLinks?.[k] || '')}" placeholder="https://..."></label>`).join('')}
        </div>
        <p class="muted small" style="margin-top:-6px">Leave a link empty to hide that site. Google's link: search your business on Google Maps &rarr; Reviews &rarr; "Get more reviews" / Share.</p>
        <label class="f"><span>Text above the review buttons (when buttons go straight in the email)</span><input type="text" name="reviewAsk" value="${esc(r.reviewAsk)}"></label>
        <div class="row">
          <label class="f"><span>"Book another room" link</span><input type="text" name="bookUrl" value="${esc(r.bookUrl)}"></label>
          <label class="f"><span>Sign-off</span><input type="text" name="closing" value="${esc(r.closing)}"></label>
        </div>
        <h3>Game master tips</h3>
        ${chk('showGmTips', 'Include tips in the results email and on the game page', r.showGmTips)}
        <p class="small muted">Each game master can write their own (Setup &rarr; Lists &rarr; Tips). When their game master hasn't, the standard tips below are used.</p>
        <div class="row">
          <label class="f"><span>Heading for a game master's tips ({gm} = their name)</span><input type="text" name="gmTipsHeading" value="${esc(r.gmTipsHeading)}"></label>
          <label class="f"><span>Heading for the standard tips</span><input type="text" name="defaultTipsHeading" value="${esc(r.defaultTipsHeading)}"></label>
        </div>
        <label class="f"><span>Standard tips</span><textarea name="defaultTips" rows="3" maxlength="1200">${esc(r.defaultTips)}</textarea></label>
        <h3>"Your game master" card</h3>
        ${chk('showGmCard', 'Show the game master\'s card (photo, bio, fun facts) in the results email and on the game page', r.showGmCard !== false)}
        ${chk('showTipLinks', 'Show their Venmo / Cash App / PayPal buttons and a scan-to-tip QR code', r.showTipLinks !== false)}
        <div class="row">
          <label class="f"><span>Card heading</span><input type="text" name="gmCardHeading" value="${esc(r.gmCardHeading || 'Your game master')}"></label>
          <label class="f"><span>Tip heading ({gm} = their name)</span><input type="text" name="tipHeading" value="${esc(r.tipHeading || 'Had fun? Leave {gm} a tip')}"></label>
        </div>
        <p class="small muted">Each game master fills in their card on their own private page (Game masters &amp; lists &rarr; Profile &rarr; copy their link).</p>
        <button type="submit">Save results email</button>
      </form>

      <div class="panel">
        <h2>Google Photos</h2>
        ${g.connected
          ? `<div class="notice info small"><b>Connected</b>${g.accountEmail ? ` as ${esc(g.accountEmail)}` : ''}${g.connectedAt ? ` since ${fmtStamp(g.connectedAt)}` : ''}. Staff can use "Add from Google Photos" on any game.</div>`
          : '<p class="small">Connect the Google account your phones back up to, then staff can pick photos from it on any game page.</p>'}
        <details ${g.clientId ? '' : 'open'}><summary class="small"><b>One-time setup in Google Cloud (about 10 minutes)</b></summary>
          <ol class="small" style="line-height:1.6">
            <li>Go to <a href="https://console.cloud.google.com/" target="_blank" rel="noopener">console.cloud.google.com</a>, signed in as the Google account with your photos, and create a project (e.g. "Escape Room Waivers").</li>
            <li><b>APIs &amp; Services &rarr; Library</b>: search for <b>Photos Picker API</b> and enable it.</li>
            <li><b>Google Auth Platform</b> (OAuth consent screen): app name "Escape Room Waivers", your email as support/contact. Audience: <b>Internal</b> if you use Google Workspace, otherwise <b>External</b>.</li>
            <li>If External: under <b>Audience</b> click <b>Publish app</b> ("In production"). In "Testing", Google disconnects it every 7 days. You'll see an "unverified app" screen when connecting; click <i>Advanced &rarr; Go to (your app name)</i>.</li>
            <li><b>Clients &rarr; Create client &rarr; Web application</b>. Under <b>Authorized redirect URIs</b> add exactly:<span class="code">${esc(g.redirectUri)}</span>
              ${/sslip\.io|localhost/.test(g.redirectUri) ? '<span class="small muted">When you switch to your own domain, add the new address here too.</span>' : ''}</li>
            <li>Copy the <b>Client ID</b> and <b>Client secret</b> below, save, then click <b>Connect Google Photos</b>.</li>
          </ol>
        </details>
        <form data-form="google" autocomplete="off">
          <div class="row">
            <label class="f"><span>Client ID</span><input type="text" name="clientId" value="${esc(g.clientId)}" placeholder="....apps.googleusercontent.com"></label>
            <label class="f"><span>Client secret</span><input type="password" name="clientSecret" autocomplete="new-password" placeholder="${g.secretSet ? 'Saved. Leave blank to keep it.' : 'GOCSPX-...'}"></label>
          </div>
          <div class="actions">
            <button type="submit" class="btn-light">Save</button>
            ${g.clientId && g.secretSet ? `<button type="button" data-act="googleConnect">${g.connected ? 'Reconnect' : 'Connect Google Photos'}</button>` : ''}
            ${g.connected ? '<button type="button" class="btn-danger" data-act="googleDisconnect">Disconnect</button>' : ''}
          </div>
        </form>
      </div>`,
    changes: {
      belowThreshold: (el) => { document.getElementById('gating-note').hidden = el.value === 'feedback_link'; },
    },
    forms: {
      async overlay(f) {
        const v = formData(f);
        await PUT('/settings', {
          overlay: {
            style: v.style, barColor: v.barColor, textColor: v.textColor, accentColor: v.accentColor,
            borderWidth: v.borderWidth, barHeight: v.barHeight, showLogo: v.showLogo, showTeam: v.showTeam, showRoom: v.showRoom,
            showDate: v.showDate, showResult: v.showResult, escapedText: v.escapedText, failedText: v.failedText,
            frameText: v.frameText, defaultBorder: v.defaultBorder, fit: v.fit, fill: v.fill,
          },
        });
        toast('Border saved');
        document.getElementById('overlay-preview').src = previewUrl(false);
      },
      async results(f) {
        const v = formData(f);
        await PUT('/settings', {
          results: {
            autoSendOnComplete: v.autoSendOnComplete, subject: v.subject, escapedMessage: v.escapedMessage, failedMessage: v.failedMessage,
            reviewAsk: v.reviewAsk, closing: v.closing, bookUrl: v.bookUrl,
            reviewLinks: { google: v.rl_google, tripadvisor: v.rl_tripadvisor, yelp: v.rl_yelp, facebook: v.rl_facebook },
            reviewMode: v.reviewMode, ratingQuestion: v.ratingQuestion, reviewThreshold: v.reviewThreshold, belowThreshold: v.belowThreshold,
            reviewPrompt: v.reviewPrompt, feedbackPrompt: v.feedbackPrompt, feedbackNotifyTo: v.feedbackNotifyTo, reviewOnComplete: v.reviewOnComplete,
            showGmTips: v.showGmTips, gmTipsHeading: v.gmTipsHeading, defaultTipsHeading: v.defaultTipsHeading, defaultTips: v.defaultTips,
            showGmCard: v.showGmCard, showTipLinks: v.showTipLinks, gmCardHeading: v.gmCardHeading, tipHeading: v.tipHeading,
          },
        });
        toast('Results email saved');
      },
      async google(f) {
        const v = formData(f);
        await PUT('/google/credentials', { clientId: v.clientId, clientSecret: v.clientSecret });
        toast('Saved');
        reload();
      },
    },
    actions: {
      preview(d) { document.getElementById('overlay-preview').src = previewUrl(d.failed === '1'); },
      async frame() {
        const file = await pickFile('image/png');
        if (!file) return;
        await POST('/settings/overlay-frame', { dataUrl: await readImage(file, 1800) });
        toast('Frame uploaded');
        reload();
      },
      roomFrame(dd) {
        const room = rooms.find((x) => String(x.id) === dd.id);
        const own = roomLook(room) || {};
        const look = { ...o, ...own };
        const preview = () => `/api/admin/overlay-preview?room=${room.id}&t=${Date.now()}`;
        const body = () => `
          <h2>${esc(room.name)}: photo frame</h2>
          <form>
            <label class="check"><input type="checkbox" name="custom" ${roomLook(room) ? 'checked' : ''}> Give ${esc(room.name)} its own look</label>
            <div class="room-frame-fields">
              <label class="f"><span>Style</span><select name="style">${opt('banner', 'Border + banner with logo, team name and result', look.style)}${opt('frame', 'A frame image (PNG with a see-through middle)', look.style)}${opt('none', 'No border', look.style)}</select></label>
              <div>${['barColor', 'textColor', 'accentColor'].map((k, i) => `<label class="inline small" style="margin:4px 14px 4px 0"><input type="color" name="${k}" value="${esc(look[k])}"> ${['Border/banner', 'Text', 'Result badge'][i]}</label>`).join('')}</div>
              <div class="f-label" style="margin-top:10px">Frame image</div>
              <div class="inline">${own.frameImage ? `<img src="/${esc(own.frameImage)}" alt="" class="frame-thumb">` : '<span class="muted small">None for this room</span>'}
                <button type="button" class="btn-light btn-sm" data-mact="upload">Upload frame PNG</button>
                ${own.frameImage ? '<button type="button" class="btn-light btn-sm" data-mact="rmUpload">Remove</button>' : ''}</div>
              <label class="check small"><input type="checkbox" name="frameText" ${look.frameText ? 'checked' : ''}> Write the team name and result on the frame too</label>
            </div>
            <img class="overlay-preview" id="room-frame-preview" src="${preview()}" alt="Preview" style="margin-top:12px">
            <div class="modal-actions"><button type="button" class="btn-light" data-mact="close">Close</button><button type="submit">Save</button></div>
          </form>`;
        const save = async (f) => {
          const d = formData(f);
          await PUT(`/rooms/${room.id}/overlay`, d.custom ? { custom: true, style: d.style, barColor: d.barColor, textColor: d.textColor, accentColor: d.accentColor, frameText: d.frameText } : { custom: false });
        };
        modal(body(), {
          async submit(f) {
            await save(f);
            document.getElementById('room-frame-preview').src = preview();
            toast('Saved');
          },
          async upload() {
            const file = await pickFile('image/png');
            if (!file) return;
            await POST(`/rooms/${room.id}/overlay-frame`, { dataUrl: await readImage(file, 2400) });
            toast('Frame uploaded');
            reload();
          },
          async rmUpload() { await POST(`/rooms/${room.id}/overlay-frame`, { remove: true }); reload(); },
        });
        document.getElementById('modal').addEventListener('close', () => reload(), { once: true });
      },
      async rmFrame() { await POST('/settings/overlay-frame', { remove: true }); reload(); },
      googleConnect() { window.location.href = '/api/admin/google/connect'; },
      async googleDisconnect() {
        if (!(await confirmBox('Disconnect Google Photos? Photos already added stay.', 'Disconnect'))) return;
        await POST('/google/disconnect');
        reload();
      },
    },
  };
}

// ---------- leaderboard ----------

async function leaderboardPage() {
  const { settings: s } = await GET('/settings');
  const l = s.leaderboard;
  const base = ctx.me.baseUrl;
  const chk = (name, label, on) => `<label class="check"><input type="checkbox" name="${name}" ${on ? 'checked' : ''}> ${label}</label>`;
  return {
    html: `
      <div class="grid2">
        <form class="panel" data-form="save">
          <h2>Leaderboard</h2>
          ${chk('enabled', 'Show the public leaderboard', l.enabled)}
          <div class="row">
            <label class="f"><span>Title</span><input type="text" name="title" value="${esc(l.title)}"></label>
            <label class="f"><span>Opens on</span><select name="defaultPeriod">${opt('week', 'This week', l.defaultPeriod)}${opt('month', 'This month', l.defaultPeriod)}${opt('year', 'This year', l.defaultPeriod)}${opt('all', 'All time', l.defaultPeriod)}</select></label>
          </div>
          <div class="row">
            <label class="f"><span>Teams per room</span><input type="number" name="topCount" min="3" max="25" value="${l.topCount}"></label>
            <label class="f"><span>Seconds added per clue (0 = time only)</span><input type="number" name="cluePenaltySeconds" min="0" max="600" value="${l.cluePenaltySeconds}"></label>
          </div>
          ${chk('showPhotos', 'Show team photos (never for a team where someone asked not to be posted on social media)', l.showPhotos)}
          ${chk('showRecent', 'Show "Recent escapes"', l.showRecent)}
          <h3>Achievements</h3>
          ${chk('achievements', 'Give players achievements and points (shown after check-in, in the results email and on customer pages)', l.achievements)}
          <label class="f"><span>"Speed Demon" for escaping in under (minutes)</span><input type="number" name="speedMinutes" min="1" max="120" value="${Math.round(l.speedSeconds / 60)}"></label>
          <h3>Lobby TV</h3>
          <label class="f"><span>Seconds per room</span><input type="number" name="tvSeconds" min="5" max="120" value="${l.tvSeconds}"></label>
          <button type="submit">Save</button>
        </form>
        <div>
          <div class="panel">
            <h2>Links</h2>
            <div class="f-label">Public leaderboard</div><span class="code">${esc(base)}/leaderboard</span>
            <div class="actions" style="margin-bottom:14px"><a class="btn btn-light btn-sm" href="/leaderboard" target="_blank" rel="noopener">Open</a><button class="btn-light btn-sm" data-act="copy" data-url="${esc(base)}/leaderboard">Copy</button></div>
            <div class="f-label">Lobby TV (full screen, rotates rooms, waiver QR code)</div><span class="code">${esc(base)}/leaderboard?tv=1</span>
            <div class="actions"><a class="btn btn-light btn-sm" href="/leaderboard?tv=1" target="_blank" rel="noopener">Open</a><button class="btn-light btn-sm" data-act="copy" data-url="${esc(base)}/leaderboard?tv=1">Copy</button></div>
            <p class="small muted" style="margin-top:12px">On the lobby TV, open the TV link in a browser and press F11 (full screen). It refreshes on its own.</p>
          </div>
          <div class="panel">
            <h2>How ranking works</h2>
            <p class="small">Completed games that escaped, fastest first${l.cluePenaltySeconds ? `, with ${l.cluePenaltySeconds} seconds added per clue` : ''}. Hide a game (e.g. a staff test run) from its game page.
              Each completed game also gets a shareable page with its photos, time and rank, linked from the results email.</p>
          </div>
        </div>
      </div>`,
    forms: {
      async save(f) {
        const v = formData(f);
        await PUT('/settings', {
          leaderboard: {
            enabled: v.enabled, title: v.title, defaultPeriod: v.defaultPeriod, topCount: v.topCount, cluePenaltySeconds: v.cluePenaltySeconds,
            showPhotos: v.showPhotos, showRecent: v.showRecent, achievements: v.achievements, speedSeconds: Number(v.speedMinutes) * 60, tvSeconds: v.tvSeconds,
          },
        });
        toast('Leaderboard saved');
        reload();
      },
    },
    actions: {
      async copy(d) { await navigator.clipboard.writeText(d.url); toast('Copied'); },
    },
  };
}

// ---------- import customers ----------

function readText(file, encoding) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error("Couldn't read that file."));
    r.readAsText(file, encoding);
  });
}

async function importPage() {
  const info = await GET('/import');
  let csv = '', fileName = '', preview = null;
  const n = (x) => Number(x || 0).toLocaleString();

  const drawPreview = () => {
    const p = preview;
    const box = document.getElementById('import-preview');
    if (!p) { box.innerHTML = ''; return; }
    const samples = (i) => p.sample.map((r) => r[i]).filter(Boolean).slice(0, 2).map((v) => esc(v.length > 30 ? `${v.slice(0, 30)}...` : v)).join(', ');
    const hasEmail = p.mapping.includes('email');
    const hasName = p.mapping.some((t) => ['first_name', 'last_name', 'full_name'].includes(t));
    box.innerHTML = `
      <div class="panel">
        <h2>2. Check the columns <span class="muted small" style="font-weight:400">${esc(fileName)}</span></h2>
        <div class="stats">
          <div class="stat"><b>${n(p.stats.rows)}</b>rows in the file</div>
          <div class="stat"><b>${n(p.stats.withEmail)}</b>with an email</div>
          <div class="stat"><b>${n(p.stats.existing)}</b>already here (will be merged)</div>
          ${p.stats.withoutEmail ? `<div class="stat"><b>${n(p.stats.withoutEmail)}</b>without an email</div>` : ''}
          ${p.stats.dupInFile ? `<div class="stat"><b>${n(p.stats.dupInFile)}</b>repeated in the file</div>` : ''}
          ${p.stats.withHistory ? `<div class="stat"><b>${n(p.stats.withHistory)}</b>with past game history (${n(p.stats.pastGames)} games)</div>` : ''}
        </div>
        ${p.mapping.some((t) => t.startsWith('room:')) ? '<p class="small muted">Room columns: anyone with an entry played that room. When their totals show they escaped every game (or none), each room is marked escaped (or not) so it counts toward achievements like "Escaped The Vault".</p>' : ''}
        ${!hasEmail || !hasName ? '<div class="notice warn small">Match one column to <b>Email</b> and the name column(s) before importing.</div>' : ''}
        <div class="table-wrap"><table>
          <thead><tr><th>Column in the file</th><th>Examples</th><th>Goes into</th></tr></thead>
          <tbody>${p.headers.map((h, i) => `
            <tr><td><b>${esc(h)}</b></td><td class="small muted">${samples(i)}</td>
              <td><select data-change="mapCol" data-i="${i}">${Object.entries(p.targets).map(([k, l]) => opt(k, l, p.mapping[i])).join('')}</select></td></tr>`).join('')}
          </tbody></table></div>
        <label class="check" style="margin-top:12px"><input type="checkbox" id="import-noemail"> Also import people without an email address
          <span class="muted small">(they can't use returning check-in, so usually leave this off)</span></label>
        <p class="small muted">People already in the system (same email and name) are merged: only empty details are filled in, nothing they typed on a waiver is overwritten.
          Imported people can use "I've been here before" check-in right away. Running the same file again doesn't create duplicates.</p>
        <button data-act="runImport" ${hasEmail && hasName ? '' : 'disabled'}>Import ${n(p.stats.withEmail)} customers</button>
      </div>`;
  };

  return {
    html: `
      <div class="grid2">
        <div class="panel">
          <h2>1. Choose the file</h2>
          <p class="small">A <b>CSV</b> file with a header row. From Escape Games Global: <b>Data &rarr; Export Users</b>, enter your email, and download the file from the email they send.
            If you open it in Excel first, save it as <i>CSV UTF-8</i>.</p>
          <button data-act="pick">Choose CSV file...</button>
          <div id="import-status" class="small" style="margin-top:10px"></div>
        </div>
        <div class="panel">
          <h2>Imported so far</h2>
          ${info.sources.length ? info.sources.map((s) => `<p class="small"><b>${n(s.n)}</b> customers from <span class="tag">${esc(s.source)}</span> (last change ${fmtStamp(s.at)})</p>`).join('') : '<p class="muted small">Nothing imported yet.</p>'}
        </div>
      </div>
      <div id="import-preview"></div>
      <div id="import-result"></div>`,
    actions: {
      async pick() {
        const file = await pickFile('.csv,text/csv,text/plain');
        if (!file) return;
        const status = document.getElementById('import-status');
        status.textContent = 'Reading...';
        let text = await readText(file, 'utf-8');
        // Excel's plain "CSV" is Windows-1252; re-read it so accented names come through.
        if (text.includes('�')) text = await readText(file, 'windows-1252');
        csv = text;
        fileName = file.name;
        preview = await POST('/import/preview', { csv });
        status.textContent = `${file.name} (${(file.size / 1024 / 1024).toFixed(1)} MB)`;
        document.getElementById('import-result').innerHTML = '';
        drawPreview();
      },
      async runImport(_, btn) {
        btn.disabled = true;
        btn.textContent = 'Importing...';
        try {
          const r = await POST('/import/run', { csv, mapping: preview.mapping, includeNoEmail: document.getElementById('import-noemail').checked });
          document.getElementById('import-preview').innerHTML = '';
          document.getElementById('import-result').innerHTML = `
            <div class="notice info"><b>Import finished.</b> ${n(r.created)} new customers, ${n(r.updated)} existing ones updated, ${n(r.unchanged)} already up to date.
            ${r.withHistory ? `${n(r.withHistory)} with past game history.` : ''}
            ${r.skippedNoEmail ? `${n(r.skippedNoEmail)} skipped (no email).` : ''} ${r.skippedNoName ? `${n(r.skippedNoName)} skipped (no name).` : ''}
            <a href="#/customers">See customers &rarr;</a></div>`;
          toast('Import finished');
        } catch (err) {
          btn.disabled = false;
          btn.textContent = 'Import';
          throw err;
        }
      },
    },
    changes: {
      async mapCol(el) {
        preview.mapping[Number(el.dataset.i)] = el.value;
        preview = await POST('/import/preview', { csv, mapping: preview.mapping });
        drawPreview();
      },
    },
  };
}

// ---------- lists ----------

async function listsPage() {
  const [gms, refs] = await Promise.all([GET('/gamemasters'), GET('/referrals')]);
  const list = (key, title, rows, hint) => `
    <div class="panel">
      <h2>${title}</h2>
      <p class="muted small">${hint}</p>
      ${rows.map((r) => `
        <div class="inline" style="margin-bottom:6px" data-row="${key}-${r.id}">
          <input type="text" value="${esc(r.name)}" style="flex:1">
          <label class="check small"><input type="checkbox" ${r.active ? 'checked' : ''}> Active</label>
          <button class="btn-light btn-sm" data-act="save" data-kind="${key}" data-id="${r.id}">Save</button>
          ${key === 'gamemasters' ? `<button class="btn-light btn-sm" data-act="tips" data-id="${r.id}">Profile${r.tips || r.bio || r.photo || r.venmo || r.cashapp || r.paypal ? ' &#10003;' : ''}</button>` : ''}
        </div>`).join('') || '<p class="muted">None yet.</p>'}
      <form class="inline" data-form="add" data-kind="${key}" style="margin-top:10px">
        <input type="text" name="name" placeholder="Add..." required style="flex:1"><button type="submit">Add</button>
      </form>
    </div>`;
  return {
    html: `<div class="grid2">
      ${list('gamemasters', 'Game masters', gms, 'Shown in the queue and on games. "Tips" is each game master\'s own note for their teams, in the results email and on the game page.')}
      ${list('referrals', 'How did you hear about us?', refs, 'Choices for the referral question on the waiver.')}
    </div>`,
    actions: {
      async save(d) {
        const row = document.querySelector(`[data-row="${d.kind}-${d.id}"]`);
        await PUT(`/${d.kind}/${d.id}`, { name: row.querySelector('input[type=text]').value, active: row.querySelector('input[type=checkbox]').checked });
        toast('Saved');
        reload();
      },
      tips(d) {
        const gm = gms.find((x) => String(x.id) === d.id);
        modal(`
          <h2>${esc(gm.name)}'s profile</h2>
          <p class="small muted">Their photo, bio and fun facts are best filled in by ${esc(gm.name)} on their own private page (button below), which has a live preview of their card.</p>
          <form>
            <label class="f"><span>Note for their teams</span><textarea name="tips" rows="5" maxlength="1200" style="width:100%">${esc(gm.tips || '')}</textarea>
              <small class="muted">Leave empty to use the standard tips (Photos &amp; results).</small></label>
            <div class="row">
              <label class="f"><span>Venmo</span><input type="text" name="venmo" value="${esc(gm.venmo || '')}" placeholder="@Their-Name"></label>
              <label class="f"><span>Cash App</span><input type="text" name="cashapp" value="${esc(gm.cashapp || '')}" placeholder="$theirname"></label>
              <label class="f"><span>PayPal.me</span><input type="text" name="paypal" value="${esc(gm.paypal || '')}" placeholder="theirname"></label>
            </div>
            ${gm.tip_token ? `<p class="small"><a href="/tip/${esc(gm.tip_token)}" target="_blank" rel="noopener">Open ${esc(gm.name)}'s tip page</a> (print it as a sign for the room)</p>` : ''}
            <div class="modal-actions" style="justify-content:space-between">
              <span class="inline"><button type="button" class="btn-light btn-sm" data-mact="open">Edit full profile</button><button type="button" class="btn-light btn-sm" data-mact="link">Copy ${esc(gm.name)}'s private link</button>
                <button type="button" class="link small" data-mact="newLink">new link</button></span>
              <span class="inline"><button type="button" class="btn-light" data-mact="close">Cancel</button><button type="submit">Save</button></span>
            </div>
            <p class="small muted" id="gm-link-note"></p>
          </form>`, {
          async submit(f, close) {
            await PUT(`/gamemasters/${gm.id}/tips`, { tips: f.tips.value, venmo: f.venmo.value, cashapp: f.cashapp.value, paypal: f.paypal.value });
            close();
            toast('Saved');
            reload();
          },
          async open() {
            const win = window.open('about:blank', '_blank');
            const { url } = await POST(`/gamemasters/${gm.id}/link`);
            if (win) win.location.href = url; else location.href = url;
          },
          async link() {
            const { url } = await POST(`/gamemasters/${gm.id}/link`);
            await navigator.clipboard.writeText(url).catch(() => {});
            document.getElementById('gm-link-note').innerHTML = `Copied. Send it to ${esc(gm.name)} so they can write their own tips (no login needed):<br><span class="code">${esc(url)}</span>`;
          },
          async newLink() {
            if (!(await confirmBox(`Make a new link for ${gm.name}? Their old link stops working.`, 'Make new link'))) return;
            const { url } = await POST(`/gamemasters/${gm.id}/link`, { regenerate: true });
            await navigator.clipboard.writeText(url).catch(() => {});
            toast('New link copied');
          },
        });
      },
    },
    forms: {
      async add(f) {
        await POST(`/${f.dataset.kind}`, { name: f.name.value });
        reload();
      },
    },
  };
}

// ---------- links & QR ----------

async function linksPage() {
  const base = ctx.me.baseUrl;
  const links = [
    ['In-store / kiosk', `${base}/`, 'For the tablet at the front desk and the QR code in your lobby. Guests choose their room, then a time today.', 'kiosk'],
    ['Live: games right now', `${base}/live`, 'For the lobby tablet or a sign by the door. Opens on the games starting around now, so guests just tap theirs.', 'live'],
    ['Sign ahead (choose date)', `${base}/date`, 'For confirmation emails and texts. Guests choose their date, room and time.', 'ahead'],
    ['Waiver only', `${base}/?justSign=true`, 'Skips room and time. Put these waivers into a game from Signed waivers.'],
  ];
  const isLocal = /localhost|127\.0\.0\.1/.test(base);
  return {
    html: `
      ${isLocal ? '<div class="notice warn">These links point at this computer (localhost). Once the system is hosted online, set BASE_URL to the real address and they will update.</div>' : ''}
      <div class="grid2">
        ${links.map(([title, url, hint, flyer]) => `
          <div class="panel qr-card">
            <h2>${title}</h2>
            <img src="/api/admin/qr.svg?text=${encodeURIComponent(url)}" alt="QR code for ${esc(url)}">
            <span class="code">${esc(url)}</span>
            <p class="muted small">${hint}</p>
            <div class="actions" style="justify-content:center">
              <button class="btn-light btn-sm" data-act="copy" data-url="${esc(url)}">Copy link</button>
              <a class="btn btn-light btn-sm" href="${esc(url)}" target="_blank" rel="noopener">Open</a>
              ${flyer ? `<a class="btn btn-sm" href="#/setup/flyer?link=${flyer}">QR flyer</a>` : ''}
            </div>
          </div>`).join('')}
      </div>
      <div class="panel">
        <h2>Linking to a specific game</h2>
        <p class="small">Add <span class="code" style="display:inline">?room=ROOM_ID&amp;date=YYYY-MM-DD&amp;time=HH:MM</span> to the kiosk link to skip straight past room and time. Booking sync (next phase) will use this to send each group their own link.</p>
      </div>`,
    actions: {
      async copy(d) {
        await navigator.clipboard.writeText(d.url);
        toast('Link copied');
      },
    },
  };
}

// ---------- wording: every guest-facing line ----------

async function wordingPage() {
  const { groups, values } = await GET('/wording');
  const OPEN = { waiver: ['/', 'Open the waiver page'], board: ['/leaderboard', 'Open the leaderboard'] };
  const field = (it) => {
    const v = values[it.key] ?? it.default;
    const changed = v !== it.default;
    const input = it.long || it.default.length > 90
      ? `<textarea name="t:${esc(it.key)}" rows="2" maxlength="600">${esc(v)}</textarea>`
      : `<input type="text" name="t:${esc(it.key)}" value="${esc(v)}" maxlength="600">`;
    return `<div class="w-line ${changed ? 'changed' : ''}" data-key="${esc(it.key)}" data-default="${esc(it.default)}" data-search="${esc(`${it.label} ${v} ${it.default}`.toLowerCase())}">
      <div class="w-label">${esc(it.label)}
        ${it.vars ? `<span class="w-vars">${it.vars.split(' ').map((x) => `<code>${esc(x)}</code>`).join('')}</span>` : ''}
        <button type="button" class="w-reset" data-act="resetLine" data-key="${esc(it.key)}">Reset</button></div>
      ${input}
      ${it.hint ? `<small class="muted">${esc(it.hint)}</small>` : ''}
    </div>`;
  };
  const edited = (g) => g.items.filter((it) => (values[it.key] ?? it.default) !== it.default).length;
  return {
    html: `
      <p class="muted">Every line guests read, in your own words. Blank a line or press Reset to go back to the default.
        Words in braces, like <code>{name}</code>, are filled in for each guest.</p>
      <div class="w-tools">
        <input type="search" class="w-search" placeholder="Find a line..." aria-label="Find a line">
        <div class="w-jump">${groups.map((g) => `<a href="#/setup/wording" data-act="jump" data-id="${esc(g.id)}">${esc(g.title)}${edited(g) ? ` <span class="w-count">${edited(g)}</span>` : ''}</a>`).join('')}</div>
      </div>
      <form data-form="save" class="w-form" autocomplete="off">
        ${groups.map((g) => `
          <section class="panel w-group" id="w-${esc(g.id)}">
            <div class="w-head"><div><h2>${esc(g.title)}</h2><p class="muted small">${esc(g.where)}</p></div>
              ${OPEN[g.id] ? `<a class="btn btn-light btn-sm" href="${OPEN[g.id][0]}" target="_blank" rel="noopener">${OPEN[g.id][1]}</a>` : ''}</div>
            ${g.note ? `<p class="notice info small">${esc(g.note)}</p>` : ''}
            <div class="w-lines">${g.items.map(field).join('')}</div>
          </section>`).join('')}
        <p class="muted center w-none" hidden>No lines match.</p>
        <div class="brand-save"><button type="submit">Save wording</button></div>
      </form>`,
    after() {
      const f = document.querySelector('.w-form');
      f.addEventListener('input', (e) => {
        const line = e.target.closest('.w-line');
        if (line) line.classList.toggle('changed', e.target.value.trim() !== line.dataset.default);
      });
      document.querySelector('.w-search').addEventListener('input', (e) => {
        const q = e.target.value.trim().toLowerCase();
        f.querySelectorAll('.w-line').forEach((l) => { l.hidden = Boolean(q) && !l.dataset.search.includes(q); });
        f.querySelectorAll('.w-group').forEach((g) => { g.hidden = ![...g.querySelectorAll('.w-line')].some((l) => !l.hidden); });
        f.querySelector('.w-none').hidden = [...f.querySelectorAll('.w-group')].some((g) => !g.hidden);
      });
    },
    forms: {
      async save(f) {
        const text = {};
        for (const el of f.elements) if (el.name?.startsWith('t:')) text[el.name.slice(2)] = el.value;
        await PUT('/settings', { text });
        toast('Wording saved. Guests see it right away.');
        reload();
      },
    },
    actions: {
      resetLine(d) {
        const line = document.querySelector(`.w-line[data-key="${CSS.escape(d.key)}"]`);
        const el = line.querySelector('input, textarea');
        el.value = line.dataset.default;
        line.classList.remove('changed');
        el.focus();
      },
      jump(d) {
        document.getElementById(`w-${d.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      },
    },
  };
}

// ---------- the printable QR flyer ----------

const lum = (hex) => {
  const n = parseInt(String(hex).slice(1), 16);
  const lin = (c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
};
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

// What step 2 says by default for each kind of link; it follows the link until someone edits it.
const FLYER_LINKS = [
  ['kiosk', 'For today', 'Pick your room & time'],
  ['live', 'Live: games right now', 'Tap your game'],
  ['ahead', 'Sign ahead', 'Pick your room & time'],
];
const flyerStep = (link) => FLYER_LINKS.find(([k]) => k === link)?.[2];

async function flyerPage(_, q) {
  const { settings: s } = await GET('/settings');
  const c = s.colors;
  const fl = { ...s.flyer };
  // From Setup → Links: start on that link (kept when the flyer is saved).
  const asked = q?.get('link');
  if (flyerStep(asked) && asked !== fl.link) {
    if (fl.step2 === flyerStep(fl.link)) fl.step2 = flyerStep(asked);
    fl.link = asked;
  }
  // What a blank colour means: follow the page colours.
  const auto = { accent: () => c.button, headerBg: () => c.bar, headerText: (f) => textOn(f.elements.headerBg.value) };
  const colorField = (name, label, value, hint = '') => `<label class="color-field"><input type="color" name="${name}" value="${esc(value)}"><span>${label}${hint ? `<small class="muted">${hint}</small>` : ''}</span></label>`;
  const check = (name, label, on) => `<label class="check"><input type="checkbox" name="${name}" ${on ? 'checked' : ''}> ${label}</label>`;
  const headerBg = fl.headerBg || c.bar;
  const PRESETS = {
    light: { background: '#ffffff', text: '#1d1d1f', qrDark: '#111111', qrLight: '#ffffff', accent: c.button, headerBg: c.bar },
    dark: { background: '#121216', text: '#f4f4f6', qrDark: '#111111', qrLight: '#ffffff', accent: c.button, headerBg: '#1f1f26' },
    brand: { background: c.button, text: textOn(c.button), qrDark: '#111111', qrLight: '#ffffff', accent: textOn(c.button), headerBg: c.bar },
  };

  const read = (f) => {
    const d = formData(f);
    const nullIfAuto = (k) => (d[k].toLowerCase() === auto[k](f).toLowerCase() ? null : d[k]);
    return {
      link: d.link, headline: d.headline, lead: d.lead, showSteps: d.showSteps, step1: d.step1, step2: d.step2, step3: d.step3,
      footer: d.footer, showHeader: d.showHeader, showUrl: d.showUrl, font: d.font, paper: d.paper,
      background: d.background, text: d.text, qrDark: d.qrDark, qrLight: d.qrLight,
      accent: nullIfAuto('accent'), headerBg: nullIfAuto('headerBg'), headerText: nullIfAuto('headerText'),
    };
  };

  return {
    html: `
      <form class="brand-layout" data-form="save" autocomplete="off">
        <div class="brand-main">
          <section class="panel">
            <h2>Words</h2>
            <label class="f"><span>Headline</span><input type="text" name="headline" maxlength="80" value="${esc(fl.headline)}"></label>
            <label class="f"><span>Under the headline</span><input type="text" name="lead" maxlength="200" value="${esc(fl.lead)}"></label>
            <div class="f-label" style="margin-top:6px">Steps ${check('showSteps', 'Show the steps', fl.showSteps)}</div>
            <div class="row fl-steps">
              <label class="f"><span>1</span><input type="text" name="step1" maxlength="60" value="${esc(fl.step1)}"></label>
              <label class="f"><span>2</span><input type="text" name="step2" maxlength="60" value="${esc(fl.step2)}"></label>
              <label class="f"><span>3</span><input type="text" name="step3" maxlength="60" value="${esc(fl.step3)}"></label>
            </div>
            <label class="f"><span>Small print at the bottom <small class="muted">(optional)</small></span><input type="text" name="footer" maxlength="160" value="${esc(fl.footer)}" placeholder="Questions? Ask a game master."></label>
          </section>

          <section class="panel">
            <h2>The code</h2>
            <div class="seg-choice" role="radiogroup" aria-label="Where the code goes">
              ${FLYER_LINKS.map(([k, l]) => `<label class="${fl.link === k ? 'on' : ''}"><input type="radio" name="link" value="${k}" ${fl.link === k ? 'checked' : ''}> ${l}</label>`).join('')}
            </div>
            <p class="muted small" style="margin:8px 0 12px">"For today" asks for the room, then the time. "Live" opens on the games starting around now, so guests just tap theirs. Both suit a sign in your lobby. "Sign ahead" suits flyers that go home with people, or a window sign.</p>
            <div class="color-grid">
              ${colorField('qrDark', 'Code', fl.qrDark)}
              ${colorField('qrLight', 'Behind the code', fl.qrLight)}
            </div>
            <div class="notice warn small fl-qr-warn" style="margin:12px 0 0" hidden></div>
            <div style="margin-top:12px">${check('showUrl', 'Print the web address under the code', fl.showUrl)}</div>
          </section>

          <section class="panel">
            <h2>Colours &amp; style</h2>
            <div class="fl-presets"><span class="muted small">Start from</span>
              <button type="button" class="btn-light btn-sm" data-act="preset" data-p="light">Light</button>
              <button type="button" class="btn-light btn-sm" data-act="preset" data-p="dark">Dark</button>
              <button type="button" class="btn-light btn-sm" data-act="preset" data-p="brand">My button colour</button></div>
            <div class="color-grid">
              ${colorField('background', 'Background', fl.background)}
              ${colorField('text', 'Text', fl.text)}
              ${colorField('accent', 'Headline &amp; step numbers', fl.accent || c.button, 'starts as your button colour')}
              ${colorField('headerBg', 'Top band', headerBg, 'starts as your top-bar colour')}
              ${colorField('headerText', 'Top band text', fl.headerText || textOn(headerBg), 'when there is no logo')}
            </div>
            <div class="row" style="margin-top:14px">
              <label class="f"><span>Font</span><select name="font">${opt('modern', 'Modern (clean sans-serif)', fl.font)}${opt('classic', 'Classic (serif)', fl.font)}${opt('friendly', 'Friendly (rounded)', fl.font)}${opt('mono', 'Typewriter', fl.font)}</select></label>
              <label class="f"><span>Paper</span><select name="paper">${opt('letter', 'US Letter (8.5 × 11 in)', fl.paper)}${opt('a4', 'A4', fl.paper)}</select></label>
            </div>
            <div style="margin-top:4px">${check('showHeader', 'Top band with your logo or name', fl.showHeader)}</div>
            <p class="muted small">The logo comes from <a href="#/setup/brand">Personalization</a>. Printers can't reach the very edge of the paper, so a coloured background gets a thin white border.</p>
          </section>
          <div class="brand-save"><button type="submit">Save flyer</button> <button type="button" class="btn-light" data-act="print">Save &amp; print</button></div>
        </div>

        <aside class="brand-previews">
          <div class="preview-card">
            <div class="preview-label">Flyer</div>
            <div class="fl-frame-wrap"><iframe id="flyer-preview" class="fl-frame" title="Flyer preview" src="/admin/flyer?preview=1" tabindex="-1"></iframe></div>
          </div>
        </aside>
      </form>`,
    after() {
      const f = document.querySelector('.brand-layout');
      const frame = document.getElementById('flyer-preview');
      const wrap = frame.parentElement;
      const fit = () => {
        const [w, h] = f.elements.paper.value === 'a4' ? [794, 1123] : [816, 1056];
        const scale = wrap.clientWidth / w;
        Object.assign(frame.style, { width: `${w}px`, height: `${h}px`, transform: `scale(${scale})` });
        wrap.style.height = `${Math.round(h * scale)}px`;
      };
      const warn = () => {
        const dark = f.elements.qrDark.value, light = f.elements.qrLight.value;
        const box = f.querySelector('.fl-qr-warn');
        const msg = lum(dark) > lum(light) ? 'The code is lighter than its background. Many phone cameras can\'t read light-on-dark codes: make the code the darker colour.'
          : contrast(dark, light) < 4 ? 'These two colours are close together, so some phones may not read the code. Use a darker code or a lighter background.' : '';
        box.textContent = msg;
        box.hidden = !msg;
      };
      const send = () => {
        frame.contentWindow?.postMessage({ type: 'flyer', flyer: { ...read(f), accent: f.elements.accent.value, headerBg: f.elements.headerBg.value, headerText: f.elements.headerText.value } }, location.origin);
      };
      let timer;
      const update = () => { clearTimeout(timer); timer = setTimeout(send, 120); warn(); };
      const ready = (e) => { if (e.origin === location.origin && e.data?.type === 'flyer-ready') send(); };
      window.addEventListener('message', ready);
      onLeave(() => window.removeEventListener('message', ready));
      f.addEventListener('input', update);
      f.addEventListener('change', (e) => {
        if (e.target.name === 'link') {
          f.querySelectorAll('.seg-choice label').forEach((l) => l.classList.toggle('on', l.querySelector('input').checked));
          // Step 2 follows the link while it still says one of the defaults.
          if (FLYER_LINKS.some(([, , step]) => step === f.elements.step2.value)) f.elements.step2.value = flyerStep(e.target.value);
        }
        if (e.target.name === 'paper') fit();
        update();
      });
      fit();
      warn();
      const resize = new ResizeObserver(fit);
      resize.observe(wrap);
      onLeave(() => resize.disconnect());
    },
    forms: {
      async save(f) {
        await PUT('/settings', { flyer: read(f) });
        toast('Flyer saved');
      },
    },
    actions: {
      preset(d) {
        const f = document.querySelector('.brand-layout');
        for (const [k, v] of Object.entries(PRESETS[d.p])) f.elements[k].value = v;
        f.elements.headerText.value = textOn(f.elements.headerBg.value);
        f.dispatchEvent(new Event('input'));
      },
      async print() {
        const f = document.querySelector('.brand-layout');
        await PUT('/settings', { flyer: read(f) });
        window.open('/admin/flyer', '_blank', 'noopener');
      },
    },
  };
}

// ---------- logins (admins + staff) ----------

const ROLE_HELP = {
  admin: 'Everything, including setup, stats, marketing, imports and logins.',
  staff: 'Today, queue, games, photos, results emails, customers (no export) and signed waivers.',
};

async function adminsPage() {
  const [admins, gms] = await Promise.all([GET('/admins'), GET('/gamemasters')]);
  const activeGms = gms.filter((g) => g.active);
  const gmSelect = (sel) => `<select name="gamemaster_id"><option value="">Not linked</option>${activeGms.map((m) => opt(m.id, m.name, sel)).join('')}</select>`;
  const roleSelect = (sel) => `<select name="role">${opt('staff', 'Staff', sel)}${opt('admin', 'Admin', sel)}</select>`;
  return {
    html: `
      <div class="grid2 wide-left">
        <div class="panel">
          <h2>Logins</h2>
          <div class="table-wrap"><table><thead><tr><th>Username</th><th>Access</th><th>Game master</th><th>Last login</th><th></th></tr></thead><tbody>
            ${admins.map((a) => `<tr>
              <td><b>${esc(a.username)}</b> ${a.id === ctx.me.admin.id ? '<span class="tag brand">you</span>' : ''}${a.name ? `<br><span class="muted small">${esc(a.name)}</span>` : ''}</td>
              <td>${a.role === 'admin' ? '<span class="tag brand">Admin</span>' : '<span class="tag">Staff</span>'}</td>
              <td>${a.gamemaster_name ? esc(a.gamemaster_name) : '<span class="muted">&ndash;</span>'}</td>
              <td class="nowrap small">${a.last_login_at ? fmtStamp(a.last_login_at) : '<span class="muted">Never</span>'}</td>
              <td class="right nowrap"><button class="btn-light btn-sm" data-act="edit" data-id="${a.id}">Edit</button>
                <button class="btn-light btn-sm" data-act="password" data-id="${a.id}" data-user="${esc(a.username)}">Password</button>
                ${a.id === ctx.me.admin.id ? '' : `<button class="btn-danger btn-sm" data-act="delete" data-id="${a.id}" data-user="${esc(a.username)}">Delete</button>`}</td></tr>`).join('')}
          </tbody></table></div>
          <p class="muted small"><b>Admin:</b> ${ROLE_HELP.admin}<br><b>Staff:</b> ${ROLE_HELP.staff}</p>
          <p class="muted small">Link a login to a game master and their name is filled in for them in the queue. Each person changes their own password from the name at the top right.</p>
        </div>
        <form class="panel" data-form="add">
          <h2>Add a login</h2>
          <label class="f"><span>Username</span><input type="text" name="username" required autocomplete="off"></label>
          <label class="f"><span>Name</span><input type="text" name="name"></label>
          <label class="f"><span>Access</span>${roleSelect('staff')}</label>
          <label class="f"><span>Game master</span>${gmSelect(null)}</label>
          <label class="f"><span>Password (10+ characters)</span><input type="password" name="password" required minlength="10" autocomplete="new-password"><small class="muted">Give it to them in person; they can change it under their name at the top right.</small></label>
          <button type="submit">Add login</button>
        </form>
      </div>`,
    forms: {
      async add(f) {
        await POST('/admins', formData(f));
        toast('Login added');
        reload();
      },
    },
    actions: {
      edit(d) {
        const a = admins.find((x) => String(x.id) === d.id);
        const self = a.id === ctx.me.admin.id;
        modal(`<h2>Edit ${esc(a.username)}</h2><form>
          <label class="f"><span>Name</span><input type="text" name="name" value="${esc(a.name)}"></label>
          <label class="f"><span>Access</span>${self ? `<input type="text" value="Admin" disabled><small class="muted">You can't change your own access.</small>` : roleSelect(a.role)}</label>
          <label class="f"><span>Game master</span>${gmSelect(a.gamemaster_id)}</label>
          <div class="modal-actions"><button type="button" class="btn-light" data-mact="close">Cancel</button><button type="submit">Save</button></div></form>`, {
          async submit(f, close) {
            const body = formData(f);
            await PUT(`/admins/${a.id}`, body);
            close();
            if (body.role && body.role !== a.role) toast(`Saved. ${a.username} will need to log in again.`);
            else toast('Saved');
            if (self) { ctx.me = await GET('/me'); setAccountLabel(ctx.me.admin); }
            reload();
          },
        });
      },
      password(d) {
        modal(`<h2>New password for ${esc(d.user)}</h2><form>
          <label class="f"><span>Password (10+ characters)</span><input type="password" name="password" required minlength="10" autocomplete="new-password"></label>
          <p class="muted small">They'll be logged out everywhere and need to log in with the new password.</p>
          <div class="modal-actions"><button type="button" class="btn-light" data-mact="close">Cancel</button><button type="submit">Save</button></div></form>`, {
          async submit(f, close) {
            await PUT(`/admins/${d.id}/password`, { password: f.password.value });
            close();
            toast('Password changed');
          },
        });
      },
      async delete(d) {
        if (!(await confirmBox(`Delete the login "${d.user}"? They won't be able to log in any more.`, 'Delete'))) return;
        await DEL(`/admins/${d.id}`);
        reload();
      },
    },
  };
}

// ---------- social media (Instagram + Facebook Page) ----------

async function socialPage(q) {
  const d = await GET('/social');
  const s = d.settings;
  const params = q instanceof URLSearchParams ? q : new URLSearchParams();
  const error = params.get('error');
  const vars = '{team} {room} {time} {clues} {players} {tags} {roomtag} {business}';
  const connectedCard = `
    <div class="panel">
      <div class="head" style="margin-bottom:6px">
        <div><h2 style="margin:0">Connected</h2>
          <div class="muted small">Since ${fmtStamp(s.connectedAt)}</div></div>
        <button class="btn-light" data-act="disconnect">Disconnect</button>
      </div>
      <dl class="kv" style="margin-top:12px">
        <dt>Facebook Page</dt><dd><b>${esc(s.pageName)}</b></dd>
        <dt>Instagram</dt><dd>${s.igUsername ? `<b>@${esc(s.igUsername)}</b>` : '<span class="tag warn">not linked</span> <span class="muted small">Link your Instagram professional account to this Page in Instagram&rsquo;s settings (or Meta Business Suite), then connect again.</span>'}</dd>
      </dl>
    </div>
    <form class="panel" data-form="options">
      <h2>Posting</h2>
      <label class="check"><input type="checkbox" name="autoPost" ${s.autoPost ? 'checked' : ''}> <b>Post automatically</b> when a game is completed (if it has shared photos)</label>
      <p class="muted small" style="margin:0 0 10px 25px">Otherwise use "Post now" on the game page. Nothing is ever posted if someone in the group ticked "don&rsquo;t post me on social media".</p>
      <div class="row">
        <label class="check"><input type="checkbox" name="postInstagram" ${s.postInstagram ? 'checked' : ''} ${s.igUsername ? '' : 'disabled'}> Post to Instagram</label>
        <label class="check"><input type="checkbox" name="postFacebook" ${s.postFacebook ? 'checked' : ''}> Post to the Facebook Page</label>
      </div>
      <div class="row">
        <label class="check"><input type="checkbox" name="tagPlayers" ${s.tagPlayers ? 'checked' : ''}> Tag players who gave their Instagram handle</label>
        <label class="check"><input type="checkbox" name="onlyEscaped" ${s.onlyEscaped ? 'checked' : ''}> Only post escapes automatically</label>
      </div>
      <label class="f" style="max-width:220px;margin-top:8px"><span>Photos per post</span><input type="number" name="maxPhotos" min="1" max="10" value="${s.maxPhotos}"><small class="muted">More than one becomes a swipeable post.</small></label>
      <label class="f"><span>Caption when they escape</span><textarea name="captionEscaped" rows="4">${esc(s.captionEscaped)}</textarea></label>
      <label class="f"><span>Caption when they don&rsquo;t</span><textarea name="captionFailed" rows="4">${esc(s.captionFailed)}</textarea>
        <small class="muted">You can use ${vars}. {tags} becomes the players&rsquo; @handles on Instagram (Facebook can&rsquo;t tag people from an app, so it&rsquo;s left out there).</small></label>
      <button type="submit">Save</button>
    </form>`;

  const pickCard = d.pending.length > 1 ? `
    <div class="panel">
      <h2>Which Page?</h2>
      <p class="muted">Facebook gave access to more than one Page. Choose the one to post to (its linked Instagram account is used too).</p>
      ${d.pending.map((p) => `<div class="slot" style="grid-template-columns:1fr auto"><span><b>${esc(p.name)}</b>${p.igUsername ? ` <span class="muted small">Instagram @${esc(p.igUsername)}</span>` : ' <span class="muted small">no Instagram linked</span>'}</span>
        <button class="btn-sm" data-act="pickPage" data-id="${esc(p.id)}">Use this Page</button></div>`).join('')}
    </div>` : '';

  const setupCard = `
    <div class="grid2 wide-left">
      <div class="panel">
        <h2>Connect Instagram and Facebook</h2>
        <p class="muted">One-time setup (about 15 minutes). You need a Facebook Page, and an Instagram <b>professional</b> (Business or Creator) account linked to it.</p>
        <ol class="steps">
          <li>Go to <a href="https://developers.facebook.com/apps" target="_blank" rel="noopener">developers.facebook.com/apps</a> &rarr; <b>Create app</b>. Pick the use case for managing a Page / Instagram content (app type <b>Business</b>), and connect it to your business portfolio if asked.</li>
          <li>In the app, add <b>Facebook Login for Business</b>. Under its <b>Settings</b>, add this to <b>Valid OAuth Redirect URIs</b>:
            <span class="code">${esc(d.redirectUri)}</span><button type="button" class="btn-light btn-sm" data-act="copy" data-text="${esc(d.redirectUri)}">Copy</button></li>
          <li>Optional but recommended: in Facebook Login for Business &rarr; <b>Configurations</b>, create one (user access token) with these permissions, and paste its Configuration ID below:
            <span class="code">${esc(d.scopes.join(', '))}</span></li>
          <li>From <b>App settings &rarr; Basic</b>, copy the <b>App ID</b> and <b>App Secret</b> into the form, and save.</li>
          <li>Press <b>Connect with Facebook</b>, log in as someone who manages the Page, tick your Page and its Instagram account, and allow everything it asks for.</li>
        </ol>
        <p class="muted small">The app can stay in development mode: you&rsquo;re its admin and only post to your own accounts, so Meta doesn&rsquo;t need to review it.</p>
      </div>
      <form class="panel" data-form="credentials" autocomplete="off">
        <h2>Your Meta app</h2>
        <label class="f"><span>App ID</span><input type="text" name="appId" value="${esc(s.appId)}" inputmode="numeric"></label>
        <label class="f"><span>App Secret</span><input type="password" name="appSecret" placeholder="${s.secretSet ? 'Saved (leave blank to keep)' : ''}" autocomplete="new-password"></label>
        <label class="f"><span>Configuration ID <small class="muted">(optional)</small></span><input type="text" name="configId" value="${esc(s.configId)}" inputmode="numeric"></label>
        <div class="inline"><button type="submit" class="btn-light">Save</button>
          ${s.appId && s.secretSet ? '<a class="btn" href="/api/admin/social/connect">Connect with Facebook</a>' : '<span class="muted small">Save the App ID and Secret to connect.</span>'}</div>
      </form>
    </div>`;

  return {
    html: `
      ${error ? `<div class="notice danger">${esc(error)}</div>` : ''}
      ${params.get('connected') ? '<div class="notice info">Connected. Choose how you want posting to work below.</div>' : ''}
      ${pickCard}
      ${d.connected ? connectedCard : setupCard}`,
    forms: {
      async credentials(f) {
        await PUT('/social/credentials', formData(f));
        toast('Saved');
        reload();
      },
      async options(f) {
        await PUT('/social/settings', formData(f));
        toast('Saved');
        reload();
      },
    },
    actions: {
      async copy(dd) { await navigator.clipboard.writeText(dd.text); toast('Copied'); },
      async pickPage(dd) {
        await POST('/social/page', { pageId: dd.id });
        toast('Connected');
        navigate('#/setup/social?connected=1');
      },
      async disconnect() {
        if (!(await confirmBox('Disconnect Instagram and Facebook? Nothing more will be posted until you connect again.', 'Disconnect'))) return;
        await POST('/social/disconnect');
        reload();
      },
    },
  };
}

// ---------- queue & reminders ----------

async function queueSetupPage() {
  const { settings, mailConfigured } = await GET('/settings');
  const q = settings.queue;
  const hourLabel = (h) => (h === 0 ? '12 am' : h === 12 ? '12 pm' : h < 12 ? `${h} am` : `${h - 12} pm`);
  return {
    html: `
      <form class="grid2" data-form="save">
        <div class="panel">
          <h2>When a game is "overdue"</h2>
          <div class="row">
            <label class="f"><span>Game length (minutes)</span><input type="number" name="gameMinutes" min="15" max="240" value="${q.gameMinutes}"><small class="muted">From the booked start time.</small></label>
            <label class="f"><span>Grace time (minutes)</span><input type="number" name="graceMinutes" min="0" max="180" value="${q.graceMinutes}"><small class="muted">After the game ends, before it shows as overdue.</small></label>
          </div>
          <p class="muted small">So a 3:30 game shows "Playing" until ${fmtTime(`${String(15 + Math.floor((30 + Number(q.gameMinutes)) / 60)).padStart(2, '0')}:${String((30 + Number(q.gameMinutes)) % 60).padStart(2, '0')}`)}, then "Ready to complete", and turns red after the grace time.
            Overdue games are counted on the Queue menu (and the browser tab) for everyone logged in.</p>
        </div>
        <div class="panel">
          <h2>End-of-day email</h2>
          <label class="check"><input type="checkbox" name="reportEnabled" ${q.reportEnabled ? 'checked' : ''}> Email me a list of games nobody completed</label>
          <label class="f" style="margin-top:10px"><span>Send to</span><input type="text" name="reportTo" value="${esc(q.reportTo)}" placeholder="you@example.com, manager@example.com"></label>
          <label class="f"><span>At</span><select name="reportHour">${Array.from({ length: 24 }, (_, h) => opt(h, hourLabel(h), q.reportHour)).join('')}</select>
            <small class="muted">Only sent when something wasn't completed.${mailConfigured ? '' : ' Email sending isn\'t set up yet (Setup &rarr; Email).'}</small></label>
          <button type="button" class="btn-light btn-sm" data-act="sendNow">Send it now</button>
        </div>
        <div><button type="submit">Save</button></div>
      </form>`,
    forms: {
      async save(f) {
        const d = formData(f);
        await PUT('/settings', { queue: { gameMinutes: d.gameMinutes, graceMinutes: d.graceMinutes, reportEnabled: d.reportEnabled, reportTo: d.reportTo, reportHour: d.reportHour } });
        toast('Saved');
        reload();
      },
    },
    actions: {
      async sendNow() {
        const r = await POST('/queue/report');
        toast(r.games ? `Sent: ${r.games} game${r.games === 1 ? '' : 's'} not completed` : 'Sent');
      },
    },
  };
}

// ---------- Discord bot ----------

async function discordPage() {
  const d = await GET('/discord');
  const step = (n, done, html) => `<li class="${done ? 'done' : ''}"><span class="step-n">${done ? '&#10003;' : n}</span><div>${html}</div></li>`;
  return {
    html: `
      ${d.pendingGuildId ? `<div class="notice info"><b>${esc(d.pendingGuildName || d.pendingGuildId)}</b> tried to use the bot. <button class="btn-sm" data-act="approve">Approve this server</button></div>` : ''}
      <div class="grid2 wide-left">
        <div class="panel">
          <h2>Discord bot for staff</h2>
          <p class="muted">Staff can add team photos and complete games from Discord on their phones:</p>
          <ul class="cmd-list">
            <li><code>/photo</code> pick the game (type "left 3:30"), attach up to 4 photos</li>
            <li><code>/complete</code> game, escaped yes/no, time, clues, game master, optional photo. Sends the results like the Queue does.</li>
            <li><code>/queue</code> what still needs completing today</li>
          </ul>
          <ol class="setup-steps">
            ${step(1, d.appId && d.publicKeySet, `At <a href="https://discord.com/developers/applications" target="_blank" rel="noopener">discord.com/developers/applications</a> press <b>New Application</b> (name it e.g. "Escape Room Waivers").
              From <b>General Information</b>, copy the <b>Application ID</b> and <b>Public Key</b> into the form.`)}
            ${step(2, d.botTokenSet, `On the <b>Bot</b> page: <b>Reset Token</b> &rarr; copy it into the form. Turn <b>Public Bot</b> off, so only you can add it to servers.`)}
            ${step(3, Boolean(d.commandsRegisteredAt && d.lastSeenAt), `Press <b>Connect to Discord</b> below. It tells Discord to send commands here and adds /photo, /complete and /queue.
              <small class="muted">(Doing it by hand instead: on <b>General Information</b>, set <b>Interactions Endpoint URL</b> to <span class="code" style="display:inline">${esc(d.endpoint)}</span> and save.)</small>`)}
            ${step(4, Boolean(d.guildId), `${d.inviteUrl ? `<a href="${esc(d.inviteUrl)}" target="_blank" rel="noopener">Add the bot to your staff server</a>` : 'Add the bot to your staff server (link appears after step 1)'},
              type <code>/photo</code> there once, and approve the server here.`)}
          </ol>
        </div>
        <form class="panel" data-form="save" autocomplete="off">
          <h2>Connection</h2>
          <label class="f"><span>Application ID</span><input type="text" name="appId" value="${esc(d.appId)}" inputmode="numeric"></label>
          <label class="f"><span>Public Key</span><input type="text" name="publicKey" placeholder="${d.publicKeySet ? 'Saved (paste to change)' : ''}"></label>
          <label class="f"><span>Bot token</span><input type="password" name="botToken" placeholder="${d.botTokenSet ? 'Saved (leave blank to keep)' : ''}" autocomplete="new-password"></label>
          <label class="f"><span>Staff role ID <small class="muted">(optional)</small></span><input type="text" name="roleId" value="${esc(d.roleId)}" inputmode="numeric">
            <small class="muted">Only people with this role can use the commands. In Discord: Settings &rarr; Advanced &rarr; Developer Mode, then right-click the role &rarr; Copy Role ID.</small></label>
          <div class="inline">
            <button type="submit" class="btn-light">Save</button>
            <button type="button" data-act="register" ${d.appId && d.botTokenSet ? '' : 'disabled'}>${d.commandsRegisteredAt ? 'Reconnect to Discord' : 'Connect to Discord'}</button>
          </div>
          <div id="discord-check" class="discord-check" ${d.appId && d.botTokenSet ? '' : 'hidden'}><span class="muted small">Checking the connection with Discord...</span></div>
          <dl class="kv" style="margin-top:16px">
            <dt>Server</dt><dd>${d.guildId ? `<b>${esc(d.guildName || d.guildId)}</b> <button type="button" class="link small" data-act="disconnect">Remove</button>` : '<span class="muted">Not approved yet</span>'}</dd>
            <dt>Commands</dt><dd>${d.commandsRegisteredAt ? `Added ${fmtStamp(d.commandsRegisteredAt)}` : '<span class="muted">Not added yet</span>'}</dd>
            <dt>Last heard from Discord</dt><dd>${d.lastSeenAt ? fmtStamp(d.lastSeenAt) : '<span class="muted">Never</span>'}</dd>
          </dl>
        </form>
      </div>`,
    async after() {
      const box = document.getElementById('discord-check');
      if (!box || box.hidden) return;
      let c;
      try { c = await GET('/discord/check'); } catch (err) { box.innerHTML = `<div class="notice warn small">${esc(err.message)}</div>`; return; }
      const items = [];
      if (!c.sameApp) items.push(['warn', 'The bot token belongs to a different Discord app than the Application ID. Copy both from the same app.']);
      else if (!c.keyMatches) items.push(['warn', 'The Public Key doesn\'t match this app. Copy it again from General Information and save.']);
      if (c.endpointElsewhere) items.push(['warn', `Discord is sending commands to <span class="code" style="display:inline">${esc(c.endpointElsewhere)}</span>. Press <b>Reconnect to Discord</b> to send them here.`]);
      else if (!c.endpointOk) items.push(['warn', 'Discord isn\'t sending commands here yet, so /photo shows no games. Press <b>Connect to Discord</b>.']);
      if (c.endpointOk && c.keyMatches && c.sameApp) items.push(['ok', d.guildId ? 'Connected. Discord sends commands here.' : 'Connected. Now add the bot to your staff server, type /photo there, and approve the server here.']);
      if (c.botPublic) items.push(['info', 'Anyone with a link could add this bot to their server (it won\'t work there, but it\'s tidier to stop it): on the Bot page, turn off <b>Public Bot</b>.']);
      box.innerHTML = items.map(([k, m]) => `<div class="notice ${k === 'ok' ? 'ok' : k} small">${k === 'ok' ? '&#10003; ' : ''}${m}</div>`).join('');
    },
    forms: {
      async save(f) {
        const v = formData(f);
        await PUT('/discord/credentials', { appId: v.appId, publicKey: v.publicKey || undefined, botToken: v.botToken, roleId: v.roleId });
        toast('Saved');
        reload();
      },
    },
    actions: {
      async copy(dd) { await navigator.clipboard.writeText(dd.text); toast('Copied'); },
      async register() {
        const r = await POST('/discord/register');
        toast(`${r.endpoint === 'set' ? 'Connected. ' : ''}Commands added: ${r.commands.join(', ')}`);
        reload();
      },
      async approve() { await POST('/discord/approve'); toast('Server approved'); reload(); },
      async disconnect() {
        if (!(await confirmBox('Stop the bot working in this Discord server?', 'Remove'))) return;
        await POST('/discord/disconnect');
        reload();
      },
    },
  };
}

// ---------- personalization: logo, colours, tab icon, email look ----------

const textOn = (bg) => {
  const n = parseInt(String(bg).slice(1), 16);
  const lin = (c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return (L + 0.05) / 0.05 > 1.05 / (L + 0.05) ? '#1d1d1f' : '#ffffff';
};

async function brandPage() {
  const { settings: s } = await GET('/settings');
  const b = s.branding || {};
  const c = s.colors;
  // What the emails use today when a colour hasn't been chosen yet.
  const header = b.emailHeader || s.overlay?.barColor || c.bar;
  const accent = b.emailAccent || s.overlay?.accentColor || c.button;
  const colorField = (name, label, value, hint = '') => `<label class="color-field"><input type="color" name="${name}" value="${esc(value)}"><span>${label}${hint ? `<small class="muted">${hint}</small>` : ''}</span></label>`;
  const v = Date.now();
  const mode = b.iconMode || 'letter';
  return {
    html: `
      <form class="brand-layout" data-form="save" autocomplete="off">
        <div class="brand-main">
          <section class="panel">
            <h2>Business</h2>
            <div class="row">
              <label class="f"><span>Business name</span><input type="text" name="b_name" value="${esc(s.business.name)}"></label>
              <label class="f"><span>Website</span><input type="text" name="b_website" value="${esc(s.business.website)}"></label>
            </div>
            <div class="f-label">Logo <small class="muted">(top of the waiver, PDFs and emails; a wide PNG with a see-through background works best)</small></div>
            <div class="logo-row">
              <div class="logo-box" style="background:${esc(c.bar)}">${s.business.logo ? `<img src="/${esc(s.business.logo)}" alt="Logo">` : `<span style="color:${textOn(c.bar)}">${esc(s.business.name)}</span>`}</div>
              <button type="button" class="btn-light btn-sm" data-act="logo">${s.business.logo ? 'Change' : 'Upload logo'}</button>
              ${s.business.logo ? '<button type="button" class="btn-light btn-sm" data-act="rmLogo">Remove</button>' : ''}
            </div>
          </section>

          <section class="panel">
            <h2>Page colours</h2>
            <p class="muted small">For the waiver page and the other pages guests see: rating, tip, game and leaderboard pages. The QR flyer has <a href="#/setup/flyer">its own colours</a>.</p>
            <div class="color-grid">
              ${colorField('c_bar', 'Top bar', c.bar)}
              ${colorField('c_background', 'Background', c.background)}
              ${colorField('c_text', 'Text', c.text)}
              ${colorField('c_button', 'Buttons', c.button)}
              ${colorField('c_buttonText', 'Button text', c.buttonText)}
              ${colorField('c_reset', '"Start over" button', c.reset)}
              ${colorField('c_resetText', '"Start over" text', c.resetText)}
            </div>
          </section>

          <section class="panel">
            <h2>Tab &amp; app icon</h2>
            <p class="muted small">Shows on browser tabs and bookmarks, and as the app icon when the waiver is added to a tablet's or phone's home screen.</p>
            <div class="seg-choice" role="radiogroup">
              ${[['letter', 'A letter'], ['logo', 'My logo'], ['upload', 'Upload an icon']].map(([k, l]) => `<label class="${mode === k ? 'on' : ''}"><input type="radio" name="iconMode" value="${k}" ${mode === k ? 'checked' : ''}> ${l}</label>`).join('')}
            </div>
            <div class="row" style="margin-top:12px">
              <label class="f icon-letter" ${mode === 'letter' ? '' : 'hidden'}><span>Letter(s)</span><input type="text" name="iconLetter" maxlength="2" value="${esc(b.iconLetter || '')}" placeholder="${esc(String(s.business.name || 'Q').replace(/^the\s+/i, '').charAt(0))}"></label>
              ${colorField('iconBg', 'Background', b.iconBg || c.button, 'behind the letter or logo')}
              <div class="f icon-upload" ${mode === 'upload' ? '' : 'hidden'}><span class="f-label">Icon image</span><button type="button" class="btn-light btn-sm" data-act="icon">${b.iconFile ? 'Change' : 'Upload a square image'}</button></div>
            </div>
            <div class="icon-preview">
              <div class="fake-tab"><img src="/favicon.png?v=${v}" width="16" height="16" alt=""><span>${esc(s.business.name)}</span></div>
              <img src="/favicon.png?v=${v}" width="32" height="32" alt="32px">
              <img src="/apple-touch-icon.png?v=${v}" width="60" height="60" alt="Home screen" class="app-icon">
              <span class="muted small">Save to update the preview.</span>
            </div>
          </section>

          <section class="panel">
            <h2>Emails</h2>
            <p class="muted small">Used for every email guests get: results and team photos, waiver copies, booking invites and marketing.</p>
            <div class="color-grid">
              ${colorField('emailHeader', 'Header', header)}
              ${colorField('emailHeaderText', 'Header text', b.emailHeaderText || textOn(header))}
              ${colorField('emailAccent', 'Buttons &amp; links', accent)}
              ${colorField('emailBackground', 'Page background', b.emailBackground || '#f5f5f7')}
            </div>
            <div class="row" style="margin-top:12px">
              <label class="f"><span>Font</span><select name="emailFont">${opt('modern', 'Modern (clean sans-serif)', b.emailFont || 'modern')}${opt('classic', 'Classic (serif)', b.emailFont)}${opt('friendly', 'Friendly (rounded)', b.emailFont)}${opt('mono', 'Typewriter', b.emailFont)}</select></label>
              <div class="f"><span class="f-label">Style</span>
                <label class="check"><input type="checkbox" name="emailLogo" ${b.emailLogo !== false ? 'checked' : ''}> Logo in the header</label>
                <label class="check"><input type="checkbox" name="emailRounded" ${b.emailRounded !== false ? 'checked' : ''}> Rounded corners</label></div>
            </div>
            <label class="f"><span>Footer</span><input type="text" name="emailFooter" value="${esc(b.emailFooter ?? '{business} · {website}')}" maxlength="200">
              <small class="muted">{business} and {website} are filled in. Marketing emails also add your address and the unsubscribe link.</small></label>
          </section>
          <div class="brand-save"><button type="submit">Save personalization</button></div>
        </div>

        <aside class="brand-previews">
          <div class="preview-card">
            <div class="preview-label">Waiver page</div>
            <div class="waiver-mock" id="waiver-mock">
              <div class="wm-bar">${s.business.logo ? `<img src="/${esc(s.business.logo)}" alt="">` : `<b>${esc(s.business.name)}</b>`}</div>
              <div class="wm-body">
                <div class="wm-top"><span class="wm-reset">Start over</span></div>
                <div class="wm-h">Which room are you playing?</div>
                <div class="wm-rooms"><span class="wm-room">The Vault</span><span class="wm-room">Haunted Mansion</span></div>
                <span class="wm-btn">Sign waiver</span>
              </div>
            </div>
          </div>
          <div class="preview-card">
            <div class="preview-label">Results email</div>
            <iframe id="email-preview" class="email-frame" sandbox title="Email preview"></iframe>
          </div>
        </aside>
      </form>`,
    after() {
      const f = document.querySelector('.brand-layout');
      const mock = document.getElementById('waiver-mock');
      const paintMock = () => {
        const val = (n) => f.elements[n].value;
        mock.style.setProperty('--bar', val('c_bar'));
        mock.style.setProperty('--bg', val('c_background'));
        mock.style.setProperty('--text', val('c_text'));
        mock.style.setProperty('--btn', val('c_button'));
        mock.style.setProperty('--btn-text', val('c_buttonText'));
        mock.style.setProperty('--reset', val('c_reset'));
        mock.style.setProperty('--reset-text', val('c_resetText'));
        mock.style.setProperty('--bar-text', textOn(val('c_bar')));
      };
      let timer;
      const paintEmail = async () => {
        const r = await POST('/settings/email-preview', { branding: readBranding(f), business: { name: f.elements.b_name.value, website: f.elements.b_website.value } });
        const frame = document.getElementById('email-preview');
        if (frame) frame.srcdoc = r.html;
      };
      paintMock();
      paintEmail().catch(() => {});
      f.addEventListener('input', (e) => {
        if (e.target.name?.startsWith('c_')) paintMock();
        if (/^(email|b_)/.test(e.target.name || '')) { clearTimeout(timer); timer = setTimeout(() => paintEmail().catch(() => {}), 300); }
      });
      f.addEventListener('change', (e) => {
        if (e.target.name === 'iconMode') {
          f.querySelectorAll('.seg-choice label').forEach((l) => l.classList.toggle('on', l.querySelector('input').checked));
          f.querySelector('.icon-letter').hidden = e.target.value !== 'letter';
          f.querySelector('.icon-upload').hidden = e.target.value !== 'upload';
        }
        if (/^email/.test(e.target.name || '')) { clearTimeout(timer); timer = setTimeout(() => paintEmail().catch(() => {}), 100); }
      });
    },
    forms: {
      async save(f) {
        const d = formData(f);
        const colors = Object.fromEntries(Object.entries(d).filter(([k]) => k.startsWith('c_')).map(([k, val]) => [k.slice(2), val]));
        await PUT('/settings', {
          business: { name: d.b_name, website: d.b_website },
          colors,
          branding: { ...readBranding(f), iconMode: d.iconMode, iconLetter: d.iconLetter, iconBg: d.iconBg },
        });
        toast('Saved. The waiver page, emails and icon use it right away.');
        reload();
      },
    },
    actions: {
      async logo() {
        const file = await pickFile('image/png,image/jpeg,image/webp');
        if (!file) return;
        await POST('/settings/logo', { dataUrl: await readImage(file, 800) });
        toast('Logo updated');
        reload();
      },
      async rmLogo() { await POST('/settings/logo', { remove: true }); reload(); },
      async icon() {
        const file = await pickFile('image/png,image/jpeg,image/webp');
        if (!file) return;
        await POST('/settings/icon', { dataUrl: await readImage(file, 512) });
        toast('Icon updated');
        reload();
      },
    },
  };
}

function readBranding(f) {
  const d = formData(f);
  return {
    emailHeader: d.emailHeader, emailHeaderText: d.emailHeaderText, emailAccent: d.emailAccent, emailBackground: d.emailBackground,
    emailFont: d.emailFont, emailLogo: d.emailLogo, emailRounded: d.emailRounded, emailFooter: d.emailFooter,
  };
}
