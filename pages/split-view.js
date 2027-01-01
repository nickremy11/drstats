// The Player splits tab (Dr. Stats only): player A's per-game numbers with and
// without teammate B. Maths is laSplit* in league-analytics.js; this draws, and
// reads LAV (analytics-view.js) for the current season and scoring.
//
// Routes and slot rate are left out on purpose: no free per-game source has them
// and the user doesn't want estimates. With one, add them to LA_SPLIT_STATS.
const SPL = {
  a: '', b: '',            // Sleeper player ids
  years: null,             // [2026, …], newest first; null = the latest season
  min: 25,                 // B's snap share, in %, for a game to count as "with"
  apart: false,            // count A's games when B wasn't on the team as "without"
  skip: new Set(),         // games clicked out: "2026|7"
  logs: [], extras: {}, lines: {}, bad: [], seq: 0, mates: [],
};
const splYears = () => SPL.years?.length ? SPL.years : [LAV.latest];
const splAll = () => Array.from({ length: LAV.latest - LA_FIRST_SEASON + 1 }, (_, i) => LAV.latest - i);
const splId = g => `${g.season}|${g.w}`;
function splWho(pid) {        // his newest line in the seasons on screen
  for (const l of SPL.logs) { const p = l.players[pid] || SPL.lines[l.season]?.players[pid]; if (p) return { pid, name: p[0], pos: p[1] }; }
  return null;
}

const splHtml = () => `<section class="az-sg-card" id="spl-form"></section><div id="spl-out"></div>`;

async function splLoad() {
  const seq = ++SPL.seq, out = document.getElementById('spl-out');
  splForm();
  out.innerHTML = loading('Reading every game…');
  try {
    const years = [...splYears()].sort((a, b) => b - a), bad = [];
    const [logs, extras, lines] = await Promise.all([Promise.all(years.map(y => laFetch('log', y))),
      Promise.all(years.map(y => laFetch('extra', y).catch(() => { bad.push(y); return null; }))),
      Promise.all(years.map(y => laFetch('line', y).catch(() => null)))]);
    if (seq !== SPL.seq || !document.getElementById('spl-out')) return;
    SPL.logs = logs.filter(l => l.weeks.length);
    SPL.extras = Object.fromEntries(years.map((y, i) => [y, extras[i]])); SPL.bad = bad;
    SPL.lines = Object.fromEntries(years.map((y, i) => [y, lines[i]]));
    splDraw();
  } catch (e) {
    if (seq === SPL.seq && out.isConnected) out.innerHTML = errHtml(e);
  }
}
function splChanged() { LAV.onState?.(); }

function splForm() {
  const el = document.getElementById('spl-form');
  if (!el) return;
  const years = splYears(), all = splAll(), a = splWho(SPL.a), n = years.length;
  const last = k => n === k && years.every((y, i) => y === LAV.latest - i);
  const pill = (on, call, label) => `<button class="lm-pill${on ? ' active' : ''}" aria-pressed="${on}" onclick="${call}">${label}</button>`;
  SPL.mates = a ? laTeammates(SPL.logs, SPL.a, { min: SPL.min, lines: SPL.lines }) : [];
  const b = a && SPL.b ? splWho(SPL.b) || { name: 'That player' } : null, noLine = SPL.logs.filter(l => !SPL.lines[l.season]).map(l => l.season);
  const keys = k => `oninput="splFind('${k}', this.value)" onfocus="this.select()"${k === 'b' ? ` onclick="if (document.getElementById('spl-b-list').hidden) splFind('b', '')"` : ''} onkeydown="splKey(event, '${k}')"`;
  el.innerHTML = `<div class="spl-row">
      <div class="spl-field spl-find" onfocusout="splLeave(event, 'a')"><label for="spl-a">Player</label>
        <input class="la-search" id="spl-a" type="search" autocomplete="off" placeholder="Who are you curious about?" value="${esc(a?.name || '')}"
          ${keys('a')}>
        <div class="spl-list" id="spl-a-list" onmousedown="event.preventDefault()" hidden></div></div>
      <div class="spl-field spl-find" onfocusout="splLeave(event, 'b')"><label for="spl-b">With and without</label>
        <input class="la-search" id="spl-b" type="search" autocomplete="off" placeholder="${a ? 'Type or pick a teammate' : 'Choose a player first'}" value="${esc(b?.name || '')}"${a ? '' : ' disabled'} ${keys('b')}>
        <div class="spl-list" id="spl-b-list" onmousedown="event.preventDefault()" hidden></div></div>
      ${a && b && b.pos !== 'OL' ? '<button class="lm-pill" onclick="splSwap()" title="Look at it the other way round">⇄ Swap</button>' : ''}
    </div>
    <div class="spl-row"><span class="spl-lbl">Seasons</span><div class="la-pills">
      ${pill(last(1), 'splLast(1)', 'This season')}${pill(last(2), 'splLast(2)', 'Last 2')}${pill(last(3), 'splLast(3)', 'Last 3')}${pill(n === all.length, `splLast(${all.length})`, `All since ${LA_FIRST_SEASON}`)}</div>
      <div class="la-pills" role="group" aria-label="Single seasons">${all.map(y => pill(years.includes(y), `splYear(${y})`, y)).join('')}</div></div>
    <div class="spl-row"><label class="la-season">Count him as playing at <select class="mrg-select" onchange="splMin(+this.value)">${[[1, 'any snaps'], [25, '25%+ of snaps'], [50, '50%+ of snaps']].map(([v, l]) => `<option value="${v}"${v === SPL.min ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="spl-check"><input type="checkbox" ${SPL.apart ? 'checked' : ''} onchange="splApart(this.checked)"> Include games when he wasn't on the team</label></div>
    ${noLine.length ? `<p class="az-sg-note">Offensive linemen couldn't be loaded for ${noLine.join(', ')}. Refresh to try again.</p>` : ''}`;
}

// ── Choosing ──
function splMatches(q) {
  const key = normName(q), seen = {};
  if (key.length < 2) return [];
  for (const l of SPL.logs) for (const [pid, [name, pos]] of Object.entries(l.players)) if (!seen[pid] && normName(name).includes(key)) seen[pid] = { pid, name, pos, n: 0 };
  for (const m of Object.values(seen)) for (const l of SPL.logs) for (const g of laSplitIndex(l).by[m.pid] || []) { m.n += g.snap; m.team ||= g.team; }
  return Object.values(seen).sort((a, b) => b.n - a.n).slice(0, 8);
}
// The list under either box: 'a' = the player, 'b' = the teammate. An empty teammate
// box lists everyone, those who missed games first.
function splFind(k, q) {
  const list = document.getElementById(`spl-${k}-list`), key = normName(q);
  const btn = (m, sub) => `<button type="button" onclick="${k === 'a' ? 'splA' : 'splB'}(${jsArg(m.pid)})">${lavChip(m.pos)} ${esc(m.name)} <span class="az-sg-meta">${sub}</span></button>`;
  const none = t => `<p class="az-sg-note">${t}</p>`;
  if (k === 'a') {
    list.hidden = key.length < 2;
    list.innerHTML = splMatches(q).map(m => btn(m, lavTeam(m.team))).join('') || none('Nobody by that name in these seasons.');
    return;
  }
  const hits = SPL.mates.filter(m => normName(m.name).includes(key));
  const part = (label, test) => { const l = hits.filter(test); return l.length ? `<div class="spl-part">${label}</div>${l.map(m => btn(m, `${m.with} with, ${m.without} without`)).join('')}` : ''; };
  list.hidden = false;
  list.scrollTop = 0;
  list.innerHTML = part('Missed games', m => m.without && m.pos !== 'OL') + part('Offensive line, missed games', m => m.without && m.pos === 'OL')
    + part("Didn't miss a game", m => !m.without) || none('No teammate by that name in these seasons.');
}
function splKey(e, k) {
  const list = document.getElementById(`spl-${k}-list`);
  if (e.key === 'Escape') splClose(k);
  if (e.key === 'ArrowDown') { e.preventDefault(); if (k === 'b' && list.hidden) splFind('b', ''); list.querySelector('button')?.focus(); }
  if (e.key === 'Enter' && !list.hidden && e.target.value) list.querySelector('button')?.click();
}
// Closing without a choice puts the chosen name back.
function splClose(k) {
  const list = document.getElementById(`spl-${k}-list`), box = document.getElementById(`spl-${k}`), who = SPL[k] && splWho(SPL[k]);
  if (list) list.hidden = true;
  if (box && who) box.value = who.name;
}
function splLeave(e, k) { if (!e.currentTarget.contains(e.relatedTarget)) splClose(k); }
function splA(pid) {
  if (pid !== SPL.a) { SPL.a = pid; SPL.b = ''; SPL.skip.clear(); }
  splDraw(); splChanged();
}
function splB(pid) { SPL.b = pid; SPL.skip.clear(); splDraw(); splChanged(); }
function splSwap() { [SPL.a, SPL.b] = [SPL.b, SPL.a]; SPL.skip.clear(); splDraw(); splChanged(); }
function splMin(v) { SPL.min = v; splDraw(); splChanged(); }
function splApart(v) { SPL.apart = v; splDraw(); splChanged(); }
function splSetYears(ys) { SPL.years = ys.length === 1 && ys[0] === LAV.latest ? null : ys; SPL.skip.clear(); splLoad(); splChanged(); }
function splLast(n) { splSetYears(splAll().slice(0, n)); }
function splYear(y) {
  const cur = splYears(), next = cur.includes(y) ? cur.filter(x => x !== y) : [...cur, y].sort((a, b) => b - a);
  if (next.length) splSetYears(next);      // the last one stays on
}
function splSkip(id) { SPL.skip.has(id) ? SPL.skip.delete(id) : SPL.skip.add(id); splResult(); }

// ── The answer ──
function splDraw() { splForm(); splResult(); }
function splResult() {
  const out = document.getElementById('spl-out');
  if (!out) return;
  const a = splWho(SPL.a), b = splWho(SPL.b), note = t => { out.innerHTML = `<div class="az-sg-card"><p style="margin:0">${t}</p></div>`; };
  if (SPL.a && !a) return note("That player has no games in these seasons. Add a season, or search for someone else.");
  if (!a) return note('Pick a player, then a teammate, to see how his numbers change when that teammate is out.');
  if (!SPL.b) return note(`Now choose one of ${esc(a.name)}'s teammates.`);
  if (!b) return note("That teammate has no games in these seasons. Add a season to include him.");
  const all = laSplitGames(SPL.logs, a.pid, b.pid, { min: SPL.min, apart: SPL.apart, scoring: LAV.scoring, extras: SPL.extras, lines: SPL.lines });
  const used = all.filter(g => !SPL.skip.has(splId(g))), on = used.filter(g => g.kind === 'with'), off = used.filter(g => g.kind === 'without');
  const w = laSplitLine(on, a.pos), o = laSplitLine(off, a.pos), few = Math.min(on.length, off.length), games = n => `${n} game${n === 1 ? '' : 's'}`;
  const show = (v, d) => v == null ? '–' : d === '%' ? lavNum(v, 1) + '%' : lavNum(v, d);
  const row = ([k, label, d, , low]) => {
    const x = w?.[k], y = o?.[k], dp = d === '%' ? 1 : d, diff = x == null || y == null ? null : Number((y.toFixed(dp) - x.toFixed(dp)).toFixed(dp))   /* of the numbers shown, so the row adds up */;
    // Full colour at a 50% swing, of at least `floor` where a back sits near zero; fewer interceptions is the good direction.
    const floor = { adot: 10, ashare: 20 }[k] || 0, heat = diff ? (low ? -1 : 1) * diff / (Math.max(Math.abs(x), Math.abs(y), floor) * 0.5) : 0, bg = laShade(heat);
    return `<tr><td class="la-l">${label}</td><td>${show(x, d)}</td><td>${show(y, d)}</td><td${bg ? ` style="${bg}"` : ''}><b>${diff == null ? '–' : laSigned(diff, dp) + (d === '%' ? ' pts' : '')}</b></td></tr>`;
  };
  const rows = LA_SPLIT_STATS[a.pos].map(([name, list]) => `<tr class="spl-grp"><th class="la-l" colspan="4" scope="colgroup">${name}</th></tr>${list.map(row).join('')}`).join('');
  const counted = [...on, ...off], gap = counted.filter(g => !g.x).length, fromX = { QB: 'ADOT and first downs' }[a.pos] || 'air yards share, ADOT and red zone targets';
  const short = used.filter(g => g.kind === 'short').length, apart = used.filter(g => g.kind === 'apart').length, last = esc(b.name);
  const warn = !on.length ? `No games together count here.${short ? ` ${last} played under ${SPL.min}% of the snaps in all of them: try "any snaps".` : ''}`
    : !off.length ? `${last} hasn't missed a game alongside ${esc(a.name)} in these seasons. Try adding seasons.`
    : few < 4 ? `Only ${games(few)} ${off.length <= on.length ? 'without' : 'with'} ${last}, so one big or bad day can swing this.` : '';
  const left = [short && `${games(short)} where ${last} played under ${SPL.min}% of the snaps`, apart && `${games(apart)} when ${last} wasn't on the team`, SPL.skip.size && `${games(SPL.skip.size)} you took out`].filter(Boolean);
  const KIND = { with: 'With', without: 'Without', short: 'Left out', apart: 'Not on team' };
  const key = a.pos === 'QB' ? [['Pass yds', g => g.s.pass_yd], ['TD', g => (g.s.pass_td || 0) + (g.s.rush_td || 0)], ['INT', g => g.s.pass_int], ['Rush yds', g => g.s.rush_yd]]
    : [...(a.pos === 'RB' ? [['Rush', g => g.s.rush_att], ['Rush yds', g => g.s.rush_yd]] : []), ['Tgt', g => g.s.rec_tgt], ['Rec', g => g.s.rec], ['Rec yds', g => g.s.rec_yd], ['TD', g => (g.s.rush_td || 0) + (g.s.rec_td || 0)]];
  out.innerHTML = `<div class="az-sg-card"><div class="az-sg-hdr"><h2>${lavChip(a.pos)} ${esc(a.name)}</h2><span class="az-sg-meta">per game, with and without ${last}</span></div>
      ${warn ? `<p class="spl-warn" role="status">${warn}</p>` : ''}
      <div class="az-sg-scroll"><table class="az-sg la-t spl-t"><thead><tr><th class="la-l">Per game</th><th>With<small>${games(on.length)}</small></th><th>Without<small>${games(off.length)}</small></th><th>Difference<small>when out</small></th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="az-sg-note">${left.length ? `Not counted: ${left.join('; ')}. ` : ''}Regular season only. Fantasy points use the settings under "View as". Shares are of the team's total in those games; snap share is his average game.${splYears().some(y => y < 2020) ? ' Snap shares before 2020 include special teams, so they run a little high.' : ''}</p>
      <p class="az-sg-note">${!gap ? '' : SPL.bad.length ? `Some of ${fromX} couldn't be loaded (${SPL.bad.join(', ')}). Refresh to try again. ` : `${games(gap)} ${gap === 1 ? "isn't" : "aren't"} in ${fromX}: no data for ${gap === 1 ? 'it' : 'them'} yet. `}Source for ${fromX}: <a href="https://github.com/nflverse/nflverse-data" target="_blank" rel="noopener">nflverse</a>, <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>, totaled by game here.</p></div>
    <div class="az-sg-card"><div class="az-sg-hdr"><h2>Game by game</h2><span class="az-sg-meta">untick a game to leave it out</span></div>
      <div class="az-sg-scroll spl-games"><table class="az-sg la-t"><thead><tr><th>Use</th><th class="la-l">Game</th><th class="la-l">Teammate</th><th title="The teammate's share of the offense's snaps">His snaps</th>${key.map(([l]) => `<th>${l}</th>`).join('')}<th>Points</th></tr></thead><tbody>
      ${all.map(g => { const id = splId(g), counts = g.kind === 'with' || g.kind === 'without', out_ = !counts || SPL.skip.has(id);
        return `<tr class="${out_ ? 'spl-off' : ''}"><td>${counts ? `<input type="checkbox" aria-label="Use ${g.season} week ${g.w}" ${out_ ? '' : 'checked'} onchange="splSkip('${id}')">` : ''}</td><td class="la-l">${g.season} Wk ${g.w} <span class="az-sg-meta">${esc(g.team)} vs ${esc(g.opp)}</span></td><td class="la-l spl-${g.kind}">${KIND[g.kind]}</td><td>${g.snapB ? g.snapB + '%' : '–'}</td>${key.map(([, f]) => `<td>${f(g) || 0}</td>`).join('')}<td><b>${lavNum(g.pts, 1)}</b></td></tr>`; }).join('')}
      </tbody></table></div></div>`;
}

LAV_TABS.push({ key: 'splits', label: 'Player splits', own: true, draw: splHtml, after: splLoad,
  url: () => ({ a: SPL.a, b: SPL.b, years: SPL.years?.join('.'), snaps: SPL.min !== 25 && SPL.min, apart: SPL.apart && 1 }),
  read(q) {
    SPL.a = q.get('a') || ''; SPL.b = q.get('b') || '';
    const ys = [...new Set((q.get('years') || '').split('.').map(Number))].filter(y => y >= LA_FIRST_SEASON && y <= new Date().getFullYear()).sort((x, y) => y - x);
    SPL.years = ys.length ? ys : null;
    if ([1, 50].includes(+q.get('snaps'))) SPL.min = +q.get('snaps');
    SPL.apart = q.get('apart') === '1';
  } });
