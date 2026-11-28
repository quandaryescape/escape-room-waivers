// Customers and signed-waiver pages.

import { esc, GET, POST, PUT, toast, modal, formData, fmtDate, fmtTime, fmtStamp, opt, statusTag } from './core.js';
import { ctx, reload, navigate, newGameModal } from './admin.js';

const peopleTabs = (on) => `<nav class="subnav">${[['customers', 'Customers'], ['signed', 'Signed waivers']]
  .map(([k, l]) => `<a href="#/${k}" class="${k === on ? 'on' : ''}">${l}</a>`).join('')}</nav>`;

const pdfLink = (uid, label = 'PDF') => `<a href="/api/admin/signatures/${esc(uid)}/pdf" target="_blank" rel="noopener">${label}</a>`;

export async function customersPage({ q }) {
  const page = Number(q.get('page') || 0);
  const filters = { q: q.get('q') || '', from: q.get('from') || '', to: q.get('to') || '', marketing: q.get('marketing') || '', adults: q.get('adults') || '' };
  const r = await GET(`/customers?${new URLSearchParams({ ...filters, page })}`);
  const exportQs = new URLSearchParams(filters);
  const pageLink = (p) => `#/customers?${new URLSearchParams({ ...filters, page: p })}`;
  return {
    html: `
      ${peopleTabs('customers')}
      <div class="head"><div><h1>Customers</h1><div class="muted">${r.total.toLocaleString()} ${r.total === 1 ? 'person' : 'people'}${filters.q || filters.from || filters.to ? ' match' : ''}</div></div>
        <div class="actions"><a class="btn btn-light" href="/api/admin/customers/export.csv?${exportQs}" data-admin>Export CSV</a></div></div>
      <form class="panel inline" data-form="filter">
        <input type="search" name="q" placeholder="Name, email or phone" value="${esc(filters.q)}" style="flex:1;min-width:200px">
        <label class="small">Played/signed from <input type="date" name="from" value="${esc(filters.from)}"></label>
        <label class="small">to <input type="date" name="to" value="${esc(filters.to)}"></label>
        <label class="check small"><input type="checkbox" name="marketing" ${filters.marketing === '1' ? 'checked' : ''}> Marketing opt-in only</label>
        <label class="check small"><input type="checkbox" name="adults" ${filters.adults === '1' ? 'checked' : ''}> Adults only</label>
        <button type="submit">Search</button>
      </form>
      <div class="table-wrap"><table>
        <thead><tr><th>Name</th><th>Email</th><th>Phone</th><th>Last game</th><th>Marketing</th></tr></thead>
        <tbody>${r.rows.map((c) => `
          <tr class="click" data-href="#/customers/${c.id}">
            <td>${esc(c.first_name)} ${esc(c.last_name)} ${c.is_minor ? '<span class="tag brand">minor</span>' : ''}</td>
            <td>${esc(c.email || '')}</td><td class="nowrap">${esc(c.phone || '')}</td>
            <td class="nowrap">${c.last_game ? fmtDate(c.last_game) : ''}</td>
            <td>${c.marketing_opt_in ? '<span class="tag ok">Yes</span>' : ''}</td>
          </tr>`).join('') || '<tr><td colspan="5" class="empty-state">No customers found.</td></tr>'}</tbody>
      </table></div>
      <div class="pager">
        <span>${page > 0 ? `<a class="btn btn-light" href="${pageLink(page - 1)}">&larr; Newer</a>` : ''}</span>
        <span class="muted small">Page ${page + 1}</span>
        <span>${r.more ? `<a class="btn btn-light" href="${pageLink(page + 1)}">Older &rarr;</a>` : ''}</span>
      </div>`,
    forms: {
      filter(f) {
        const d = formData(f);
        const out = { q: d.q, from: d.from, to: d.to, marketing: d.marketing ? '1' : '', adults: d.adults ? '1' : '' };
        location.hash = `#/customers?${new URLSearchParams(Object.fromEntries(Object.entries(out).filter(([, v]) => v)))}`;
      },
    },
  };
}

export async function customerPage({ params }) {
  const id = params[0];
  const [c, settingsRes, referrals] = await Promise.all([GET(`/customers/${id}`), GET('/settings'), GET('/referrals')]);
  const roomsPlayed = settingsRes.settings.questions.find((x) => x.key === 'rooms_played')?.options || [];
  const genders = settingsRes.settings.waiver.genderOptions === 'simple' ? ['Male', 'Female', 'Prefer not to say'] : ['Male', 'Female', 'Nonbinary', 'Other', 'Prefer not to say'];
  const field = (name, label, type = 'text') => `<label class="f"><span>${label}</span><input type="${type}" name="${name}" value="${esc(c[name] ?? '')}"></label>`;
  return {
    html: `
      <div class="head">
        <div><a href="#/customers" class="small">&larr; Customers</a>
          <h1>${esc(c.first_name)} ${esc(c.last_name)} ${c.is_minor ? '<span class="tag brand">minor</span>' : ''}</h1>
          <div class="muted">${c.stats.played || 0} completed game${c.stats.played === 1 ? '' : 's'}, ${c.stats.escaped || 0} escaped &middot; customer since ${fmtDate(c.created_at.slice(0, 10))}${c.source !== 'waiver' ? ` &middot; imported (${esc(c.source)})` : ''}</div>
        </div>
      </div>
      <div class="grid2">
        <div>
          ${c.guardian ? `<div class="panel">Minor &middot; parent/guardian: <a href="#/customers/${c.guardian.id}">${esc(c.guardian.first_name)} ${esc(c.guardian.last_name)}</a></div>` : ''}
          ${c.minors.length ? `<div class="panel"><h2>Minors on file</h2>${c.minors.map((m) => `<div><a href="#/customers/${m.id}">${esc(m.first_name)} ${esc(m.last_name)}</a>${m.birthdate ? ` <span class="muted small">born ${esc(m.birthdate)}</span>` : ''}</div>`).join('')}</div>` : ''}
          ${c.prior_games || c.pastRooms?.length ? `<div class="panel">
            <h2>Before this system</h2>
            <p class="small">${c.prior_games || 0} game${c.prior_games === 1 ? '' : 's'}, ${c.prior_escapes || 0} escape${c.prior_escapes === 1 ? '' : 's'}${c.prior_last_game ? `, last played ${fmtDate(c.prior_last_game)}` : ''}.</p>
            ${c.pastRooms?.length ? `<div class="inline" style="gap:6px">${c.pastRooms.map((r) => `<span class="tag ${r.result === 'escaped' ? 'ok' : r.result === 'failed' ? 'danger' : ''}">${esc(r.name)}: ${r.result === 'escaped' ? 'escaped' : r.result === 'failed' ? "didn't escape" : 'played'}</span>`).join('')}</div>` : ''}
            <p class="muted small" style="margin-top:6px">Imported from your old system. Counts toward their stats and achievements.</p>
          </div>` : ''}
          ${c.achievements && c.achievements.played ? `<div class="panel">
            <h2>Achievements <span class="tag brand">${c.achievements.points} points</span></h2>
            ${c.achievements.earned.length ? `<div class="inline" style="gap:6px">${c.achievements.earned.map((a) => `<span class="tag" title="${esc(a.desc)}" style="font-size:13px;padding:5px 10px">${esc(a.icon)} ${esc(a.name)}</span>`).join('')}</div>` : '<p class="muted small">No achievements yet.</p>'}
          </div>` : ''}
          <div class="panel">
            <h2>Signed waivers (${c.signatures.length})</h2>
            ${c.signatures.length ? `<div class="table-wrap"><table><thead><tr><th>Signed</th><th>Game</th><th></th></tr></thead><tbody>
              ${c.signatures.map((s) => `<tr>
                <td class="nowrap">${fmtStamp(s.signed_at)}${s.customer_id !== c.id ? `<br><span class="muted small">by ${esc(s.signed_by)}</span>` : ''}${s.returning_checkin ? ' <span class="tag brand">check-in</span>' : ''}</td>
                <td>${s.game_id ? `<a href="#/games/${s.game_id}">${esc(s.room_name || '')} ${fmtDate(s.date, { month: 'short', day: 'numeric' })} ${fmtTime(s.time)}</a>` : '<span class="tag warn">no game</span>'}</td>
                <td class="right" style="line-height:2.2">${s.answers.length ? `<button class="btn-light btn-sm" data-act="answers" data-uid="${esc(s.uid)}">Answers</button> ` : ''}${pdfLink(s.uid, 'View PDF')} ${s.customer_id === c.id && c.email ? `<button class="btn-light btn-sm" data-act="email" data-uid="${esc(s.uid)}">Email copy</button>` : ''}</td>
              </tr>`).join('')}</tbody></table></div>` : '<p class="muted">No waivers.</p>'}
          </div>
          <div class="panel">
            <h2>Games (${c.games.length})</h2>
            ${c.games.length ? `<div class="table-wrap"><table><tbody>${c.games.map((g) => `
              <tr class="click" data-href="#/games/${g.id}"><td class="nowrap">${fmtDate(g.date)}</td><td>${esc(g.room_name || '')}</td><td>${esc(g.team_name)}</td><td>${statusTag(g)}</td></tr>`).join('')}
              </tbody></table></div>` : '<p class="muted">No games yet.</p>'}
          </div>
          <div class="panel">
            <h2>Emails</h2>
            ${c.emails.length ? c.emails.map((e) => `<div class="small" style="margin-bottom:6px"><span class="tag ${e.status === 'sent' ? 'ok' : e.status === 'failed' ? 'danger' : ''}">${esc(e.status)}</span> ${esc(e.subject)} <span class="muted">&middot; ${fmtStamp(e.created_at)}${e.error ? ` &middot; ${esc(e.error)}` : ''}</span></div>`).join('') : '<p class="muted">No emails sent.</p>'}
          </div>
        </div>
        <form class="panel" data-form="save">
          <h2>Details</h2>
          <div class="row">${field('first_name', 'First name')}${field('last_name', 'Last name')}</div>
          ${c.is_minor ? field('birthdate', 'Birthdate', 'date') : `
            ${field('email', 'Email', 'email')}
            <div class="row">${field('phone', 'Phone', 'tel')}${field('emergency_phone', 'Emergency phone', 'tel')}</div>
            <div class="row">${field('birthdate', 'Birthdate', 'date')}
              <label class="f"><span>Gender</span><select name="gender"><option value="">-</option>${genders.map((x) => opt(x, x, c.gender)).join('')}</select></label></div>
            <div class="row">${field('postal_code', 'ZIP')}${field('state', 'State')}${field('country', 'Country')}</div>
            <div class="row">${field('instagram', 'Instagram')}
              <label class="f"><span>Rooms played</span><select name="rooms_played"><option value="">-</option>${roomsPlayed.map((x) => opt(x, x, c.rooms_played)).join('')}</select></label></div>
            <label class="f"><span>How they heard about us</span><select name="referral_source_id"><option value="">-</option>${referrals.map((r) => opt(r.id, r.name, c.referral_source_id)).join('')}</select></label>
            <label class="check"><input type="checkbox" name="photo_opt_in" ${c.photo_opt_in ? 'checked' : ''}> Email them their team photo</label>
            <label class="check"><input type="checkbox" name="marketing_opt_in" ${c.marketing_opt_in ? 'checked' : ''}> Wants news, deals and promotions</label>
            <label class="check"><input type="checkbox" name="social_opt_out" ${c.social_opt_out ? 'checked' : ''}> Don't post their photos on social media</label>`}
          <label class="f" style="margin-top:10px"><span>Staff notes</span><textarea name="notes">${esc(c.notes)}</textarea></label>
          <button type="submit">Save</button>
        </form>
      </div>`,
    forms: {
      async save(f) {
        await PUT(`/customers/${id}`, formData(f));
        toast('Saved');
        reload();
      },
    },
    actions: {
      async email(d) {
        await POST(`/signatures/${d.uid}/email`);
        toast('Waiver emailed');
        reload();
      },
      answers(d) {
        const s = c.signatures.find((x) => x.uid === d.uid);
        modal(`<h2>Answers</h2><p class="muted small">Signed ${fmtStamp(s.signed_at)}${s.customer_id !== c.id ? ` by ${esc(s.signed_by)}` : ''}</p>
          <div class="table-wrap"><table><tbody>${s.answers.map((a) => `<tr><td class="small" style="width:55%"><b>${esc(a.label)}</b></td><td style="white-space:pre-wrap">${esc(a.value)}</td></tr>`).join('')}</tbody></table></div>
          <div class="modal-actions"><button data-mact="close">Close</button></div>`);
      },
    },
  };
}

export async function signedPage({ q }) {
  const filters = { q: q.get('q') || '', from: q.get('from') || '', to: q.get('to') || '', unassigned: q.get('unassigned') || '' };
  const [rows, rooms] = await Promise.all([GET(`/signatures?${new URLSearchParams(filters)}`), GET('/rooms')]);
  return {
    html: `
      ${peopleTabs('signed')}
      <div class="head"><div><h1>Signed waivers</h1><div class="muted">${rows.length}${rows.length === 300 ? '+' : ''} waiver${rows.length === 1 ? '' : 's'}, newest first</div></div></div>
      <form class="panel inline" data-form="filter">
        <input type="search" name="q" placeholder="Name, email or minor's name" value="${esc(filters.q)}" style="flex:1;min-width:200px">
        <label class="small">Signed from <input type="date" name="from" value="${esc(filters.from)}"></label>
        <label class="small">to <input type="date" name="to" value="${esc(filters.to)}"></label>
        <label class="check small"><input type="checkbox" name="unassigned" ${filters.unassigned === '1' ? 'checked' : ''}> Not in a game</label>
        <button type="submit">Search</button>
      </form>
      <div class="table-wrap"><table>
        <thead><tr><th>Signed</th><th>Signer</th><th>Minors</th><th>Game</th><th></th></tr></thead>
        <tbody>${rows.map((s) => `
          <tr>
            <td class="nowrap">${fmtStamp(s.signed_at)}${s.returning_checkin ? '<br><span class="tag brand">check-in</span>' : ''}</td>
            <td><a href="#/customers/${s.customer_id}">${esc(s.first_name)} ${esc(s.last_name)}</a><br><span class="muted small">${esc(s.email || '')}</span></td>
            <td class="small">${s.minors.map((m) => `${esc(m.first_name)} ${esc(m.last_name)}`).join('<br>')}</td>
            <td>${s.game_id ? `<a href="#/games/${s.game_id}">${esc(s.room_name || '')}<br><span class="small">${fmtDate(s.date, { month: 'short', day: 'numeric' })} ${fmtTime(s.time)}</span></a>` : `<button class="btn-sm" data-act="assign" data-uid="${esc(s.uid)}">Put in a game</button>`}</td>
            <td class="right">${pdfLink(s.uid)}</td>
          </tr>`).join('') || '<tr><td colspan="5" class="empty-state">No signed waivers found.</td></tr>'}</tbody>
      </table></div>`,
    forms: {
      filter(f) {
        const d = formData(f);
        const out = { q: d.q, from: d.from, to: d.to, unassigned: d.unassigned ? '1' : '' };
        location.hash = `#/signed?${new URLSearchParams(Object.fromEntries(Object.entries(out).filter(([, v]) => v)))}`;
      },
    },
    actions: {
      assign(d) { assignModal(d.uid, rooms); },
    },
  };
}

async function assignModal(uid, rooms, date = ctx.me.today) {
  const games = await GET(`/games?from=${date}&to=${date}`);
  modal(`
    <h2>Put this waiver in a game</h2>
    <label class="f"><span>Date</span><input type="date" id="assign-date" value="${date}"></label>
    ${games.length ? `<form><label class="f"><span>Game</span><select name="game">${games.slice().reverse().map((g) => opt(g.id, `${fmtTime(g.time)} - ${g.room_name}${g.team_name ? ` "${g.team_name}"` : ''} (${g.players})`)).join('')}</select></label>
      <div class="modal-actions"><button type="button" class="btn-light" data-mact="newGame">New game...</button><button type="submit">Add to game</button></div></form>`
      : `<p class="muted">No games on this day yet.</p><div class="modal-actions"><button data-mact="newGame">Create a game</button></div>`}`, {
    async submit(f, close) {
      await POST(`/signatures/${uid}/assign`, { gameId: Number(f.game.value) });
      close();
      toast('Added to game');
      reload();
    },
    newGame(_, __, close) {
      const day = document.getElementById('assign-date').value || date;
      close();
      newGameModal(rooms, {
        date: day,
        onCreated: async (gameId) => {
          await POST(`/signatures/${uid}/assign`, { gameId });
          navigate(`#/games/${gameId}`);
        },
      });
    },
  });
  document.getElementById('assign-date').addEventListener('change', (e) => {
    if (e.target.value) assignModal(uid, rooms, e.target.value);
  });
}
