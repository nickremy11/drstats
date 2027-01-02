// The Player stats tab (Dr. Stats only): passing, rushing and receiving tables, one
// row per player and season, for any positions. Maths and columns are laStatRows / LA_STATS in league-analytics.js.
const STP = {
  table: 'pass',            // 'pass' | 'rush' | 'rec'
  pos: null,                // ['WR', 'TE'], null = every position
  years: null,              // [2026, …], newest first; null = the latest season
  weeks: { last: 0 },       // {last: n}: the last n weeks of each season (0 = all), or {set: [13, 14, …]}
  team: '',
  pids: [], who: {}, was: null,    // the players being compared: their ids, {id: name}, and the filters to go back to
  conds: {},                // {pass: [{key, op, val}], …}
  sort: {}, limit: 50,      // sort: {pass: {key, dir}, …}
  logs: [], extras: {}, seq: 0, shift: null,
  fp: null,                 // the scoring of PPG and xPPG: 'base' or a league id; null = the league being viewed, else the baseline
  xfps: {}, leagues: () => [], viewing: () => '',     // the host fills the last two in: [{id, name, scoring}], the league open on the other tabs
  exp: null,                // [1, 2]: years of his career, STP_EXP = that or later; null = any
  menu: null,               // the open dropdown: 'pos' | 'yrs' | 'exp' | 'wks'
};
const STP_WEEKS = 18, STP_EXP = 11;
const stpExpText = () => stpRanges(STP.exp, '–', ', ').replace(new RegExp(STP_EXP + '$'), STP_EXP + '+');
// The superflex baseline's scoring, or a league's own.
const STP_BASE = { id: 'base', name: 'Baseline', scoring: LA_BASELINES.sf.scoring };
const stpScoring = () => STP.leagues().find(l => l.id === (STP.fp || STP.viewing())) || STP_BASE;
function stpSetFp(id) { STP.fp = id; stpTable(); stpChanged(); }
const STP_TABLES = { pass: 'Passing', rush: 'Rushing', rec: 'Receiving' };
const STP_SORT = { pass: 'py', rush: 'ry', rec: 'recy' };
const STP_HOME = { QB: 'pass', RB: 'rush', WR: 'rec', TE: 'rec' };      // the table to open a player in
const stpYears = () => STP.years?.length ? STP.years : [LAV.latest];
const stpAll = () => Array.from({ length: LAV.latest - LA_FIRST_SEASON + 1 }, (_, i) => LAV.latest - i);
const stpSort = () => STP.sort[STP.table] ||= { key: STP_SORT[STP.table], dir: -1 };
const stpConds = () => STP.conds[STP.table] ||= [{ key: LA_STATS[STP.table].find(c => c.group !== LA_FP).key, op: '≥', val: '' }];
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
    const years = [...stpYears()], bad = [], badX = [];
    const [logs, extras, xfps] = await Promise.all([Promise.all(years.map(y => laFetch('log', y))),
      Promise.all(years.map(y => laFetch('extra', y).catch(() => { bad.push(y); return null; }))),
      Promise.all(years.map(y => laFetch('xfp', y).catch(() => { badX.push(y); return null; })))]);
    if (seq !== STP.seq || !document.getElementById('stp-out')) return;
    STP.logs = logs.filter(l => l.weeks.length);
    STP.extras = Object.fromEntries(years.map((y, i) => [y, extras[i]]));
    STP.xfps = Object.fromEntries(years.map((y, i) => [y, xfps[i]]));
    STP.bad = bad.sort(); STP.badX = badX.sort();
    for (const pid of STP.pids.filter(p => !STP.who[p])) {      // opened from a link: find out who they are
      const l = STP.logs.find(x => x.players[pid]);
      if (l) { STP.who[pid] = l.players[pid][0]; if (STP.guess) STP.table = STP_HOME[l.players[pid][1]]; LAV.onState?.(); }
      STP.guess = false;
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
  const cols = LA_STATS[STP.table], opt = (v, l, on) => `<option value="${esc(v)}"${on ? ' selected' : ''}>${esc(l)}</option>`;
  const on = w => !!ws.set?.includes(w), find = STP.pids.length ? 'Add a player to compare' : 'Find a player';
  // A dropdown: what's chosen on the button, whole choices (they close it) over single ones.
  const menu = (k, label, now, presets, singles, hint = '') => { const open = STP.menu === k; return `<div class="la-season stp-dd"><span id="stp-l-${k}">${label}</span>
      <button class="mrg-select stp-dd-btn" id="stp-b-${k}" aria-expanded="${open}" aria-labelledby="stp-l-${k} stp-b-${k}" onclick="stpMenu('${k}')"><span>${now}</span> ▾</button>
      ${open ? `<div class="stp-dd-box" role="group" aria-labelledby="stp-l-${k}"><div class="la-pills">${presets}</div><div class="la-pills stp-dd-one">${singles}</div>${hint}</div>` : ''}</div>`; };
  const whole = (on, call, label, tip) => pill(on, `STP.menu=null;${call}`, label, tip);
  const held = el.contains(document.activeElement) && document.activeElement.closest('.stp-dd') ? document.activeElement : null;
  const nowYrs = years.length === all.length ? `All since ${LA_FIRST_SEASON}` : stpRanges([...years].reverse(), '–', ', ');
  el.innerHTML = `<div class="la-bar"><div class="la-pills" role="group" aria-label="Table">${Object.entries(STP_TABLES).map(([k, l]) => pill(STP.table === k, `stpTab('${k}')`, l)).join('')}</div>
      <div class="spl-find"><input class="la-search" id="stp-q" type="search" autocomplete="off" aria-label="${find}" placeholder="${find}"
        oninput="stpFind(this.value)" onfocus="stpWarm();this.select()" onkeydown="stpKey(event)" onblur="setTimeout(stpFindClose, 150)"><div class="spl-list" id="stp-list" hidden></div></div></div>
    ${STP.pids.length ? `<div class="la-bar"><div class="la-pills" role="group" aria-label="Players compared">${STP.pids.map(p => `<button class="lm-pill active" aria-label="Remove ${esc(STP.who[p] || 'this player')}" title="Remove" onclick="stpDrop(${jsArg(p)})">${esc(STP.who[p] || '…')} ✕</button>`).join('')}</div><button class="lm-pill" onclick="stpClear()">Back to everyone</button></div>` : ''}
    <div class="la-bar">${STP.pids.length ? '' : menu('pos', 'Position', STP.pos ? STP.pos.join(', ') : 'All', whole(!STP.pos, 'stpPos()', 'All positions'), LA_POS.map(p => pill(!!STP.pos?.includes(p), `stpPos('${p}')`, p)).join(''))}
      ${menu('yrs', 'Seasons', nowYrs, whole(lastY(1), 'stpLast(1)', 'This season') + whole(lastY(3), 'stpLast(3)', 'Last 3') + whole(years.length === all.length, `stpLast(${all.length})`, `All since ${LA_FIRST_SEASON}`),
        all.map(y => pill(years.includes(y), `stpYear(${y})`, y)).join(''))}
      ${menu('exp', 'Career year', STP.exp ? stpExpText() : 'Any', whole(!STP.exp, 'stpExp()', 'Any') + whole(STP.exp?.join() === '1,2,3', 'stpExp([1,2,3])', 'First 3'),
        Array.from({ length: STP_EXP }, (_, i) => pill(!!STP.exp?.includes(i + 1), `stpExp(${i + 1})`, i + 1 === STP_EXP ? STP_EXP + '+' : i + 1, i ? '' : 'Rookie season')).join(''), '<p class="az-sg-meta stp-hint2">1 = rookie season. Counts from his first year on an NFL roster, even if he missed it.</p>')}
      ${menu('wks', 'Weeks', ws.set ? stpRanges(ws.set, '–', ', ') : ws.last ? `Last ${ws.last}` : 'All', whole(!ws.set && !ws.last, 'stpWeeks({last:0})', 'All') + [4, 6, 8].map(n => whole(ws.last === n, `stpWeeks({last:${n}})`, `Last ${n}`, `The last ${n} weeks of each season chosen`)).join(''),
        Array.from({ length: STP_WEEKS }, (_, i) => pill(on(i + 1), `stpWeek(${i + 1}, event)`, i + 1)).join(''), '<p class="az-sg-meta stp-hint">Click one, then Shift-click another for a stretch</p>')}
      <label class="la-season">Team <select class="mrg-select" onchange="stpTeam(this.value)">${opt('', 'All teams', !STP.team)}${teams.map(t => opt(t, t, t === STP.team)).join('')}</select></label>
      <label class="la-season" title="Prices PPG and xPPG">Scoring <select class="mrg-select stp-fp" onchange="stpSetFp(this.value)">${opt('base', STP_BASE.name, stpScoring() === STP_BASE)}${STP.leagues().length ? `<optgroup label="Your leagues">${STP.leagues().map(l => opt(l.id, l.name, l.id === stpScoring().id)).join('')}</optgroup>` : ''}</select></label></div>
    <div class="la-bar la-conds" style="margin-bottom:0">${stpConds().map((c, i) => `<span class="la-cond">
      <select class="mrg-select" aria-label="Stat" onchange="stpCond(${i},'key',this.value)">${opt('g', 'Games', c.key === 'g')}${[...new Set(cols.map(x => x.group))].map(g => `<optgroup label="${g}">${cols.filter(x => x.group === g).map(x => opt(x.key, x.group === 'Fumbles' ? 'Fumbles lost' : x.label, x.key === c.key)).join('')}</optgroup>`).join('')}</select>
      <select class="mrg-select" aria-label="Comparison" onchange="stpCond(${i},'op',this.value)">${Object.keys(LAV_OPS).map(o => opt(o, o, o === c.op)).join('')}</select>
      <input class="la-search la-num" type="number" step="any" placeholder="any" aria-label="Value" value="${esc(c.val)}" oninput="stpCond(${i},'val',this.value)">
      <button class="la-x" aria-label="Remove this filter" onclick="stpCondDel(${i})">✕</button></span>`).join('')}
      <button class="lm-pill" onclick="stpCondAdd()">+ Stat filter</button></div>`;
  // The form was just redrawn: put the keyboard back where it was, or on the closed menu's button.
  if (held) ([...el.querySelectorAll('.stp-dd button')].find(b => b.getAttribute('onclick') === held.getAttribute('onclick')) || document.getElementById(held.closest('.stp-dd').querySelector('.stp-dd-btn').id))?.focus();
}
function stpMenu(k) { STP.menu = STP.menu === k ? null : k; stpForm(); }
document.addEventListener('pointerdown', e => { if (STP.menu && !e.target.closest?.('.stp-dd')) { STP.menu = null; document.querySelectorAll('.stp-dd-box').forEach(b => b.remove()); document.querySelectorAll('.stp-dd-btn').forEach(b => b.setAttribute('aria-expanded', 'false')); } });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && STP.menu) stpMenu(STP.menu); });
function stpTab(k) { STP.table = k; STP.sort.touched = false; stpDraw(); stpChanged(); }
// From "all" a click picks one; after that it adds or removes, like the weeks.
function stpPos(p) {
  const cur = STP.pos || [], next = !p ? [] : cur.includes(p) ? cur.filter(x => x !== p) : LA_POS.filter(x => x === p || cur.includes(x));
  STP.pos = next.length && next.length < LA_POS.length ? next : null;
  stpDraw(); stpChanged();
}
function stpExp(v) {
  const cur = STP.exp || [], next = !v ? [] : Array.isArray(v) ? v : cur.includes(v) ? cur.filter(x => x !== v) : [...cur, v].sort((a, b) => a - b);
  STP.exp = next.length && next.length < STP_EXP ? next : null;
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

// ── Picking players ──
// The search covers every season, so the other files load once it's used.
async function stpWarm() {
  if (STP.every) return;
  STP.every = STP.logs;
  const got = (await Promise.all(stpAll().map(y => laFetch('log', y).catch(() => null))));
  STP.every = got.every(Boolean) ? got : null;
  STP.names = got.filter(Boolean);
  const q = document.getElementById('stp-q');
  if (q && q === document.activeElement && q.value) stpFind(q.value);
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
  list.innerHTML = stpMatches(q).map(m => `<button type="button" onmousedown="event.preventDefault()" onclick="stpPick(${jsArg(m.pid)}, ${jsArg(m.name)}, '${m.pos}')">${lavChip(m.pos)} ${esc(m.name)} <span class="az-sg-meta">${m.from === m.to ? m.to : `${m.from}–${m.to}`}</span></button>`).join('')
    || `<p class="az-sg-note">${STP.names ? `Nobody by that name since ${LA_FIRST_SEASON}.` : 'Looking through every season…'}</p>`;
}
function stpKey(e) {
  if (e.key === 'Escape') stpFindClose();
  if (e.key === 'ArrowDown') { e.preventDefault(); document.querySelector('#stp-list button')?.focus(); }
  if (e.key === 'Enter') { const m = stpMatches(e.target.value)[0]; if (m) stpPick(m.pid, m.name, m.pos); }
}
function stpFindClose() {
  const list = document.getElementById('stp-list');
  if (list && !list.contains(document.activeElement)) list.hidden = true;
}
// The first player shows every season and team of his, and going back to everyone restores
// the old filters. From the search he opens in his position's table, from a row in the one
// you're reading. Anyone after that is added to the table as it stands.
function stpPick(pid, name, pos) {
  if (STP.pids.includes(pid)) return stpForm();
  STP.who[pid] = name;
  STP.pids = [...STP.pids, pid];
  if (STP.pids.length > 1) { stpDraw(); return stpChanged(); }
  if (pos) STP.table = STP_HOME[pos];
  STP.was ||= { years: STP.years, team: STP.team };
  STP.team = ''; STP.sort.touched = false;
  stpSetYears(stpAll());
}
function stpDrop(pid) {
  STP.pids = STP.pids.filter(p => p !== pid);
  if (!STP.pids.length) return stpClear();
  stpDraw(); stpChanged();
}
function stpClear() {
  Object.assign(STP, { pids: [], ...(STP.was || { years: null }), was: null });
  stpChanged(); stpLoad();
}

// ── The table ──
function stpTable() {
  const out = document.getElementById('stp-out');
  if (!out) return;
  const cols = LA_STATS[STP.table], by = Object.fromEntries(cols.map(c => [c.key, c])), s = stpSort();
  const val = (r, k) => k === 'g' ? r.g : k === 'season' ? r.season : k === 'exp' ? r.exp : laStatVal(by[k], r.t);
  const conds = stpConds().filter(c => c.val !== '' && isFinite(c.val) && (c.key === 'g' || by[c.key]));
  const picked = STP.pids.length, many = picked > 1;      // players picked out, or everyone
  const every = laStatRows(STP.logs, STP.extras, { table: STP.table, pos: picked ? null : STP.pos, team: STP.team, pids: STP.pids, weeksIn: stpWeeksIn, scoring: stpScoring().scoring, xfps: STP.xfps });
  STP.priv?.add(every);
  const all = STP.exp ? every.filter(r => STP.exp.includes(Math.min(r.exp, STP_EXP))) : every;
  const rows = all.filter(r => conds.every(c => { const v = val(r, c.key); return v != null && LAV_OPS[c.op](v, Number(c.val)); }));
  // A 3-attempt day would top every rate: under a fifth of the season's most goes last.
  const most = {}, n = by[s.key]?.n;
  if (n && !picked) for (const r of every) most[r.season] = Math.max(most[r.season] || 0, n(r.t));
  const few = r => n && !picked && n(r.t) < most[r.season] / 5;
  const main = r => val(r, STP_SORT[STP.table]) || 0;
  rows.sort((a, b) => {
    if (s.key === 'name' || s.key === 'team' || s.key === 'pos') return a[s.key].localeCompare(b[s.key]) * s.dir || b.season - a.season || main(b) - main(a);
    const x = val(a, s.key), y = val(b, s.key);
    return few(a) - few(b) || (x == null) - (y == null) || (x - y) * s.dir || main(b) - main(a);
  });
  const byYear = picked && !STP.sort.touched;
  // Picked by career year, the players' seasons line up by that instead.
  const block = STP.exp && many ? 'exp' : 'season';
  if (byYear) rows.sort((a, b) => block === 'exp' ? a.exp - b.exp : b.season - a.season);
  const th = (k, l, tip, cls = '') => { const cur = s.key === k && !byYear; return `<th class="${cls}" aria-sort="${cur ? (s.dir < 0 ? 'descending' : 'ascending') : 'none'}" title="${esc(tip)}"><button class="stp-th" onclick="stpSortBy('${k}')">${l}${cur ? (s.dir < 0 ? ' ▾' : ' ▴') : ''}</button></th>`; };
  // Someone left out may just have been in that year before our seasons start.
  const rookie = Object.assign({}, ...Object.values(STP.extras).map(f => f?.rookie)), one = STP.exp?.length === 1 && STP.exp[0] < STP_EXP && STP.exp[0];
  const none = STP.pids.filter(p => !all.some(r => r.pid === p)).map(p => (STP.who[p] || 'one player') + (one && rookie[p] ? ` (his year ${one} ${rookie[p] + one - 1 > LAV.latest ? 'will be' : 'was'} ${rookie[p] + one - 1})` : ''));
  const groups = [...new Set(cols.map(c => c.group))], first = new Set(groups.map(g => cols.find(c => c.group === g).key));
  const ws = STP.weeks, weekText = ws.set ? `week${ws.set.length > 1 ? 's' : ''} ${stpRanges(ws.set, '–', ', ')}` : ws.last ? `last ${ws.last} weeks of each season` : 'every week';
  const extra = { pass: 'career year, ADOT, CPOE, first downs, sack % and scrambles', rush: 'career year, RYOE, first downs, red zone and 10+ yard runs', rec: 'career year, ADOT, first downs, red zone and 20+ yard receptions' }[STP.table];
  const lag = STP.logs.filter(l => STP.extras[l.season] && STP.extras[l.season].weeks.length < l.weeks.length).map(l => l.season);
  const lagX = STP.logs.filter(l => STP.xfps[l.season] && STP.xfps[l.season].weeks.length < l.weeks.length).map(l => l.season);
  out.innerHTML = `<div class="az-sg-hdr"><h2>${picked === 1 ? `${esc(STP.who[STP.pids[0]] || '')}: ${STP_TABLES[STP.table].toLowerCase()}` : many ? `${STP_TABLES[STP.table]}: ${picked} players` : `${STP_TABLES[STP.table]} stats`}</h2><span class="az-sg-meta" aria-live="polite">${stpRanges([...stpYears()].reverse(), '–', ', ')} · ${weekText}${STP.pos && !picked ? ` · ${STP.pos.join(', ')}` : ''}${STP.exp ? ` · career year ${stpExpText()}` : ''}${STP.team ? ` · ${esc(STP.team)}` : ''} · ${rows.length} ${picked === 1 ? `season${rows.length === 1 ? '' : 's'}` : `row${rows.length === 1 ? '' : 's'}`}${rows.length < all.length ? ` (${all.length - rows.length} hidden by your stat filters)` : ''}</span></div>
    <div class="az-sg-scroll stp-scroll"><table class="az-sg la-t stp-t"><thead>
      <tr class="stp-g"><th class="stp-n"></th><th class="stp-who"></th><th colspan="5"></th>${groups.map(g => `<th class="stp-1" colspan="${cols.filter(c => c.group === g).length}">${g}</th>`).join('')}</tr>
      <tr><th class="stp-n" title="Place in the current sort">#</th>${th('name', 'Player', 'Player', 'la-l stp-who')}${th('pos', 'Pos', 'Position')}${th('season', 'Year', 'Season')}${th('exp', 'NFL yr', 'The year of his career: 1 = rookie season, from his first year on an NFL roster')}${th('team', 'Team', 'The team or teams he played for in these weeks')}${th('g', 'G', 'Games played on offense')}${cols.map(c => th(c.key, c.label, c.tip, first.has(c.key) ? 'stp-1' : '')).join('')}</tr></thead>
    <tbody>${rows.slice(0, STP.limit).map((r, i) => `<tr${many && byYear && i && r[block] !== rows[i - 1][block] ? ' class="stp-yr"' : ''}><td class="stp-n">${i + 1}</td><td class="la-l stp-who">${picked ? esc(r.name) : `<button class="la-name" title="Every season of his" onclick="stpPick(${jsArg(r.pid)}, ${jsArg(r.name)})">${esc(r.name)}</button>`}</td><td>${lavChip(r.pos)}</td><td>${r.season}</td><td>${r.exp ?? '–'}</td><td>${lavTeam(r.team)}</td><td>${r.g}</td>${cols.map(c => {
      const v = laStatVal(c, r.t);
      return `<td class="${first.has(c.key) ? 'stp-1' : ''}${c.key === s.key ? ' stp-on' : ''}">${v == null ? '–' : (v < 0 ? '−' : v > 0 && c.sign ? '+' : '') + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: c.dp, maximumFractionDigits: c.dp }) + (c.pct ? '%' : '')}</td>`; }).join('')}</tr>`).join('')
      || `<tr><td class="la-l" colspan="${cols.length + 7}">${picked ? `No ${STP_TABLES[STP.table].toLowerCase()} stats in these seasons and weeks.` : 'No player matches. Try fewer filters or more weeks.'}</td></tr>`}</tbody></table></div>
    ${rows.length > STP.limit ? `<div><button class="lm-pill" style="margin-top:10px" onclick="STP.limit+=100;stpTable()">Show more (${rows.length - STP.limit} left)</button></div>` : ''}
    ${STP.bad?.length ? `<p class="spl-warn" role="status" style="margin-top:10px">Some columns (${extra}) couldn't be loaded for ${STP.bad.join(', ')}. Refresh to try again.</p>` : ''}
    ${STP.badX?.length ? `<p class="spl-warn" role="status" style="margin-top:10px">Expected points couldn't be loaded for ${STP.badX.join(', ')}. Refresh to try again.</p>` : ''}
    ${none.length && (many ? rows.length : one) ? `<p class="az-sg-note">No ${STP_TABLES[STP.table].toLowerCase()} stats here for ${esc(none.join(', '))}.</p>` : ''}
    <p class="az-sg-note">Regular season only. ${picked ? 'Search to add a player, click a heading to sort.' : 'Click a name for all his seasons, a heading to sort.'}${n && !picked ? ' When you sort by a rate, players with little volume go to the bottom.' : ''}${lag.length ? ` The newest week of ${lag.join(', ')} isn't in ${extra} yet; it usually arrives within a day.` : ''}
${STP.table === 'rush' ? (ws.set || ws.last || STP.team ? ' RYOE here only covers his games with 10 or more carries; the full season counts them all.' : ' RYOE is only published for regular runners.') : ''}
      Source for ${extra}: <a href="https://github.com/nflverse/nflverse-data" target="_blank" rel="noopener">nflverse</a>, <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>, totaled by game here.</p>
    <p class="az-sg-note">PPG and xPPG use ${stpScoring() === STP_BASE ? 'the baseline scoring: full PPR, +0.5 per catch for TEs, 6-point passing TDs, −3 per interception' : `${esc(stpScoring().name)} scoring`}. xPPG prices an average player's catches, yards, touchdowns, first downs and interceptions on the same throws and carries; fumbles, sacks and yardage bonuses only count in PPG. It shows who got the work, not who is sure to bounce back.
      Expected stats: <a href="https://github.com/ffverse/ffopportunity" target="_blank" rel="noopener">ffopportunity</a>, <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener">CC BY-SA 4.0</a>, first downs adjusted to Sleeper's definition.${lagX.length ? ` The newest week of ${lagX.join(', ')} isn't in yet.` : ''}</p>`;
}
function stpSortBy(k) {
  const s = stpSort(), fresh = STP.pids.length && !STP.sort.touched;
  if (s.key === k && !fresh) s.dir *= -1; else Object.assign(s, { key: k, dir: k === 'name' || k === 'team' || k === 'pos' ? 1 : -1 });
  STP.sort.touched = !!STP.pids.length;
  stpTable(); stpChanged();
}

// The sort and stat filters in a link, for the columns this account has.
function stpReadCols(q) {
  const keys = new Set(['g', 'season', 'exp', 'name', 'team', 'pos', ...LA_STATS[STP.table].map(c => c.key)]);
  const cs = (q.get('min') || '').split('_').map(x => x.split('~')).filter(([k, o, v]) => keys.has(k) && { ge: 1, le: 1, gt: 1, lt: 1, eq: 1 }[o] && v !== '' && isFinite(v)).map(([k, o, v]) => ({ key: k, op: { ge: '≥', le: '≤', gt: '>', lt: '<', eq: '=' }[o], val: v }));
  if (cs.length) STP.conds[STP.table] = cs;
  const [sk, up] = (q.get('sort') || '').split('~');
  if (keys.has(sk)) STP.sort[STP.table] = { key: sk, dir: up ? 1 : -1 };
}

LAV_TABS.push({ key: 'stats', label: 'Player stats', own: true, noLeague: true, draw: stpHtml, after: stpLoad,
  url: () => ({ stat: (STP.table !== 'pass' || STP.pos || STP.pids.length) && STP.table, pos: STP.pos?.join('.'), yrs: (STP.years || STP.pids.length) && stpRanges([...stpYears()].reverse()), wks: STP.weeks.set ? stpRanges(STP.weeks.set) : STP.weeks.last && `last${STP.weeks.last}`, team: STP.team, exp: STP.exp && stpRanges(STP.exp), fp: STP.fp && STP.fp !== (STP.viewing() || 'base') && STP.fp, p: STP.pids.join('.'),
    min: stpConds().filter(c => c.val !== '').map(c => c.key + ({ '≥': '~ge~', '≤': '~le~', '>': '~gt~', '<': '~lt~', '=': '~eq~' })[c.op] + c.val).join('_'),
    sort: (stpSort().key !== STP_SORT[STP.table] || stpSort().dir > 0) && stpSort().key + (stpSort().dir > 0 ? '~up' : '') }),
  read(q) {
    if (q.get('tab') !== 'stats') return;
    const list = (s, lo, hi) => [...new Set((s || '').split('.').flatMap(x => { const [a, b = a] = x.split('-').map(Number); return a && b - a < 40 ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : []; }))].filter(n => n >= lo && n <= hi);
    const ps = LA_POS.filter(p => (q.get('pos') || '').split('.').includes(p));
    if (ps.length) STP.pos = ps;
    // Links from before the tables were split only name a position.
    if (STP_TABLES[q.get('stat')]) STP.table = q.get('stat'); else if (ps.length) STP.table = STP_HOME[ps[0]];
    const ys = list(q.get('yrs'), LA_FIRST_SEASON, new Date().getFullYear()).sort((a, b) => b - a), ws = list(q.get('wks'), 1, STP_WEEKS).sort((a, b) => a - b), last = /^last(\d+)$/.exec(q.get('wks') || '');
    if (ys.length) STP.years = ys;
    const es = list(q.get('exp'), 1, STP_EXP).sort((a, b) => a - b);
    if (es.length && es.length < STP_EXP) STP.exp = es;
    if (last) STP.weeks = { last: Math.min(STP_WEEKS, +last[1]) }; else if (ws.length) STP.weeks = { set: ws };
    if (/^[A-Z]{2,3}$/.test(q.get('team') || '')) STP.team = q.get('team');
    STP.pids = [...new Set((q.get('p') || '').split('.').filter(p => /^\w+$/.test(p)))];
    STP.guess = !!STP.pids.length && !STP_TABLES[q.get('stat')];
    STP.linkAll = !!STP.pids.length && !ys.length;
    if (/^\w+$/.test(q.get('fp') || '')) STP.fp = q.get('fp');
    STP.q = q;
    stpReadCols(q);
  } });
