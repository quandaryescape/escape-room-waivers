// Admin Stats page: bookings, games, escape rates and times per room, waivers, referral sources,
// game masters, busiest days/times, a 12-month trend, and who gets out (age, gender, kinds of group). Single-series charts in the brand colour,
// with hover/focus tooltips; every number is also in a table.

import { esc, GET, addDays, fmtDate, fmtTime, WEEKDAYS } from './core.js';
import { ctx } from './admin.js';

const mmss = (s) => (s === null || s === undefined ? '-' : `${Math.floor(s / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`);
const pct = (v) => (v === null || v === undefined ? '-' : `${v}%`);
const num = (v) => Number(v || 0).toLocaleString();
const monthName = (ym) => new Date(`${ym}-15T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });

function presets(today) {
  const y = today.slice(0, 4), ym = today.slice(0, 7);
  const lastMonthEnd = addDays(`${ym}-01`, -1);
  return [
    ['Last 7 days', addDays(today, -6), today],
    ['Last 30 days', addDays(today, -29), today],
    ['This month', `${ym}-01`, today],
    ['Last month', `${lastMonthEnd.slice(0, 7)}-01`, lastMonthEnd],
    ['This year', `${y}-01-01`, today],
    ['Last year', `${Number(y) - 1}-01-01`, `${Number(y) - 1}-12-31`],
    ['All time', '2000-01-01', today],
  ];
}

// Vertical columns, one series: <=24px wide, 4px rounded top, square at the baseline.
function columns(items, { height = 140 } = {}) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return `<div class="cols" style="height:${height + 22}px" role="img" aria-label="${esc(items.map((i) => `${i.label} ${i.value}`).join(', '))}">
    ${items.map((i) => `
      <div class="col" tabindex="0" data-tip="${esc(i.tip)}">
        <div class="col-plot" style="height:${height}px"><div class="col-bar" style="height:${i.value ? Math.max(2, Math.round((i.value / max) * height)) : 0}px"></div></div>
        <div class="col-label">${esc(i.label)}</div>
      </div>`).join('')}
  </div>`;
}

// A thin horizontal meter inside a table cell (share of the biggest value, or a percentage).
const meter = (value, max, tip) => `<span class="meter" tabindex="0" data-tip="${esc(tip)}"><span style="width:${max ? Math.round((value / max) * 100) : 0}%"></span></span>`;

// Share-of-total rows with a thin bar, for small breakdowns.
function breakdown(rows, total, labelFn = (l) => l) {
  if (!rows.length || !total) return '<p class="muted">No data.</p>';
  const max = Math.max(...rows.map((r) => r.n));
  return `<table class="num-table"><tbody>${rows.map((r) => {
    const share = Math.round((r.n / total) * 100);
    return `<tr><td>${esc(labelFn(r.label))}</td><td style="width:40%">${meter(r.n, max, `${labelFn(r.label)}: ${num(r.n)} (${share}%)`)}</td><td class="right nowrap" style="width:110px">${num(r.n)} <span class="muted small">${share}%</span></td></tr>`;
  }).join('')}</tbody></table>`;
}

const vsPts = (v) => (v === null || v === undefined ? '-' : `${v > 0 ? '&#9650; +' : v < 0 ? '&#9660; ' : ''}${v} pts`);

// Escape rate per group: count, rate with a thin meter, and (for games here) how that compares
// with what the rooms they played predict. Groups with too few games are greyed out.
function rateTable(rows, { count = 'games', vs = true, what = 'games' } = {}) {
  if (!rows?.length) return '<p class="muted">No data.</p>';
  return `<table class="num-table rate-table"><thead><tr><th></th><th class="right">${count === 'games' ? 'Games' : 'Players'}</th><th>Escape rate</th>${vs ? '<th class="right" title="Compared with what the rooms they played would predict">vs. rooms</th>' : ''}</tr></thead><tbody>
    ${rows.map((r) => `<tr class="${r.small ? 'small-n' : ''}"${r.small ? ' title="Too few to be reliable"' : ''}>
      <td>${esc(r.label)}</td><td class="right">${num(r[count])}</td>
      <td><span class="nowrap">${pct(r.rate)} ${r.rate !== null ? meter(r.rate, 100, `${r.label}: ${r.rate}% of ${num(r.games)} ${what} escaped${r.expected !== undefined && r.expected !== null ? ` (their rooms average ${r.expected}%)` : ''}`) : ''}</span></td>
      ${vs ? `<td class="right nowrap">${vsPts(r.vsRooms)}</td>` : ''}</tr>`).join('')}
  </tbody></table>`;
}

function standouts(list, empty) {
  if (!list.length) return `<p class="muted small">${empty}</p>`;
  return `<ul class="standouts">${list.map((r) => `<li><b>${esc(r.name)}</b> <span class="nowrap">${r.rate}% escaped</span>
    <span class="muted small nowrap">${vsPts(r.vsRooms)} vs. rooms &middot; ${num(r.games)} games</span></li>`).join('')}</ul>`;
}

function whoGetsOut(d) {
  if (!d) {
    return `<div class="panel" id="who"><h2>Who gets out</h2>
      <p class="muted">No completed games with signed-in players in this period yet. Once games are completed in the Queue,
      this shows escape rates by team size, ages, gender mix, experience and more. Your old history's age and gender numbers are in
      <a href="#" data-act="toBefore">Before this system</a>.</p></div>`;
  }
  const g = d.groups;
  const need = `Not enough games yet. Each group needs at least ${d.minGames}.`;
  return `
    <div class="panel" id="who">
      <h2>Who gets out <span class="muted small" style="font-weight:400">${num(d.games)} games &middot; ${num(d.players)} players</span></h2>
      <p class="muted small">Escape rates by kind of group. Rooms differ in difficulty, so <b>vs. rooms</b> compares each group with what the rooms
        it played would predict: &#9650; means they did better than most teams in the same rooms. Grey rows have fewer than ${d.minGames} games, too few to read much into.</p>
      <div class="grid2">
        <div><h3>Most likely to get out</h3>${standouts(d.best, need)}</div>
        <div><h3>Most likely to struggle</h3>${standouts(d.worst, need)}</div>
      </div>
      <div class="demo-grid">
        <div><h3>Team size</h3>${rateTable(g.teamSize.map((r) => ({ ...r, label: `${r.label} player${r.label === '1' ? '' : 's'}` })))}</div>
        <div><h3>Kids in the group</h3>${rateTable(g.kids)}</div>
        <div><h3>Average age of the group</h3>${rateTable(g.avgAge)}</div>
        <div><h3>Gender mix</h3>${rateTable(g.genderMix)}</div>
        <div><h3>Escape room experience <span class="muted small" style="font-weight:400">(most experienced player)</span></h3>${rateTable(g.experience)}</div>
        <div><h3>Been here before</h3>${rateTable(g.hereBefore)}</div>
      </div>
      <h3 style="margin-top:16px">Players</h3>
      <p class="muted small">Each player counted once per game they played, with their age on the day.</p>
      <div class="grid2">
        <div><h4>Age group</h4>${rateTable(d.byPlayer.age, { count: 'players' })}</div>
        <div><h4>Gender</h4>${rateTable(d.byPlayer.gender, { count: 'players' })}</div>
      </div>
    </div>`;
}

function importedDemo(d) {
  if (!d) return '';
  const cell = (c) => (c ? `<span class="${c.small ? 'muted' : ''}" title="${num(c.players)} players${c.small ? ': too few to be reliable' : ''}">${c.rate}%</span>` : '<span class="muted">-</span>');
  const shareRows = (rows) => {
    const total = rows.reduce((n, r) => n + r.players, 0);
    const max = Math.max(1, ...rows.map((r) => r.players));
    return `<table class="num-table rate-table"><thead><tr><th></th><th>Players</th><th class="right">Escape rate</th></tr></thead><tbody>
      ${rows.map((r) => `<tr class="${r.small ? 'small-n' : ''}"><td>${esc(r.label)}</td>
        <td><span class="nowrap">${meter(r.players, max, `${r.label}: ${num(r.players)} players (${Math.round((r.players / total) * 100)}%)`)} ${num(r.players)} <span class="muted small">${Math.round((r.players / total) * 100)}%</span></span></td>
        <td class="right">${pct(r.rate)} <span class="muted small">of ${num(r.games)}</span></td></tr>`).join('')}
    </tbody></table>`;
  };
  return `
    <h3 style="margin-top:16px">Who played and who got out</h3>
    <p class="muted small">Age is their age at their last visit${d.withAgePct !== null ? ` (${d.withAgePct}% of players gave a birthday)` : ''}. Escape rate = escapes &divide; games those players played.</p>
    <div class="grid2">
      <div><h4>Age group</h4>${shareRows(d.age)}</div>
      <div><h4>Gender</h4>${shareRows(d.gender)}</div>
    </div>
    <div class="grid2" style="margin-top:12px">
      <div><h4>Escape rate by age and gender</h4>
        ${d.ageGender.length ? `<table class="num-table"><thead><tr><th>Age</th><th class="right">Women</th><th class="right">Men</th></tr></thead><tbody>
          ${d.ageGender.map((r) => `<tr><td>${esc(r.label)}</td><td class="right">${cell(r.female)}</td><td class="right">${cell(r.male)}</td></tr>`).join('')}
        </tbody></table><p class="muted small">Grey: fewer than 20 players.</p>` : '<p class="muted">No data.</p>'}</div>
      <div><h4>Escape room experience</h4>${shareRows(d.experience)}</div>
    </div>`;
}

const starsText = (n) => '★'.repeat(Math.round(n || 0)) + '☆'.repeat(5 - Math.round(n || 0));

function ratingsSection(r) {
  if (!r) return '';
  const max = Math.max(1, ...r.dist.map((d) => d.n));
  return `
    <div class="panel" id="ratings">
      <h2>Guest ratings</h2>
      <div class="stats">
        <div class="stat"><b>${r.avg ?? '-'}${r.avg ? ' <small>★</small>' : ''}</b>average rating</div>
        <div class="stat"><b>${num(r.rated)}</b>ratings${r.requested ? ` <span class="muted small">of ${num(r.requested)} asked (${pct(r.responseRate)})</span>` : ''}</div>
        <div class="stat"><b>${pct(r.fivePct)}</b>gave 5 stars</div>
        <div class="stat"><b>${num(r.clicks.reduce((n, c) => n + c.n, 0))}</b>went to post a review${r.clicks.length ? ` <span class="muted small">${r.clicks.map((c) => `${esc(c.label)} ${c.n}`).join(', ')}</span>` : ''}</div>
      </div>
      <div class="grid2">
        <div>
          <h3>Stars</h3>
          <table class="num-table"><tbody>${[...r.dist].reverse().map((d) => `<tr><td class="nowrap stars-cell">${starsText(d.stars)}</td>
            <td style="width:55%">${meter(d.n, max, `${d.stars} stars: ${d.n}`)}</td><td class="right" style="width:60px">${num(d.n)}</td></tr>`).join('')}</tbody></table>
        </div>
        <div>
          <h3>By game master</h3>
          ${r.gamemasters.length ? `<table class="num-table"><thead><tr><th>Game master</th><th class="right">Average</th><th class="right">Ratings</th></tr></thead>
            <tbody>${r.gamemasters.map((g) => `<tr><td>${esc(g.name)}</td><td class="right nowrap">${g.avg} <span class="stars-cell">★</span></td><td class="right">${g.n}</td></tr>`).join('')}</tbody></table>`
            : '<p class="muted small">Pick the game master when completing games to see this.</p>'}
        </div>
      </div>
      ${r.feedback.length ? `<h3>What guests told you privately</h3>
        <div class="feedback-list">${r.feedback.map((f) => `<div class="feedback-item">
          <div><span class="stars-cell">${starsText(f.stars)}</span> <b>${esc(`${f.first_name || ''} ${f.last_name || ''}`.trim() || 'A guest')}</b>
            <span class="muted small">${esc(f.room || '')} &middot; ${esc(fmtDate(String(f.feedback_at).slice(0, 10), { month: 'short', day: 'numeric' }))} &middot; <a href="#/games/${f.game_id}">game</a></span></div>
          <p>${esc(f.feedback)}</p></div>`).join('')}</div>` : ''}
    </div>`;
}

function importedSection(h) {
  if (!h) return '';
  const total = (rows) => rows.reduce((n, r) => n + r.n, 0);
  const genderLabel = (l) => ({ Male: 'Male', Female: 'Female' }[l] || l);
  return `
    <div class="panel" id="before">
      <h2>Before this system <span class="muted small" style="font-weight:400">imported from Escape Games Global &middot; all time${h.lastLastVisit ? `, up to ${fmtDate(h.lastLastVisit, { month: 'short', day: 'numeric', year: 'numeric' })}` : ''}</span></h2>
      <p class="muted small">The old export has each player's own totals and which rooms they played, but not individual games, so these are counted <b>per player</b>,
        and there are no escape times, game masters or days of the week. They're shown here on their own rather than mixed into the numbers above.</p>
      <div class="stats">
        <div class="stat"><b>${num(h.players)}</b>players with history</div>
        <div class="stat"><b>${num(h.games)}</b>games played by them</div>
        <div class="stat"><b>${pct(h.rate)}</b>of those games escaped</div>
        <div class="stat"><b>${pct(h.repeatPct)}</b>came back <span class="muted small">(${num(h.repeatPlayers)} played 2+)</span></div>
        <div class="stat"><b>${pct(h.escapedPlayersPct)}</b>escaped at least once</div>
        <div class="stat"><b>${pct(h.marketingPct)}</b>want promotions</div>
      </div>
      <h3>Rooms</h3>
      <div class="table-wrap"><table class="num-table">
        <thead><tr><th>Room</th><th class="right">Players</th><th class="right">Escaped</th><th class="right">Didn't escape</th><th class="right">Not known</th><th>Escape rate</th></tr></thead>
        <tbody>${h.rooms.map((r) => `<tr><td><b>${esc(r.name)}</b></td><td class="right">${num(r.played)}</td><td class="right">${num(r.escaped)}</td><td class="right">${num(r.failed)}</td><td class="right">${num(r.unknown)}</td>
          <td><span class="nowrap">${pct(r.rate)} ${r.rate !== null ? meter(r.rate, 100, `${r.name}: ${num(r.escaped)} escaped, ${num(r.failed)} didn't (of players where it's known)`) : ''}</span></td></tr>`).join('')}</tbody>
      </table></div>
      <p class="muted small" style="margin-top:6px">"Not known": players who played more than one game with mixed results, so the export can't say which room they escaped. The escape rate leaves them out.</p>
      <div class="grid2" style="margin-top:12px">
        <div>
          <h3>Last visit, by year</h3>
          ${h.lastVisitYears.length ? columns(h.lastVisitYears.map((y) => ({ label: y.year, value: y.n, tip: `${y.year}: ${num(y.n)} players last visited` })), { height: 120 }) : '<p class="muted">No data.</p>'}
        </div>
        <div>
          <h3>Games per player</h3>
          ${breakdown(h.gamesPerPlayer, h.players, (l) => `${l} game${l === '1' ? '' : 's'}`)}
        </div>
      </div>
      ${h.demographics ? importedDemo(h.demographics) : `<div class="grid2" style="margin-top:12px">
        <div><h3>Escape room experience</h3>${breakdown(h.experience, total(h.experience))}</div>
        <div><h3>Gender</h3>${breakdown(h.gender, total(h.gender), genderLabel)}</div>
      </div>`}
    </div>`;
}

export async function statsPage({ q }) {
  const today = ctx.me.today;
  const from = q.get('from') || addDays(today, -29);
  const to = q.get('to') || today;
  const s = await GET(`/stats?from=${from}&to=${to}`);
  const t = s.totals;
  const maxGames = Math.max(1, ...s.rooms.map((r) => Math.max(r.games, r.bookings)));
  const refTotal = s.referrals.reduce((n, r) => n + r.n, 0);
  const expTotal = s.experience.reduce((n, r) => n + r.n, 0);
  const maxTime = Math.max(1, ...s.times.map((r) => r.games));
  const range = `${fmtDate(s.from, { month: 'short', day: 'numeric', year: 'numeric' })} - ${fmtDate(s.to, { month: 'short', day: 'numeric', year: 'numeric' })}`;

  return {
    html: `
      <div class="head"><div><h1>Stats</h1><div class="muted">${range}</div></div></div>
      <form class="panel inline" data-form="range">
        ${presets(today).map(([l, f, tt]) => `<a class="btn ${f === s.from && tt === s.to ? '' : 'btn-light'} btn-sm" href="#/stats?from=${f}&to=${tt}">${l}</a>`).join('')}
        <span style="flex:1"></span>
        <input type="date" name="from" value="${s.from}"> to <input type="date" name="to" value="${s.to}">
        <button type="submit" class="btn-light btn-sm">Show</button>
      </form>

      ${s.imported ? `<div class="notice info small">These numbers come from games run in this system. Your history from Escape Games Global
        (${num(s.imported.players)} players, ${num(s.imported.games)} games) is in <a href="#" data-act="toBefore">Before this system</a> at the bottom.</div>` : ''}
      <div class="stats">
        <div class="stat"><b>${num(t.bookings)}</b>bookings${t.cancelled ? ` <span class="muted small">(${t.cancelled} cancelled)</span>` : ''}</div>
        <div class="stat"><b>${num(t.games)}</b>games played</div>
        <div class="stat"><b>${num(t.players)}</b>players${t.avgTeam ? ` <span class="muted small">(${t.avgTeam} per team)</span>` : ''}</div>
        <div class="stat"><b>${pct(t.rate)}</b>escape rate</div>
        <div class="stat"><b>${mmss(t.avgSeconds)}</b>average escape time</div>
        <div class="stat"><b>${t.avgClues ?? '-'}</b>clues per game</div>
      </div>

      <div class="panel">
        <h2>Rooms</h2>
        <div class="table-wrap"><table class="num-table">
          <thead><tr><th>Room</th><th class="right">Bookings</th><th class="right">Games</th><th class="right">Players</th><th class="right">Team size</th><th>Escape rate</th><th class="right">Avg time</th><th class="right">Fastest</th><th class="right">Clues</th></tr></thead>
          <tbody>${s.rooms.map((r) => `
            <tr>
              <td><b>${esc(r.name)}</b></td>
              <td class="right">${num(r.bookings)} ${meter(r.bookings, maxGames, `${r.name}: ${r.bookings} bookings`)}</td>
              <td class="right">${num(r.games)}</td>
              <td class="right">${num(r.players)}</td>
              <td class="right">${r.avgTeam ?? '-'}</td>
              <td><span class="nowrap">${pct(r.rate)} ${r.rate !== null ? meter(r.rate, 100, `${r.name}: ${r.escaped} of ${r.games} escaped`) : ''}</span></td>
              <td class="right">${mmss(r.avgSeconds)}</td>
              <td class="right">${mmss(r.fastest)}</td>
              <td class="right">${r.avgClues ?? '-'}</td>
            </tr>`).join('')}
            <tr class="total"><td><b>All rooms</b></td><td class="right"><b>${num(t.bookings)}</b></td><td class="right"><b>${num(t.games)}</b></td><td class="right"><b>${num(t.players)}</b></td>
              <td class="right">${t.avgTeam ?? '-'}</td><td><b>${pct(t.rate)}</b></td><td class="right"><b>${mmss(t.avgSeconds)}</b></td><td></td><td class="right">${t.avgClues ?? '-'}</td></tr>
          </tbody></table></div>
        <p class="muted small" style="margin-top:8px">Bookings come from Resova. Games are completed games (staff test games hidden from the leaderboard are left out).</p>
      </div>

      <div class="grid2">
        <div class="panel">
          <h2>Games by day of week</h2>
          ${columns(s.weekdays.map((d) => ({ label: WEEKDAYS[d.day], value: d.games, tip: `${WEEKDAYS[d.day]}: ${d.games} games, ${d.bookings} bookings` })))}
          <details class="small"><summary>Table</summary><table><thead><tr><th>Day</th><th class="right">Games</th><th class="right">Bookings</th></tr></thead>
            <tbody>${s.weekdays.map((d) => `<tr><td>${WEEKDAYS[d.day]}</td><td class="right">${d.games}</td><td class="right">${d.bookings}</td></tr>`).join('')}</tbody></table></details>
        </div>
        <div class="panel">
          <h2>Games per month <span class="muted small" style="font-weight:400">(last 12 months)</span></h2>
          ${columns(s.monthly.map((m) => ({ label: monthName(m.month), value: m.games, tip: `${monthName(m.month)} ${m.month.slice(0, 4)}: ${m.games} games, ${m.players} players${m.rate !== null ? `, ${m.rate}% escaped` : ''}` })))}
          <details class="small"><summary>Table</summary><table><thead><tr><th>Month</th><th class="right">Games</th><th class="right">Players</th><th class="right">Escape rate</th></tr></thead>
            <tbody>${s.monthly.map((m) => `<tr><td>${monthName(m.month)} ${m.month.slice(0, 4)}</td><td class="right">${m.games}</td><td class="right">${m.players}</td><td class="right">${pct(m.rate)}</td></tr>`).join('')}</tbody></table></details>
        </div>
      </div>

      <div class="grid2">
        <div class="panel">
          <h2>Waivers</h2>
          <div class="stats" style="margin-bottom:0">
            <div class="stat"><b>${num(s.waivers.signed)}</b>waivers signed</div>
            <div class="stat"><b>${pct(s.waivers.returningPct)}</b>used returning check-in</div>
            <div class="stat"><b>${num(s.waivers.minors)}</b>minors signed for</div>
            <div class="stat"><b>${num(s.waivers.newCustomers)}</b>new customers</div>
            <div class="stat"><b>${pct(s.waivers.marketingPct)}</b>want promotions</div>
            <div class="stat"><b>${pct(s.waivers.photoPct)}</b>want the team photo</div>
          </div>
        </div>
        <div class="panel">
          <h2>Busiest start times</h2>
          ${s.times.length ? `<table class="num-table"><tbody>${s.times.map((r) => `<tr><td class="nowrap" style="width:90px">${fmtTime(r.time)}</td><td>${meter(r.games, maxTime, `${fmtTime(r.time)}: ${r.games} games`)}</td><td class="right" style="width:60px">${r.games}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No games in this period.</p>'}
        </div>
      </div>

      <div class="grid2">
        <div class="panel">
          <h2>How they heard about us</h2>
          ${refTotal ? `<table class="num-table"><tbody>${s.referrals.map((r) => `<tr><td>${esc(r.label)}</td><td style="width:40%">${meter(r.n, s.referrals[0].n, `${r.label}: ${r.n} (${Math.round((r.n / refTotal) * 100)}%)`)}</td><td class="right nowrap" style="width:90px">${r.n} <span class="muted small">${Math.round((r.n / refTotal) * 100)}%</span></td></tr>`).join('')}</tbody></table>` : '<p class="muted">No waivers in this period.</p>'}
        </div>
        <div class="panel">
          <h2>Escape room experience</h2>
          ${expTotal ? `<table class="num-table"><tbody>${s.experience.map((r) => `<tr><td>${esc(r.label)}</td><td style="width:40%">${meter(r.n, s.experience[0].n, `${r.label}: ${r.n} (${Math.round((r.n / expTotal) * 100)}%)`)}</td><td class="right nowrap" style="width:90px">${r.n} <span class="muted small">${Math.round((r.n / expTotal) * 100)}%</span></td></tr>`).join('')}</tbody></table>` : '<p class="muted">No waivers in this period.</p>'}
        </div>
      </div>

      <div class="panel">
        <h2>Game masters</h2>
        <p class="muted small">"vs. expected" compares each game master's escape rate with what the rooms they ran would predict
          (some rooms are harder than others), so it's a fairer comparison. Small numbers of games swing a lot; look at it over a few months.</p>
        ${s.gamemasters.length ? `<div class="table-wrap"><table class="num-table">
          <thead><tr><th>Game master</th><th class="right">Games</th><th>Escape rate</th><th class="right">vs. expected</th><th class="right">Avg clues</th><th class="right">Avg escape time</th></tr></thead>
          <tbody>${s.gamemasters.map((g) => `
            <tr><td><b>${esc(g.name)}</b></td><td class="right">${g.games}</td>
              <td><span class="nowrap">${pct(g.rate)} ${g.rate !== null ? meter(g.rate, 100, `${g.name}: ${g.rate}% escaped (rooms they ran average ${g.expected}%)`) : ''}</span></td>
              <td class="right nowrap">${g.vsExpected === null ? '-' : `${g.vsExpected > 0 ? '&#9650; +' : g.vsExpected < 0 ? '&#9660; ' : ''}${g.vsExpected} pts`}</td>
              <td class="right">${g.avgClues ?? '-'}</td><td class="right">${mmss(g.avgSeconds)}</td></tr>
            <tr><td colspan="6" class="small muted" style="padding-top:0">${g.rooms.map((r) => `${esc(r.room)}: ${r.rate}% of ${r.games}${r.roomRate !== null ? ` <span title="All game masters in this room">(room ${r.roomRate}%)</span>` : ''}`).join(' &middot; ')}</td></tr>`).join('')}
          </tbody></table></div>`
          : '<p class="muted">No completed games with a game master in this period. Pick the game master when completing games in the Queue.</p>'}
      </div>
      ${ratingsSection(s.ratings)}
      ${whoGetsOut(s.demographics)}
      ${importedSection(s.imported)}`,
    after() {
      const tip = document.getElementById('chart-tip') || Object.assign(document.body.appendChild(document.createElement('div')), { id: 'chart-tip', role: 'tooltip' });
      tip.hidden = true;
      const show = (el, x, y) => { tip.textContent = el.dataset.tip; tip.hidden = false; tip.style.left = `${x + 12}px`; tip.style.top = `${y + 12}px`; };
      const main = document.getElementById('main');
      main.onmousemove = (e) => { const el = e.target.closest('[data-tip]'); if (el) show(el, e.clientX, e.clientY); else tip.hidden = true; };
      main.onmouseleave = () => { tip.hidden = true; };
      main.onfocusin = (e) => { const el = e.target.closest('[data-tip]'); if (el) { const r = el.getBoundingClientRect(); show(el, r.left, r.top - 30); } };
      main.onfocusout = () => { tip.hidden = true; };
    },
    actions: {
      toBefore() { document.getElementById('before')?.scrollIntoView({ behavior: 'smooth' }); },
    },
    forms: {
      range(f) {
        const from = f.from.value, to = f.to.value;
        if (from && to) location.hash = `#/stats?from=${from}&to=${to}`;
      },
    },
  };
}
