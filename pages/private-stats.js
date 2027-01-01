// Player stats: the owner's private PlayerProfiler columns and the box that uploads them.
// index.html only loads this for the owner's account, and the numbers come from
// /api/private/stats, which checks the session itself. There is no data in this file.
const PP = { on: false, data: null, maps: new WeakMap(), msg: '', err: false, busy: false, seq: 0 };
const PP_TIP = ' (PlayerProfiler; only you can see this)';
const ppRate = (top, under, mult) => t => t[under] && t[top] != null ? t[top] / t[under] * mult : null;
const PP_ROUTES = [
  { key: 'rte', label: 'Routes', tip: 'Routes run' + PP_TIP, dp: 0, f: t => t['p.routes_run'] ?? null },
  { key: 'rtep', label: 'Rte %', tip: "Route participation: routes run per team dropback, as PlayerProfiler counts it" + PP_TIP, dp: 1, pct: true, f: t => t['p.route_participation'] ?? null, n: t => t['p.routes_run'] || 0 },
  // A few barely used players have more slot routes than routes: no rate for them.
  { key: 'slot', label: 'Slot %', tip: 'Share of his routes run from the slot, from 2021' + PP_TIP, dp: 1, pct: true,
    f: t => t['p.slot_routes'] > t['p.routes_run'] ? null : ppRate('p.slot_routes', 'p.routes_run', 100)(t), n: t => t['p.routes_run'] || 0 },
  // Their routes, Sleeper's targets and yards over the same weeks (ppBase).
  { key: 'tprr', label: 'TPRR', tip: "Targets per route run: Sleeper's targets, PlayerProfiler's routes (only you can see this)", dp: 1, pct: true, f: ppRate('p.targets', 'p.routes_run', 100), n: t => t['p.routes_run'] || 0 },
  { key: 'yprr', label: 'YPRR', tip: "Receiving yards per route run: Sleeper's yards, PlayerProfiler's routes (only you can see this)", dp: 2, f: ppRate('p.receiving_yards', 'p.routes_run', 1), n: t => t['p.routes_run'] || 0 },
].map(c => ({ ...c, group: 'Routes 🔒', priv: true }));
// Their own juke rate divides every evaded tackle by carries alone, so it's worked out per touch.
const PP_EVADED = [
  { key: 'evd', label: 'Evaded', tip: 'Evaded tackles, on runs and catches' + PP_TIP, dp: 0, f: t => t['p.evaded_tackles'] ?? null },
  { key: 'evdt', label: 'Per touch', tip: "Evaded tackles per touch: Sleeper's carries and catches, PlayerProfiler's evaded tackles (only you can see this)", dp: 2, f: ppRate('p.evaded_tackles', 'p.touches', 1), n: t => t['p.touches'] || 0 },
].map(c => ({ ...c, group: 'Tackles 🔒', priv: true }));
// Evaded tackles follow the rushing stats; routes sit between the receiving counts and rates.
const PP_BEFORE = { 'Tackles 🔒': 'Fumbles', 'Routes 🔒': LA_REC_RATES };
const PP_COLS = { rush: PP_EVADED, rec: PP_ROUTES };

// ── Matching ── {pid: his row} for one season. Name and position first; a shared or
// differently spelled name is settled by the season's totals.
function ppMatch(log, data) {
  const at = Object.fromEntries(data.cols.map((c, i) => [c, i + 3])), stats = { targets: 'rec_tgt', receptions: 'rec', receiving_yards: 'rec_yd', carries: 'rush_att', rushing_yards: 'rush_yd' };
  const ix = laSplitIndex(log), me = {}, byName = {};
  for (const [pid, [name, pos]] of Object.entries(log.players)) {
    const s = {};
    for (const g of ix.by[pid] || []) if (!laVoided(log.season, g.w, g.team)) for (let i = 4; i < g.row.length; i += 2) s[log.keys[g.row[i]]] = (s[log.keys[g.row[i]]] || 0) + g.row[i + 1];
    me[pid] = { pid, pos, key: normName(name), s };
    (byName[normName(name) + '|' + pos] ||= []).push(me[pid]);
  }
  const gap = (r, p) => Object.entries(stats).reduce((x, [k, s]) => x + Math.abs((r[at[k]] || 0) - (p.s[s] || 0)) / (k.endsWith('yards') ? 10 : 1), 0);
  const near = (r, list) => list.map(p => ({ p, d: gap(r, p) })).sort((a, b) => a.d - b.d)[0];
  const out = {}, took = {}, left = [];
  const give = (r, { p, d }) => { if (!(took[p.pid] <= d)) { out[p.pid] = r; took[p.pid] = d; } };
  for (const r of data.rows) {
    if (r[2] !== log.season) continue;
    const list = byName[normName(r[0]) + '|' + r[1]];
    if (list) give(r, near(r, list)); else left.push(r);
  }
  // Spelled differently: the same last name and position with near totals. Else a position
  // they list differently (the same name), or a changed name (a shared word), on closer totals.
  const last = k => k.split(' ').pop(), missed = [];
  for (const r of left) {
    const plays = (r[at.targets] || 0) + (r[at.carries] || 0), key = normName(r[0]), words = new Set(key.split(' ').filter(w => w.length > 2));
    const free = Object.values(me).filter(p => !out[p.pid]);
    const pick = (ok, max) => { const b = near(r, free.filter(ok)); return b && b.d <= max ? b : null; };
    const best = plays >= 5 && (pick(p => p.pos === r[1] && last(p.key) === last(key), 4 + plays * 0.1) || pick(p => p.key === key, 4 + plays * 0.1)
      || (plays >= 20 && pick(p => p.pos === r[1] && p.key.split(' ').some(w => words.has(w)), 3)));
    if (best) give(r, best); else if (plays >= 20) missed.push(r[0]);
  }
  return { by: out, missed, ...ppBase(log, ix, out, at) };
}
// Sleeper's own totals for the weeks the export covers, so every table has one set of yards.
// PlayerProfiler gives the catcher the yards after a lateral; the official stats, and Sleeper,
// give them to whoever ran (Mike Evans to Deebo Samuel, 80 yards, Week 3 of 2026). An export doesn't say how far it goes, so it's the
// week where everyone's carries and catches add up closest to theirs.
function ppBase(log, ix, by, at) {
  const keys = ['rec_tgt', 'rec', 'rec_yd', 'rush_att'], sum = {}, totals = {};
  let best = Infinity, through = 0;
  for (const pid of Object.keys(by)) sum[pid] = { rec_tgt: 0, rec: 0, rec_yd: 0, rush_att: 0 };
  for (const w of log.weeks) {
    let off = 0;
    for (const [pid, r] of Object.entries(by)) {
      for (const g of ix.by[pid] || []) if (g.w === w && !laVoided(log.season, w, g.team)) for (let i = 4; i < g.row.length; i += 2) {
        const k = log.keys[g.row[i]];
        if (keys.includes(k)) sum[pid][k] += g.row[i + 1];
      }
      off += Math.abs(sum[pid].rec - (r[at.receptions] || 0)) + Math.abs(sum[pid].rush_att - (r[at.carries] || 0));
    }
    if (off <= best) { best = off; through = w; for (const pid in sum) totals[pid] = { ...sum[pid] }; }
  }
  return { through, totals };
}
function ppMap(log) {
  let m = PP.maps.get(log);
  if (!m) PP.maps.set(log, m = ppMatch(log, PP.data));
  return m;
}
// Season totals only: part of a season, or one team of a player who was traded, stays blank.
function ppAdd(rows) {
  if (!PP.data?.rows.length) return;
  const at = PP.data.cols.map((c, i) => ['p.' + c, i + 3]), logs = {};
  for (const l of STP.logs) { const w = stpWeeksIn(l); logs[l.season] = l.weeks.every(x => w.has(x)) && l; }
  for (const r of rows) {
    const log = logs[r.season], map = log && ppMap(log), mine = map?.by[r.pid], own = map?.totals[r.pid];
    if (!mine || (STP.team && teamsOf(laSplitIndex(log).by[r.pid]) > 1)) continue;
    for (const [k, i] of at) r.t[k] = mine[i];
    Object.assign(r.t, { 'p.targets': own.rec_tgt, 'p.receiving_yards': own.rec_yd, 'p.touches': own.rush_att + own.rec });
  }
}

// ── The upload box, under the table ──
function ppDraw() {
  let el = document.getElementById('pp-card');
  const out = document.getElementById('stp-out');
  if (!PP.on || !out) return el?.remove();
  if (!el) { el = Object.assign(document.createElement('section'), { id: 'pp-card', className: 'az-sg-card' }); el.setAttribute('aria-label', 'Private columns'); out.after(el); }
  const d = PP.data, seasons = [...new Set((d?.rows || []).map(r => r[2]))].sort(), missed = d?.rows.length ? STP.logs.flatMap(l => ppMap(l).missed.map(n => `${n} (${l.season})`)) : [];
  const behind = d?.rows.length ? STP.logs.filter(l => seasons.includes(l.season) && ppMap(l).through < l.weeks[l.weeks.length - 1]).map(l => `${l.season} only goes through Week ${ppMap(l).through}`) : [];
  el.innerHTML = `<div class="az-sg-hdr"><h2>🔒 Private columns</h2><span class="az-sg-meta">Only your account can see these</span></div>
    <p class="az-sg-note" style="margin-top:0">${!d ? '' : d.rows.length ? `PlayerProfiler, ${stpRanges(seasons, '–', ', ')}, uploaded ${new Date(d.updated).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}. Season totals as of that export, so they're blank when you pick certain weeks, or one team of a player who was traded. Yards, targets, catches and carries are Sleeper's.${behind.length ? ` ${behind.join('; ')}: upload a newer export to catch up.` : ''}`
      : 'Nothing uploaded yet. Add a PlayerProfiler export to get routes, slot rate and evaded tackles.'}${missed.length ? ` Not matched to a player: ${esc(missed.join(', '))}.` : ''}</p>
    <div class="la-bar" style="margin:10px 0 4px"><input type="file" id="pp-file" accept=".csv,text/csv" hidden onchange="ppUpload(this.files[0])">
      <button class="lm-pill" onclick="document.getElementById('pp-file').click()"${PP.busy ? ' disabled' : ''}>${d?.rows.length ? 'Upload a newer export' : 'Upload an export (.csv)'}</button>
      ${d?.rows.length ? `<button class="lm-pill" onclick="ppRemove()"${PP.busy ? ' disabled' : ''}>Delete all of it</button>` : ''}
      <span class="${PP.err ? 'spl-warn' : 'az-sg-meta'}" style="margin:0" role="status">${esc(PP.msg)}</span></div>`;
}
async function ppCall(method, body) {
  const r = await fetch('/api/private/stats', { method, body, cache: 'no-store' });
  const d = await r.json().catch(() => null);
  if (!r.ok || !d) throw new Error(d?.error || (r.status === 404 ? 'Your sign-in has expired. Sign in again.' : "The private stats couldn't be reached. Try again."));
  return d;
}
function ppSet(d) { PP.data = d; PP.maps = new WeakMap(); }
async function ppChange(doing, call, done) {
  if (PP.busy) return;
  const seq = PP.seq;
  Object.assign(PP, { busy: true, msg: doing, err: false }); ppDraw();
  try { const d = await call(); if (seq !== PP.seq) return; ppSet(d); PP.msg = done(d); }
  catch (e) { if (seq !== PP.seq) return; PP.msg = e.message; PP.err = true; }
  PP.busy = false;
  if (document.getElementById('stp-out')) stpDraw();
}
function ppUpload(file) {
  if (file) ppChange('Uploading…', async () => ppCall('POST', await file.text()), d => `Saved. ${d.rows.length.toLocaleString('en-US')} player seasons stored.`);
}
function ppRemove() {
  if (confirm('Delete every PlayerProfiler number stored here? This cannot be undone; you would need to upload an export again.')) ppChange('Deleting…', () => ppCall('DELETE'), () => 'Deleted.');
}

// ── On and off with the owner's sign-in ──
async function ppOn() {
  if (PP.on) return;
  PP.on = true;
  const seq = ++PP.seq;
  for (const [tb, cols] of Object.entries(PP_COLS)) for (const c of cols) LA_STATS[tb].splice(LA_STATS[tb].findIndex(x => x.group === PP_BEFORE[c.group]), 0, c);
  STP.priv = { add: ppAdd, draw: ppDraw };
  if (STP.q && !STP.touched) stpReadCols(STP.q);      // a link that sorts or filters by one of these
  try { const d = await ppCall('GET'); if (seq !== PP.seq) return; ppSet(d); }
  catch (e) { if (seq !== PP.seq) return; PP.msg = e.message; PP.err = true; }
  if (LAV.tab === 'stats' && STP.logs.length) { stpDraw(); LAV.onState?.(); }
}
function ppOff() {
  if (!PP.on) return;
  PP.seq++;
  Object.assign(PP, { on: false, data: null, maps: new WeakMap(), msg: '', err: false, busy: false });
  STP.priv = null;
  for (const tb of Object.keys(PP_COLS)) {
    LA_STATS[tb].splice(0, Infinity, ...LA_STATS[tb].filter(c => !c.priv));
    const gone = new Set(PP_COLS[tb].map(c => c.key));
    if (gone.has(STP.sort[tb]?.key)) delete STP.sort[tb];
    if (STP.conds[tb]) STP.conds[tb] = STP.conds[tb].filter(c => !gone.has(c.key));
  }
  ppDraw();
  if (document.getElementById('stp-out') && STP.logs.length) stpDraw();
}
