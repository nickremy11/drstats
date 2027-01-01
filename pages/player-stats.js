// The Player stats tab (Dr. Stats only): a stat table per position, one row per player
// and season. Maths and columns are laStatRows / LA_STATS in league-analytics.js.
const STP = {
  pos: 'QB',
  years: null,              // [2026, …], newest first; null = the latest season
  weeks: { last: 0 },       // {last: n}: the last n weeks of each season (0 = all), or {set: [13, 14, …]}
  team: '',
  pid: '', who: null, was: null,   // one player: his id, {name}, and the filters to go back to
  conds: {},                // {QB: [{key, op, val}], …}
  sort: {}, limit: 50,      // sort: {QB: {key, dir}, …}
  logs: [], extras: {}, seq: 0, shift: null,
};
const STP_WEEKS = 18;
const STP_SORT = { QB: 'py', RB: 'ry', WR: 'recy', TE: 'recy' };
const stpYears = () => STP.years?.length ? STP.years : [LAV.latest];
const stpAll = () => Array.from({ length: LAV.latest - LA_FIRST_SEASON + 1 }, (_, i) => LAV.latest - i);
const stpSort = () => STP.sort[STP.pos] ||= { key: STP_SORT[STP.pos], dir: -1 };
const stpConds = () => STP.conds[STP.pos] ||= [{ key: LA_STATS[STP.pos][0].key, op: '≥', val: '' }];
function stpWeeksIn(log) {
  if (STP.weeks.set) return new Set(STP.weeks.set);
  return new Set(STP.weeks.last ? log.weeks.slice(-STP.weeks.last) : log.weeks);
}
// [13,14,15,17] → "13-15.17", for the URL and the summary
function stpRanges(ws, dash = '-', sep = '.') {
  const out = [];
  for (const w of ws) { const l = out[out.length - 1]; if (l && w === l[1] + 1) l[1] = w; else out.push([w, w]); }
  return out.map(([a, b]) => a === b ? a : a + dash + b).join(sep);
}

const stpHtml = () => `<section class="az-sg-card" id="stp-form" aria-label="Filters"></section><section class="az-sg-card" id="stp-out"></section>`;

async function stpLoad() {
  const seq = ++STP.seq, out = document.getElementById('stp-out');
  if (STP.linkAll) { STP.linkAll = false; STP.years = stpAll(); }     // a link to a player, no seasons named
  stpForm();
  out.innerHTML = loading('Adding up every game…');
  try {
    const years = [...stpYears()], bad = [];
    const [logs, extras] = await Promise.all([Promise.all(years.map(y => laFetch('log', y))),
      Promise.all(years.map(y => laFetch('extra', y).catch(() => { bad.push(y); return null; })))]);
    if (seq !== STP.seq || !document.getElementById('stp-out')) return;
    STP.logs = logs.filter(l => l.weeks.length);
    STP.extras = Object.fromEntries(years.map((y, i) => [y, extras[i]]));
    STP.bad = bad.sort();
    if (STP.pid) {             // opened from a link: find out who he is
      const l = STP.logs.find(x => x.players[STP.pid]);
      if (l) { STP.who = { name: l.players[STP.pid][0] }; STP.pos = l.players[STP.pid][1]; LAV.onState?.(); }
    }
    stpDraw();
  } catch (e) {
    if (seq === STP.seq && out.isConnected) out.innerHTML = errHtml(e);
  }
}
function stpDraw() { stpForm(); stpTable(); STP.priv?.draw(); }      // priv: private-stats.js, the owner's account only
function stpChanged() { STP.touched = true; STP.limit = 50; LAV.onState?.(); }

// ── Filters ──
function stpForm() {
  const el = document.getElementById('stp-form');
  if (!el) return;
  const years = stpYears(), all = stpAll(), ws = STP.weeks;
  const pill = (on, call, label, tip = '') => `<button class="lm-pill${on ? ' active' : ''}" aria-pressed="${on}" onclick="${call}"${tip ? ` title="${tip}"` : ''}>${label}</button>`;
  const lastY = k => years.length === k && years.every((y, i) => y === LAV.latest - i);
  const teams = [...new Set(STP.logs.flatMap(l => l.rows.map(r => r[2])))].sort();
  if (STP.team && !teams.includes(STP.team)) teams.push(STP.team);
  const cols = LA_STATS[STP.pos], opt = (v, l, on) => `<option value="${esc(v)}"${on ? ' selected' : ''}>${esc(l)}</option>`;
  const on = w => !!ws.set?.includes(w);
  el.innerHTML = `<div class="la-bar"><div class="la-pills" role="group" aria-label="Position">${LA_POS.map(p => pill(STP.pos === p, `stpPos('${p}')`, p)).join('')}</div>
      <div class="spl-find"><input class="la-search" id="stp-q" type="search" autocomplete="off" aria-label="Find a player" placeholder="Find a player" value="${esc(STP.who?.name || '')}"
        oninput="stpFind(this.value)" onfocus="stpWarm();this.select()" onkeydown="stpKey(event)" onblur="setTimeout(stpFindClose, 150)"><div class="spl-list" id="stp-list" hidden></div></div>
      ${STP.pid ? '<button class="lm-pill" onclick="stpClear()">✕ Back to everyone</button>' : ''}
      <label class="la-season">Team <select class="mrg-select" onchange="stpTeam(this.value)">${opt('', 'All teams', !STP.team)}${teams.map(t => opt(t, t, t === STP.team)).join('')}</select></label></div>
    <div class="spl-row"><span class="spl-lbl">Seasons</span><div class="la-pills">${pill(lastY(1), 'stpLast(1)', 'This season')}${pill(lastY(3), 'stpLast(3)', 'Last 3')}${pill(years.length === all.length, `stpLast(${all.length})`, `All since ${LA_FIRST_SEASON}`)}</div>
      <div class="la-pills" role="group" aria-label="Single seasons">${all.map(y => pill(years.includes(y), `stpYear(${y})`, y)).join('')}</div></div>
    <div class="spl-row"><span class="spl-lbl">Weeks</span><div class="la-pills">${pill(!ws.set && !ws.last, 'stpWeeks({last:0})', 'All')}${[4, 6, 8].map(n => pill(ws.last === n, `stpWeeks({last:${n}})`, `Last ${n}`, `The last ${n} weeks of each season chosen`)).join('')}</div>
      <div class="la-pills stp-wks" role="group" aria-label="Single weeks">${Array.from({ length: STP_WEEKS }, (_, i) => pill(on(i + 1), `stpWeek(${i + 1}, event)`, i + 1)).join('')}</div>
      <span class="az-sg-meta stp-hint">Click one, then Shift-click another for a stretch</span></div>
    <div class="la-bar la-conds" style="margin-bottom:0">${stpConds().map((c, i) => `<span class="la-cond">
      <select class="mrg-select" aria-label="Stat" onchange="stpCond(${i},'key',this.value)">${opt('g', 'Games', c.key === 'g')}${[...new Set(cols.map(x => x.group))].map(g => `<optgroup label="${g}">${cols.filter(x => x.group === g).map(x => opt(x.key, x.group === 'Fumbles' ? 'Fumbles lost' : x.label, x.key === c.key)).join('')}</optgroup>`).join('')}</select>
      <select class="mrg-select" aria-label="Comparison" onchange="stpCond(${i},'op',this.value)">${Object.keys(LAV_OPS).map(o => opt(o, o, o === c.op)).join('')}</select>
      <input class="la-search la-num" type="number" step="any" placeholder="any" aria-label="Value" value="${esc(c.val)}" oninput="stpCond(${i},'val',this.value)">
      <button class="la-x" aria-label="Remove this filter" onclick="stpCondDel(${i})">✕</button></span>`).join('')}
      <button class="lm-pill" onclick="stpCondAdd()">+ Stat filter</button></div>`;
}
function stpPos(p) {
  if (p === STP.pos) return;
  STP.pos = p;
  if (STP.pid) return stpClear();        // he only plays one
  stpDraw(); stpChanged();
}
function stpTeam(t) { STP.team = t; stpTable(); stpChanged(); }
function stpSetYears(ys) { STP.years = ys.length === 1 && ys[0] === LAV.latest ? null : ys; stpChanged(); stpLoad(); }
function stpLast(n) { stpSetYears(stpAll().slice(0, n)); }
function stpYear(y) {
  const cur = stpYears(), next = cur.includes(y) ? cur.filter(x => x !== y) : [...cur, y].sort((a, b) => b - a);
  if (next.length) stpSetYears(next);    // the last one stays on
}
function stpWeeks(w) { STP.weeks = w; STP.shift = null; stpDraw(); stpChanged(); }
// From "all" or "last n" a click starts a new choice; after that it adds or removes.
function stpWeek(w, e) {
  const cur = STP.weeks.set || [];
  let next;
  if (e?.shiftKey && STP.shift) {
    const [a, b] = [STP.shift, w].sort((x, y) => x - y);
    next = [...new Set([...cur, ...Array.from({ length: b - a + 1 }, (_, i) => a + i)])];
  } else next = cur.includes(w) ? cur.filter(x => x !== w) : [...cur, w];
  STP.shift = w;
  STP.weeks = next.length && next.length < STP_WEEKS ? { set: next.sort((x, y) => x - y) } : { last: 0 };
  stpDraw(); stpChanged();
}
function stpCond(i, k, v) { stpConds()[i][k] = v; stpTable(); stpChanged(); }
function stpCondAdd() { stpConds().push({ key: 'g', op: '≥', val: '' }); stpForm(); }
function stpCondDel(i) { stpConds().splice(i, 1); stpDraw(); stpChanged(); }

// ── One player ──
// The search covers every season, so the other files load once it's used.
async function stpWarm() {
  if (STP.every) return;
  STP.every = STP.logs;
  const got = (await Promise.all(stpAll().map(y => laFetch('log', y).catch(() => null))));
  STP.every = got.every(Boolean) ? got : null;
  STP.names = got.filter(Boolean);
  const q = document.getElementById('stp-q');
  if (q && q === document.activeElement && q.value !== (STP.who?.name || '')) stpFind(q.value);
}
function stpMatches(q) {
  const key = normName(q), seen = {};
  if (key.length < 2) return [];
  for (const l of STP.names || STP.logs) for (const [pid, [name, pos]] of Object.entries(l.players)) {
    if (!normName(name).includes(key)) continue;
    const m = seen[pid] ||= { pid, name, pos, n: 0, from: l.season, to: l.season };
    m.from = Math.min(m.from, l.season); m.to = Math.max(m.to, l.season);
    for (const g of laSplitIndex(l).by[pid] || []) m.n += g.snap;
  }
  return Object.values(seen).sort((a, b) => b.n - a.n).slice(0, 8);
}
function stpFind(q) {
  const list = document.getElementById('stp-list');
  list.hidden = normName(q).length < 2;
  list.innerHTML = stpMatches(q).map(m => `<button type="button" onmousedown="event.preventDefault()" onclick="stpPick(${jsArg(m.pid)})">${lavChip(m.pos)} ${esc(m.name)} <span class="az-sg-meta">${m.from === m.to ? m.to : `${m.from}–${m.to}`}</span></button>`).join('')
    || `<p class="az-sg-note">${STP.names ? `Nobody by that name since ${LA_FIRST_SEASON}.` : 'Looking through every season…'}</p>`;
}
function stpKey(e) {
  if (e.key === 'Escape') stpFindClose();
  if (e.key === 'ArrowDown') { e.preventDefault(); document.querySelector('#stp-list button')?.focus(); }
  if (e.key === 'Enter') { const m = stpMatches(e.target.value)[0]; if (m) stpPick(m.pid); }
}
function stpFindClose() {
  const list = document.getElementById('stp-list');
  if (list && !list.contains(document.activeElement)) list.hidden = true;
}
// Every season and team of his; clearing him brings the old filters back.
function stpPick(pid) {
  STP.was ||= { years: STP.years, team: STP.team };
  STP.pid = pid; STP.team = ''; STP.sort.touched = false;
  stpSetYears(stpAll());
}
function stpClear() {
  Object.assign(STP, { pid: '', who: null, ...(STP.was || { years: null }), was: null });
  stpChanged(); stpLoad();
}

// ── The table ──
function stpTable() {
  const out = document.getElementById('stp-out');
  if (!out) return;
  const cols = LA_STATS[STP.pos], by = Object.fromEntries(cols.map(c => [c.key, c])), s = stpSort();
  const val = (r, k) => k === 'g' ? r.g : k === 'season' ? r.season : laStatVal(by[k], r.t);
  const conds = stpConds().filter(c => c.val !== '' && isFinite(c.val) && (c.key === 'g' || by[c.key]));
  const all = laStatRows(STP.logs, STP.extras, { pos: STP.pos, team: STP.team, pid: STP.pid, weeksIn: stpWeeksIn });
  STP.priv?.add(all);
  const rows = all.filter(r => conds.every(c => { const v = val(r, c.key); return v != null && LAV_OPS[c.op](v, Number(c.val)); }));
  // A 3-attempt day would top every rate: under a fifth of the season's most goes last.
  const most = {}, n = by[s.key]?.n;
  if (n && !STP.pid) for (const r of all) most[r.season] = Math.max(most[r.season] || 0, n(r.t));
  const few = r => n && !STP.pid && n(r.t) < most[r.season] / 5;
  const main = r => val(r, STP_SORT[STP.pos]) || 0;
  rows.sort((a, b) => {
    if (s.key === 'name' || s.key === 'team') return a[s.key].localeCompare(b[s.key]) * s.dir || b.season - a.season;
    const x = val(a, s.key), y = val(b, s.key);
    return few(a) - few(b) || (x == null) - (y == null) || (x - y) * s.dir || main(b) - main(a);
  });
  if (STP.pid && !STP.sort.touched) rows.sort((a, b) => b.season - a.season);
  const th = (k, l, tip, cls = '') => { const cur = s.key === k && !(STP.pid && !STP.sort.touched); return `<th class="${cls}" aria-sort="${cur ? (s.dir < 0 ? 'descending' : 'ascending') : 'none'}" title="${esc(tip)}"><button class="stp-th" onclick="stpSortBy('${k}')">${l}${cur ? (s.dir < 0 ? ' ▾' : ' ▴') : ''}</button></th>`; };
  const groups = [...new Set(cols.map(c => c.group))], first = new Set(groups.map(g => cols.find(c => c.group === g).key));
  const ws = STP.weeks, weekText = ws.set ? `week${ws.set.length > 1 ? 's' : ''} ${stpRanges(ws.set, '–', ', ')}` : ws.last ? `last ${ws.last} weeks of each season` : 'every week';
  const extra = { QB: 'ADOT, CPOE, first downs, red zone, sack % and scrambles', RB: 'ADOT, RYOE, first downs and red zone' }[STP.pos] || 'ADOT, first downs and red zone';
  const lag = STP.logs.filter(l => STP.extras[l.season] && STP.extras[l.season].weeks.length < l.weeks.length).map(l => l.season);
  out.innerHTML = `<div class="az-sg-hdr"><h2>${STP.who ? esc(STP.who.name) : `${STP.pos} stats`}</h2><span class="az-sg-meta" aria-live="polite">${stpRanges([...stpYears()].reverse(), '–', ', ')} · ${weekText}${STP.team ? ` · ${esc(STP.team)}` : ''} · ${rows.length} ${STP.pid ? `season${rows.length === 1 ? '' : 's'}` : `row${rows.length === 1 ? '' : 's'}`}${rows.length < all.length ? ` (${all.length - rows.length} hidden by your stat filters)` : ''}</span></div>
    <div class="az-sg-scroll stp-scroll"><table class="az-sg la-t stp-t"><thead>
      <tr class="stp-g"><th class="stp-n"></th><th class="stp-who"></th><th colspan="3"></th>${groups.map(g => `<th class="stp-1" colspan="${cols.filter(c => c.group === g).length}">${g}</th>`).join('')}</tr>
      <tr><th class="stp-n" title="Place in the current sort">#</th>${th('name', 'Player', 'Player', 'la-l stp-who')}${th('season', 'Year', 'Season')}${th('team', 'Team', 'The team or teams he played for in these weeks')}${th('g', 'G', 'Games played on offense')}${cols.map(c => th(c.key, c.label, c.tip, first.has(c.key) ? 'stp-1' : '')).join('')}</tr></thead>
    <tbody>${rows.slice(0, STP.limit).map((r, i) => `<tr><td class="stp-n">${i + 1}</td><td class="la-l stp-who">${STP.pid ? esc(r.name) : `<button class="la-name" title="Every season of his" onclick="stpPick(${jsArg(r.pid)})">${esc(r.name)}</button>`}</td><td>${r.season}</td><td>${lavTeam(r.team)}</td><td>${r.g}</td>${cols.map(c => {
      const v = laStatVal(c, r.t);
      return `<td class="${first.has(c.key) ? 'stp-1' : ''}${c.key === s.key ? ' stp-on' : ''}">${v == null ? '–' : (v < 0 ? '−' : v > 0 && c.sign ? '+' : '') + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: c.dp, maximumFractionDigits: c.dp }) + (c.pct ? '%' : '')}</td>`; }).join('')}</tr>`).join('')
      || `<tr><td class="la-l" colspan="${cols.length + 5}">${STP.pid ? 'No games in these seasons and weeks.' : 'No player matches. Try fewer filters or more weeks.'}</td></tr>`}</tbody></table></div>
    ${rows.length > STP.limit ? `<div><button class="lm-pill" style="margin-top:10px" onclick="STP.limit+=100;stpTable()">Show more (${rows.length - STP.limit} left)</button></div>` : ''}
    ${STP.bad?.length ? `<p class="spl-warn" role="status" style="margin-top:10px">Some columns (${extra}) couldn't be loaded for ${STP.bad.join(', ')}. Refresh to try again.</p>` : ''}
    <p class="az-sg-note">Regular season only. Click a name for all his seasons, a heading to sort.${n && !STP.pid ? ' When you sort by a rate, players with little volume go to the bottom.' : ''}${lag.length ? ` The newest week of ${lag.join(', ')} isn't in ${extra} yet; it usually arrives within a day.` : ''}
${STP.pos === 'RB' ? (ws.set || ws.last || STP.team ? ' RYOE here only covers his games with 10 or more carries; the full season counts them all.' : ' RYOE is only published for regular runners.') : ''}
      Source for ${extra}: <a href="https://github.com/nflverse/nflverse-data" target="_blank" rel="noopener">nflverse</a>, <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>, totaled by game here.</p>`;
}
function stpSortBy(k) {
  const s = stpSort(), fresh = STP.pid && !STP.sort.touched;
  if (s.key === k && !fresh) s.dir *= -1; else Object.assign(s, { key: k, dir: k === 'name' || k === 'team' ? 1 : -1 });
  STP.sort.touched = !!STP.pid;
  stpTable(); stpChanged();
}

// The sort and stat filters in a link, for the columns this account has.
function stpReadCols(q) {
  const keys = new Set(['g', 'season', 'name', 'team', ...LA_STATS[STP.pos].map(c => c.key)]);
  const cs = (q.get('min') || '').split('_').map(x => x.split('~')).filter(([k, o, v]) => keys.has(k) && { ge: 1, le: 1, gt: 1, lt: 1, eq: 1 }[o] && v !== '' && isFinite(v)).map(([k, o, v]) => ({ key: k, op: { ge: '≥', le: '≤', gt: '>', lt: '<', eq: '=' }[o], val: v }));
  if (cs.length) STP.conds[STP.pos] = cs;
  const [sk, up] = (q.get('sort') || '').split('~');
  if (keys.has(sk)) STP.sort[STP.pos] = { key: sk, dir: up ? 1 : -1 };
}

LAV_TABS.push({ key: 'stats', label: 'Player stats', own: true, noLeague: true, draw: stpHtml, after: stpLoad,
  url: () => ({ pos: STP.pos !== 'QB' && STP.pos, yrs: (STP.years || STP.pid) && stpRanges([...stpYears()].reverse()), wks: STP.weeks.set ? stpRanges(STP.weeks.set) : STP.weeks.last && `last${STP.weeks.last}`, team: STP.team, p: STP.pid,
    min: stpConds().filter(c => c.val !== '').map(c => c.key + ({ '≥': '~ge~', '≤': '~le~', '>': '~gt~', '<': '~lt~', '=': '~eq~' })[c.op] + c.val).join('_'),
    sort: (stpSort().key !== STP_SORT[STP.pos] || stpSort().dir > 0) && stpSort().key + (stpSort().dir > 0 ? '~up' : '') }),
  read(q) {
    if (q.get('tab') !== 'stats') return;
    const list = (s, lo, hi) => [...new Set((s || '').split('.').flatMap(x => { const [a, b = a] = x.split('-').map(Number); return a && b - a < 40 ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : []; }))].filter(n => n >= lo && n <= hi);
    if (LA_POS.includes(q.get('pos'))) STP.pos = q.get('pos');
    const ys = list(q.get('yrs'), LA_FIRST_SEASON, new Date().getFullYear()).sort((a, b) => b - a), ws = list(q.get('wks'), 1, STP_WEEKS).sort((a, b) => a - b), last = /^last(\d+)$/.exec(q.get('wks') || '');
    if (ys.length) STP.years = ys;
    if (last) STP.weeks = { last: Math.min(STP_WEEKS, +last[1]) }; else if (ws.length) STP.weeks = { set: ws };
    if (/^[A-Z]{2,3}$/.test(q.get('team') || '')) STP.team = q.get('team');
    if (/^\w+$/.test(q.get('p') || '')) STP.pid = q.get('p');
    STP.linkAll = !!STP.pid && !ys.length;
    STP.q = q;
    stpReadCols(q);
  } });
