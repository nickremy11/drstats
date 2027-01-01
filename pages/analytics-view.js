// The stat views: position value, player WAR, points allowed, and a player's
// pop-out. Maths is league-analytics.js; this draws. Two hosts:
//   Dr. Stats (pages/index.html)  passes full: true, which adds the season picker
//                                 and the stat filters; the page draws the tabs
//   League Analyzer → Analytics   the compact version, with its own tab pills
// A new stat view is one entry in LAV_TABS; both hosts pick it up. Dr. Stats adds
// player-stats.js and split-view.js on top, which the analyzer doesn't load.
const LAV = {
  mount: null, full: false, isBaseline: false, leagueId: null, onState: null, view: null, conds: null, scoring: null, rosterPositions: null, teams: 12, season: null, myPids: null,
  tab: 'value', mode: 'war', pos: 'ALL', q: '', limit: 50, sort: 'war', dir: -1, dPos: 'QB', dSort: 'adj', dDir: 1,
  res: null, base: null, def: null, seq: 0, career: {}, pop: null,
};
try { if (localStorage.getItem('la_mode') === 'warS') LAV.mode = 'warS'; } catch (_) {}

// `mode`: whether the week by week / season-long switch applies. `own`: the tab has
// its own seasons, so the shared bar is hidden. `noLeague`: league settings don't matter. `url` / `read`: its part of the URL.
const LAV_TABS = [
  { key: 'value', label: 'Position value', mode: true, draw: () => lavValueHtml() },
  { key: 'players', label: 'WAR', mode: true, draw: () => lavPlayersHtml(), after: () => lavRows() },
  { key: 'def', label: 'Matchups', draw: () => lavDefHtml() },
];
const lavTab = () => LAV_TABS.find(t => t.key === LAV.tab) || LAV_TABS[0];

const lavNum = (v, d = 2) => v == null ? '–' : (v < 0 ? '−' : '') + Math.abs(v).toFixed(d);
const lavPct = v => Math.round(v * 100) + '%';
const lavChip = p => `<span class="rs-pos rs-pos-${p}">${p}</span>`;
// Team boxes: [fill, outline + text]. Team colours, a few lightened or swapped for
// white or silver so the letters read at 4.5:1 or better (tests check it).
const LAV_TEAM = {
  ARI: ['#97233f', '#ffffff'], ATL: ['#101820', '#f5566a'], BAL: ['#241773', '#d9b64a'], BUF: ['#00338d', '#ffffff'],
  CAR: ['#0085ca', '#0b1116'], CHI: ['#0b162a', '#f26522'], CIN: ['#fb4f14', '#000000'], CLE: ['#311d00', '#ff6a33'],
  DAL: ['#003594', '#c3cacf'], DEN: ['#002244', '#ff6d38'], DET: ['#0070ad', '#ffffff'], GB: ['#203731', '#ffb612'],
  HOU: ['#03202f', '#f5566a'], IND: ['#ffffff', '#002c5f'], JAX: ['#101820', '#1fb0c2'], KC: ['#c8102e', '#ffe48a'],
  LAC: ['#ffc20e', '#002a5e'], LAR: ['#003594', '#ffd100'], LV: ['#000000', '#a5acaf'], MIA: ['#00757d', '#ffffff'],
  MIN: ['#4f2683', '#ffc62f'], NE: ['#002244', '#b0b7bc'], NO: ['#d3bc8d', '#101820'], NYG: ['#0b2265', '#ffffff'],
  NYJ: ['#125740', '#ffffff'], PHI: ['#004c54', '#c4cbcf'], PIT: ['#101820', '#ffb612'], SEA: ['#002244', '#69be28'],
  SF: ['#aa0000', '#e6cf9c'], TB: ['#c20a17', '#ffffff'], TEN: ['#4b92db', '#0a1a30'], WAS: ['#5a1414', '#ffb612'],
};
LAV_TEAM.OAK = LAV_TEAM.LV;
// "LV/MIN" (traded during the season) is two boxes.
const lavTeam = t => String(t || '').split('/').filter(Boolean).map(x => {
  const c = LAV_TEAM[x];
  return c ? `<span class="la-team" style="background:${c[0]};color:${c[1]}">${esc(x)}</span>` : esc(x);
}).join(' ');
const lavKey = k => LAV.mode === 'warS' && (k === 'war' || k === 'porp' || k === 'rank') ? k + 'S' : k;   // week by week or season-long
const lavBase = p => LAV.base.players[p.pid]?.[lavKey('war')] ?? 0;
// Shading: 0 is plain, the table's highest value full green, its lowest full red,
// everything between a lighter shade (ends from laRange).
function lavShade(v, { hi, lo }) {
  const bg = laShade(v > 0 ? v / hi : -v / lo);
  return bg && ` style="${bg}"`;
}
function lavDeltaTd(v, range) {
  if (LAV.isBaseline) return '';      // the baseline against itself is all zeros
  const r = Math.abs(v) < 0.005 ? 0 : v;
  return `<td${lavShade(r, range)}>${laSigned(r, 2)}</td>`;
}
const LAV_FLOOR = 0.1;     // WAR
const lavDeltaTh = tip => LAV.isBaseline ? '' : `<th title="${tip}">vs baseline</th>`;
const lavPlayerRange = () => laRange(Object.values(LAV.res.players).map(p => p[lavKey('war')] - lavBase(p)), LAV_FLOOR);

// One season priced in this league and in the baseline. IDP lines are a separate
// file, read only when the league starts them; the baseline then gets the same IDP
// slots, so the comparison is about offence.
async function lavSeason(y) {
  const [log, other] = await Promise.all([laFetch('log', y),
    Object.keys(LAV.otherSlots).length ? laFetch('other', y) : null]);
  const idp = { otherSlots: LAV.otherSlots, otherScoring: LAV.otherScoring, other };
  const res = laWar(log, { ...LAV, ...idp });
  return { log, res, base: LAV.isBaseline ? res : laWar(log, { ...LAV.baseline, ...idp }) };
}

// opts: {otherSlots, otherScoring, mount, scoring, rosterPositions, teams, season,
// myPids, leagueId}; Dr. Stats adds {full, isBaseline, view, onState}. `season` is
// the NFL's current one, `view` the season picked (null = the current one).
async function laOpen(opts) {
  Object.assign(LAV, opts);
  const seq = ++LAV.seq, el = document.getElementById(LAV.mount);
  el.innerHTML = loading('Reading every game of the season…');
  try {
    LAV.baseline = laBaseline(LAV.rosterPositions);
    // Before week 1 is final there's nothing to show yet: use last season.
    const cur = await laFetch('log', LAV.season);
    const latest = cur.weeks.length ? LAV.season : LAV.season - 1;
    const y = LAV.view >= LA_FIRST_SEASON && LAV.view < latest ? LAV.view : latest;
    const [{ log, res, base }, def] = await Promise.all([lavSeason(y), laFetch('defense', y)]);
    if (seq !== LAV.seq) return;
    LAV.latest = latest;
    LAV.view = y === latest ? null : y;
    LAV.res = res;
    LAV.base = base;
    LAV.def = laDefense(def, LAV.scoring);
    LAV.career = {};
    laDraw();
  } catch (e) {
    if (seq === LAV.seq) el.innerHTML = errHtml(e);
  }
}
function laClose() { LAV.seq++; laPopClose(true); }

function laDraw() {
  const el = document.getElementById(LAV.mount);
  if (!el || !LAV.res) return;
  const w = LAV.res.weeks, pill = (on, call, label, tip = '') => `<button class="lm-pill${on ? ' active' : ''}" onclick="${call}"${tip ? ` title="${esc(tip)}"` : ''}>${label}</button>`;
  const { mode } = lavTab(), years = [];
  for (let y = LAV.latest; y >= LA_FIRST_SEASON; y--) years.push(`<option value="${y}"${y === LAV.res.season ? ' selected' : ''}>${y}</option>`);
  el.innerHTML = lavTab().own ? '<div id="la-body"></div>' : `<div class="la-bar">
      ${LAV.full ? `<label class="la-season">Season <select class="mrg-select" onchange="laSeason(+this.value)">${years.join('')}</select></label>`
        : `<div class="la-pills">${LAV_TABS.map(t => pill(LAV.tab === t.key, `laSet('tab','${t.key}')`, t.label)).join('')}</div>`}
      ${!mode ? '' : `<div class="la-pills">
        ${pill(LAV.mode === 'war', "laSet('mode','war')", 'Week by week', 'Each week he is compared with the best player left out that week, then added up')}
        ${pill(LAV.mode === 'warS', "laSet('mode','warS')", 'Season-long', 'His season average against the combined average of the five players around the starting cutoff, such as QB23 to QB27 when 24 QBs start')}</div>`}
      <span class="az-sg-meta">${LAV.res.season} · weeks ${w[0]}–${w[w.length - 1]}${!mode || LAV.isBaseline ? '' : ` · compared with the ${LAV.baseline.label} baseline`}${LAV.latest !== Number(LAV.season) && !LAV.view ? ` · ${LAV.season} has no finished week yet` : ''}</span>
      ${LAV.full || !LAV.leagueId ? '' : `<a class="lm-pill la-dr" target="_blank" rel="noopener" href="https://drstats.ffhistorian.com/?${esc(new URLSearchParams({ tab: LAV.tab, league: LAV.leagueId }))}" title="Every season since ${LA_FIRST_SEASON}, more filters, and your other leagues">🩺 Open in Dr. Stats ↗</a>`}
    </div><div id="la-body"></div>`;
  laDrawBody();
}
function laDrawBody() {
  const b = document.getElementById('la-body');
  if (!b) return;
  const t = lavTab();
  b.innerHTML = t.draw();
  t.after?.();
}
function laSet(k, v) {
  if (LAV[k] === v) return;
  LAV[k] = v; LAV.limit = 50;
  if (k === 'mode') try { localStorage.setItem('la_mode', v); } catch (_) {}
  laDraw();
  LAV.onState?.();
}
function laSeason(y) { LAV.view = y; LAV.limit = 50; laOpen({}).then(() => LAV.onState?.()); }

// ── Position value ──
function lavValueHtml() {
  const { res } = LAV, k = lavKey('war');
  const byPos = LA_POS.filter(p => res.pos[p].started >= 0.5).map(p => [p, laPosTiers(res, p, k)]);
  const gap = t => laMean(t.map(x => x[k] - lavBase(x)));
  const range = laRange(byPos.flatMap(([, tiers]) => tiers.map(gap)), LAV_FLOOR);
  const cards = byPos.map(([p, tiers]) => {
    const top = tiers[0]?.[0]?.[k] || 1;
    const rows = tiers.map((t, i) => {
      const avg = laMean(t.map(x => x[k]));
      const from = tiers.slice(0, i).reduce((s, x) => s + x.length, 0) + 1, to = from + t.length - 1;
      const names = t.map(x => `<button class="la-name" onclick="laPop(${jsArg(x.pid)})">${esc(x.name)}</button>`);
      const more = names.length > 4 ? `<details class="la-more"><summary>${names.length - 3} more</summary>${names.slice(3).join(', ')}</details>` : '';
      return `<tr><td class="la-l"><b>${p}${from}${to > from ? '–' + to : ''}</b></td><td>${t.length}</td>
        <td><div class="la-meter"><i style="width:${Math.max(2, Math.min(100, avg / top * 100)).toFixed(0)}%"></i></div></td>
        <td><b>${lavNum(avg)}</b></td>${lavDeltaTd(gap(t), range)}
        <td>${lavNum(laMean(t.map(x => x.ppg)), 1)}</td><td>${lavPct(laMean(t.map(x => x.usable)))}</td>
        <td class="la-l la-names">${(more ? names.slice(0, 3) : names).join(', ')}${more}</td></tr>`;
    }).join('');
    const rep = LAV.mode === 'war' ? res.pos[p].rep : res.pos[p].repS;
    return `<div class="az-sg-card"><div class="az-sg-hdr"><h2>${lavChip(p)} Tiers</h2>
      <span class="az-sg-meta">about ${Math.round(res.pos[p].started)} start each week across the league · replacement scores ${lavNum(rep, 1)}</span></div>
      <div class="az-sg-scroll"><table class="az-sg la-t"><thead><tr><th class="la-l">Tier</th><th>Players</th><th></th><th>Avg WAR</th>${lavDeltaTh('Same players, average WAR here minus average WAR in the baseline league')}<th>PPG</th><th title="Share of games he beat that week's replacement">Usable</th><th class="la-l">Who</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
  }).join('');
  return cards + `<p class="az-sg-note la-foot">Tiers come from the natural gaps between players in this league, so their number and size change from league to league. Players with under a quarter of the season's games are left out of them. ${lavFoot()}</p>`;
}
function lavFoot() {
  return `<b>WAR</b> is the wins a player added over a replacement, ${LAV.mode === 'warS' ? 'here the combined average of the five players around the starting cutoff at his position' : 'the best player at his position left out once every lineup is filled'}. <b>Baseline</b>: ${LAV.baseline.text}, ${LA_BASE_SCORING_TEXT}. ${LAV.isBaseline ? '' : 'The deepest green is the biggest gain over it, the deepest red the biggest drop. A bigger lineup makes each player matter less, so a deep league can sit below the baseline across the board. '}${Object.keys(LAV.otherSlots).length ? 'IDP slots count toward how much a week swings, here and in the baseline, but IDP players aren\'t rated. Kickers and defenses are left out.' : 'Kickers and defenses are left out.'}`;
}

// ── Players ──
const LAV_COLS = [['name', 'Player', ''], ['war', 'WAR', 'Wins above replacement, season total'],
  ['warg', 'WAR/G', 'WAR per game played. Sorting by it puts players with only a few games last'], ['delta', 'vs baseline', 'His WAR here minus his WAR in the baseline league'],
  ['porp', 'PORP', 'Points over replacement, all season'], ['g', 'G', 'Games played'], ['ppg', 'PPG', 'Points per game played, this league’s scoring'],
  ['usable', 'Usable', "Share of his games that beat that week's replacement"], ['strong', 'Strong', 'Share of his games at or above an average starter in the slots he can fill']];
// Stat filters (Dr. Stats): any number, all must hold. A value is compared as the
// table shows it, so "=" matches what you see. A blank number filters nothing.
const LAV_COND = { war: ['WAR', 2], warg: ['WAR/G', 3], delta: ['vs baseline', 2], porp: ['PORP', 1], g: ['Games', 0], ppg: ['PPG', 1], usable: ['Usable %', 0, 100], strong: ['Strong %', 0, 100] };
const LAV_OPS = { '≥': (a, b) => a >= b, '≤': (a, b) => a <= b, '>': (a, b) => a > b, '<': (a, b) => a < b, '=': (a, b) => a === b };
const lavVals = k => ({ name: p => p.name, war: p => p[k], warg: p => p[k] / p.g, delta: p => p[k] - lavBase(p), porp: p => p[lavKey('porp')], g: p => p.g, ppg: p => p.ppg, usable: p => p.usable, strong: p => p.strong });
function lavPasses(p, val) {
  return (LAV.full && LAV.conds || []).every(c => {
    if (c.val === '' || !isFinite(c.val) || (c.key === 'delta' && LAV.isBaseline)) return true;
    const [, dp, scale = 1] = LAV_COND[c.key];
    return LAV_OPS[c.op](Number((val[c.key](p) * scale).toFixed(dp)), Number(c.val));
  });
}
function lavCondsHtml() {
  LAV.conds ||= [{ key: 'war', op: '≥', val: '' }];
  const opt = (v, l, on) => `<option value="${v}"${on ? ' selected' : ''}>${l}</option>`;
  return `<div class="la-bar la-conds">${LAV.conds.map((c, i) => `<span class="la-cond">
      <select class="mrg-select" aria-label="Stat" onchange="lavCond(${i},'key',this.value)">${Object.entries(LAV_COND).filter(([k]) => k !== 'delta' || !LAV.isBaseline).map(([k, [l]]) => opt(k, l, k === c.key)).join('')}</select>
      <select class="mrg-select" aria-label="Comparison" onchange="lavCond(${i},'op',this.value)">${Object.keys(LAV_OPS).map(o => opt(o, o, o === c.op)).join('')}</select>
      <input class="la-search la-num" type="number" step="any" placeholder="any" aria-label="Value" value="${esc(c.val)}" oninput="lavCond(${i},'val',this.value)">
      <button class="la-x" aria-label="Remove this filter" onclick="lavCondDel(${i})">✕</button></span>`).join('')}
    <button class="lm-pill" onclick="lavCondAdd()">+ Stat filter</button><span class="az-sg-meta" id="la-count" aria-live="polite"></span></div>`;
}
function lavCond(i, k, v) { LAV.conds[i][k] = v; LAV.limit = 50; lavRows(); }
function lavCondAdd() { LAV.conds.push({ key: 'ppg', op: '≥', val: '' }); laDrawBody(); }
function lavCondDel(i) { LAV.conds.splice(i, 1); laDrawBody(); }

function lavPlayersHtml() {
  const pos = ['ALL', ...LA_POS].map(p => `<button class="lm-pill${LAV.pos === p ? ' active' : ''}" onclick="laSet('pos','${p}')">${p === 'ALL' ? 'All' : p}</button>`).join('');
  return `<div class="az-sg-card"><div class="la-bar"><div class="la-pills">${pos}</div>
      <input class="la-search" type="search" placeholder="Find a player" aria-label="Find a player" value="${esc(LAV.q)}" oninput="LAV.q=this.value;LAV.limit=50;lavRows()"></div>
    ${LAV.full ? lavCondsHtml() : ''}
    <div class="az-sg-scroll"><table class="az-sg la-t"><thead id="la-head"></thead><tbody id="la-rows"></tbody></table></div>
    <div id="la-morebtn"></div><p class="az-sg-note">Click a player for his seasons since ${LA_FIRST_SEASON}. ${lavFoot()}</p></div>`;
}
function lavRows() {
  const k = lavKey('war');
  const range = lavPlayerRange();
  // One big game would top a per-game list: under a quarter of the weeks sorts last.
  const few = p => LAV.sort === 'warg' && !laRegular(p, LAV.res);
  const val = lavVals(k), cols = LAV_COLS.filter(([c]) => c !== 'delta' || !LAV.isBaseline);
  if (LAV.isBaseline && LAV.sort === 'delta') LAV.sort = 'war';
  const q = normName(LAV.q), f = val[LAV.sort];
  const list = Object.values(LAV.res.players).filter(p => (LAV.pos === 'ALL' || p.pos === LAV.pos) && (!q || normName(p.name).includes(q)) && lavPasses(p, val))
    .sort((a, b) => few(a) - few(b) || (LAV.sort === 'name' ? f(a).localeCompare(f(b)) : f(a) - f(b)) * LAV.dir || b[k] - a[k]);
  document.getElementById('la-head').innerHTML = `<tr><th>#</th>${cols.map(([c, l, t]) => `<th class="la-sort${c === 'name' ? ' la-l' : ''}" title="${esc(t)}" onclick="lavSort('${c}')">${l}${LAV.sort === c ? (LAV.dir < 0 ? ' ▾' : ' ▴') : ''}</th>`).join('')}</tr>`;
  const count = document.getElementById('la-count');
  if (count) count.textContent = `${list.length} player${list.length === 1 ? '' : 's'}`;
  document.getElementById('la-rows').innerHTML = list.slice(0, LAV.limit).map((p, i) => `<tr class="la-row${LAV.myPids?.has(p.pid) ? ' la-mine' : ''}" onclick="laPop(${jsArg(p.pid)})">
      <td>${i + 1}</td><td class="la-l">${lavChip(p.pos)} <button class="la-name">${esc(p.name)}</button> <span class="az-sg-meta">${lavTeam(p.team)} · ${p.pos}${p[lavKey('rank')]}</span></td>
      <td><b>${lavNum(p[k])}</b></td><td>${lavNum(p[k] / p.g, 3)}</td>${lavDeltaTd(p[k] - lavBase(p), range)}<td>${lavNum(p[lavKey('porp')], 1)}</td><td>${p.g}</td><td>${lavNum(p.ppg, 1)}</td>
      <td>${lavPct(p.usable)}</td><td>${lavPct(p.strong)}</td></tr>`).join('') || `<tr><td colspan="10">No player matches.</td></tr>`;
  document.getElementById('la-morebtn').innerHTML = list.length > LAV.limit ? `<button class="lm-pill" onclick="LAV.limit+=100;lavRows()">Show more (${list.length - LAV.limit} left)</button>` : '';
}
function lavSort(c) {
  if (LAV.sort === c) LAV.dir *= -1; else { LAV.sort = c; LAV.dir = c === 'name' ? 1 : -1; }
  lavRows();
}

// ── Points allowed ──
function lavDefHtml() {
  const d = LAV.def, teams = [...new Set(LA_POS.flatMap(p => Object.keys(d[p] || {})))];
  const key = t => LAV.dSort === 'team' ? null : d[LAV.dSort]?.[t]?.adj ?? 0;
  teams.sort((a, b) => (LAV.dSort === 'team' ? a.localeCompare(b) : key(a) - key(b)) * LAV.dDir);
  if (!d[LAV.dSort] && LAV.dSort !== 'team') { LAV.dSort = 'QB'; LAV.dDir = 1; return lavDefHtml(); }
  const arrow = k => LAV.dSort === k ? (LAV.dDir < 0 ? ' ▾' : ' ▴') : '';
  const range = Object.fromEntries(LA_POS.map(p => [p, laRange(Object.values(d[p] || {}).map(t => t.adj), 1)]));
  const cell = (t, p) => {
    const x = d[p]?.[t];
    if (!x) return '<td>–</td>';
    return `<td${lavShade(x.adj, range[p])} title="${esc(`${t} vs ${p}s: ${x.raw.toFixed(1)} points allowed a game over ${x.g} games`)}"><b>${laSigned(x.adj)}</b> <span class="la-rk">#${x.rank}</span><div class="la-raw">${x.raw.toFixed(1)} a game</div></td>`;
  };
  return `<div class="az-sg-card"><div class="az-sg-hdr"><h2>Adjusted Points Allowed</h2><span class="az-sg-meta">green = easier matchup, red = tougher · #1 is the toughest defense</span></div>
    <div class="az-sg-scroll"><table class="az-sg la-t la-def"><thead><tr><th class="la-n" title="Place in the current sort">#</th><th class="la-l la-sort" onclick="lavDefSort('team')">Defense${arrow('team')}</th>${LA_POS.map(p => `<th class="la-sort" onclick="lavDefSort('${p}')">vs ${p}${arrow(p)}</th>`).join('')}</tr></thead>
    <tbody>${teams.map((t, i) => `<tr><td class="la-n">${i + 1}</td><td class="la-l">${lavTeam(t)}</td>${LA_POS.map(p => cell(t, p)).join('')}</tr>`).join('')}</tbody></table></div>
    <p class="az-sg-note">For each game: what the offense's position group scored, minus its average in its other games. The number is the average over the defense's games, in this league's scoring.${LAV.full ? '' : ' These numbers also color the opponents in Lineups and on the Scoreboard, on the same scale.'}</p></div>`;
}
function lavDefSort(k) {
  if (LAV.dSort === k) LAV.dDir *= -1; else { LAV.dSort = k; LAV.dDir = 1; }
  laDrawBody();
}

// ── Player pop-out ──
// Every season since LA_FIRST_SEASON, priced in this league's CURRENT scoring and
// lineup. A season file is fetched the first time any player is opened.
function laPop(pid) {
  const p = LAV.res.players[pid];
  if (!p) return;
  laPopClose(true);
  const el = document.createElement('div');
  el.className = 'la-pop';
  el.innerHTML = `<div class="la-pop-card" role="dialog" aria-modal="true" aria-label="${esc(p.name)}">
      <div class="la-pop-hd">${lavChip(p.pos)} <h2>${esc(p.name)}</h2><span class="az-sg-meta">${lavTeam(p.team)}</span><button class="la-x" aria-label="Close" onclick="laPopClose()">✕</button></div>
      <div id="la-pop-body"></div></div>`;
  el.addEventListener('mousedown', e => { if (e.target === el) laPopClose(); });
  LAV.pop = { el, pid, season: LAV.res.season, back: document.activeElement };
  LAV.career[LAV.res.season] = { res: LAV.res, base: LAV.base };
  document.body.appendChild(el);
  document.documentElement.style.overflow = 'hidden';
  lavPopDraw();
  el.querySelector('.la-x').focus({ preventScroll: true });
  void el.offsetWidth;          // start the transition from the closed state
  el.classList.add('open');
  for (let y = LAV.latest; y >= LA_FIRST_SEASON; y--) {
    if (LAV.career[y]) continue;
    const seq = LAV.seq;
    lavSeason(y).catch(() => ({ err: true }))
      .then(r => { if (seq !== LAV.seq) return; LAV.career[y] = r; lavPopDraw(); if (r.err) delete LAV.career[y]; });
  }
}
function laPopClose(now) {
  const pop = LAV.pop;
  if (!pop) return;
  LAV.pop = null;
  document.documentElement.style.overflow = '';
  pop.el.classList.remove('open');
  if (now === true) return pop.el.remove();
  setTimeout(() => pop.el.remove(), 220);
  if (pop.back?.isConnected) pop.back.focus({ preventScroll: true });
}
function laPopSeason(y) { if (LAV.pop && LAV.career[y]?.res?.players[LAV.pop.pid]) { LAV.pop.season = y; lavPopDraw(); } }
function lavPopDraw() {
  const box = document.getElementById('la-pop-body');
  if (!box || !LAV.pop) return;
  const { pid, season } = LAV.pop, k = lavKey('war'), range = lavPlayerRange(), rows = [];
  // Once everything older has loaded, stop at his first season instead of listing
  // the years before he reached the NFL.
  let first = LA_FIRST_SEASON;
  while (first < season && LAV.career[first]?.res && !LAV.career[first].res.players[pid]) first++;
  for (let y = LAV.latest; y >= first; y--) {
    const c = LAV.career[y], p = c?.res?.players[pid], b = c?.base?.players[pid];
    rows.push(!p ? `<tr><td class="la-l"><b>${y}</b></td><td colspan="9" class="la-l az-sg-meta">${!c ? 'Loading…' : c.err ? 'Could not be loaded. Reopen to try again.' : 'Did not play'}</td></tr>`
      : `<tr class="la-row${y === season ? ' la-cur' : ''}" onclick="laPopSeason(${y})"><td class="la-l"><button class="la-name"><b>${y}</b></button> <span class="az-sg-meta">${lavTeam(p.team)}</span></td>
        <td><b>${lavNum(p[k])}</b></td><td>${lavNum(p[k] / p.g, 3)}</td>${lavDeltaTd(p[k] - (b?.[k] ?? 0), range)}<td>${p.pos}${p[lavKey('rank')]}</td><td>${lavNum(p[lavKey('porp')], 1)}</td><td>${p.g}</td><td>${lavNum(p.ppg, 1)}</td><td>${lavPct(p.usable)}</td><td>${lavPct(p.strong)}</td></tr>`);
  }
  const cur = LAV.career[season].res, me = cur.players[pid];
  const top = Math.max(...me.weeks.map(w => w.pts), 20), by = Object.fromEntries(me.weeks.map(w => [w.w, w]));
  const bars = cur.weeks.map(w => {
    const x = by[w];
    if (!x) return `<div class="la-wk" title="Week ${w}: didn't play"><em></em><span>${w}</span></div>`;
    const h = v => Math.max(0, v / top * 100).toFixed(1);
    return `<div class="la-wk" title="${esc(`Week ${w} vs ${x.opp}: ${x.pts.toFixed(1)} points, replacement ${x.rep.toFixed(1)}`)}"><em><i class="${x.pts > x.rep ? 'ok' : 'bad'}" style="height:${h(x.pts)}%"></i><u style="bottom:${h(x.rep)}%"></u></em><span>${w}</span></div>`;
  }).join('');
  box.innerHTML = `<div class="az-sg-scroll"><table class="az-sg la-t"><thead><tr><th class="la-l">Season</th><th>WAR</th><th title="WAR per game played">WAR/G</th>${lavDeltaTh('His WAR here minus his WAR in the baseline league')}<th>Rank</th><th>PORP</th><th>G</th><th>PPG</th><th>Usable</th><th>Strong</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>
    <div class="la-wk-hd">${season} week by week <span class="az-sg-meta">line = replacement that week</span></div><div class="la-wks">${bars}</div>
    <p class="az-sg-note">Every season uses the scoring and lineup you're viewing. Weeks 1–17 only (1–16 before 2021).</p>`;
}
document.addEventListener('keydown', e => {
  if (!LAV.pop) return;
  if (e.key === 'Escape') return laPopClose();
  if (e.key !== 'Tab') return;      // keep focus inside the dialog
  const f = [...LAV.pop.el.querySelectorAll('button')], i = f.indexOf(document.activeElement);
  if (e.shiftKey ? i <= 0 : i === f.length - 1) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0].focus(); }
});
