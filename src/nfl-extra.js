// The stats Sleeper doesn't have, or has wrong, from nflverse (CC BY 4.0: credit it
// wherever they show), matched to Sleeper's players and stored beside the log:
//
//   GET /api/nfl/extra?season=   {season, weeks, cols, rows: [[pid, week, …cols]], ryoe: {pid: [yards, carries]}, rookie: {pid: season}}
//
// A row is there for every game that was matched, zeros included (trailing ones are
// cut), so a missing row means unknown.
//   passAir, recAir    INTENDED air yards. Sleeper's only count completions: no ADOT
//   fdPass … fdRec     first downs, touchdowns included as the NFL does. Sleeper leaves
//                      them out from 2019 on
//   rzRush, rzTgt      carries and targets from the 20 in, no 2-point tries. Sleeper's
//                      2018 is mostly missing
//   cpoe, cpoeN        completion % over expected, summed over the passes it rates
//   ryoe, ryoeAtt      Next Gen Stats' rush yards over expected: only games with 10+
//                      carries. `ryoe` on the file is its whole-season line, which
//                      counts every carry but only lists regular runners
//   run10, rec20       runs of 10+ yards (scrambles included), catches of 20+
//   yac                yards after contact, only where Sleeper has none for the game
//                      (much of Week 18, 2025)
//   rookie             his first season on an NFL roster, played in it or not
const COLS = ['passAir', 'recAir', 'scr', 'fdPass', 'fdRush', 'fdRec', 'rzRush', 'rzTgt', 'cpoe', 'cpoeN', 'ryoe', 'ryoeAtt', 'run10', 'rec20', 'yac'];
const BASE = 'https://github.com/nflverse/nflverse-data/releases/download';
const TEAM = { LAR: 'LA', WSH: 'WAS', JAC: 'JAX', OAK: 'LV' };      // Sleeper's → nflverse's

const nameKey = s => String(s || '').toLowerCase().replace(/[^a-z ]/g, '').replace(/ (jr|sr|ii|iii|iv|v)$/, '').replace(/ /g, '');

export function csvCells(line) {
  if (!line.includes('"')) return line.split(',');
  const out = [];
  let cell = '', quoted = false;
  for (const part of line.split('"')) {
    if (quoted) cell += part;
    else {
      const bits = part.split(',');
      cell += bits[0];
      for (let i = 1; i < bits.length; i++) { out.push(cell); cell = bits[i]; }
    }
    quoted = !quoted;
  }
  out.push(cell);
  return out;
}

// GitHub hosts the files, and Cloudflare's connection to it can fail for a while (525).
async function download(url, tries = 5) {
  for (let i = 1; ; i++) {
    const r = await fetch(url, { headers: { 'User-Agent': 'dr-stats/1.0' } }).catch(e => ({ status: e.message, url }));
    if (r.ok) return r;
    r.body?.cancel();
    if (i === tries || (r.status >= 400 && r.status < 500 && r.status !== 429)) throw new Error(`nflverse answered ${r.status} for ${url.split('/').pop()} (${new URL(r.url || url).hostname}, try ${i})`);
    await new Promise(s => setTimeout(s, 400 * 2 ** (i - 1)));
  }
}

// Read a CSV as it downloads (a season's play-by-play is 85 MB unzipped, about a
// second's work). `row` gets a getter by column name.
export async function eachRow(url, row) {
  const r = await download(url);
  const text = (url.endsWith('.gz') ? r.body.pipeThrough(new DecompressionStream('gzip')) : r.body).pipeThrough(new TextDecoderStream());
  let rest = '', at = null;
  const line = l => {
    l = l.replace(/\r$/, '');
    if (!at) { at = Object.fromEntries(csvCells(l).map((k, i) => [k, i])); return; }
    if (!l) return;
    const c = csvCells(l);
    row(k => c[at[k]]);
  };
  for await (const chunk of text) {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop();
    lines.forEach(line);
  }
  if (rest) line(rest);
}

// Finds a log row among another source's games: [{name, team (nflverse's code), week, att, car, tgt, rec, yds}].
// By name (two of a name on one team: the Jets' Michael Carters, told apart by
// carries and targets); spelled differently, by an identical line that week.
// (row, n: its stats by name) → the game, or null when it's missing or ambiguous.
export function matchGames(log, stats) {
  const add = (m, k, v) => (m.get(k) || m.set(k, []).get(k)).push(v), byName = new Map(), byLine = new Map();
  for (const s of stats) {
    add(byName, `${s.week}|${s.team}|${nameKey(s.name)}`, s);
    add(byLine, `${s.week}|${s.team}|${s.att}|${s.tgt}|${s.rec}|${s.yds}`, s);
  }
  return (r, n) => {
    const team = TEAM[r[2]] || r[2];
    let hit = byName.get(`${r[1]}|${team}|${nameKey(log.players[r[0]][0])}`);
    if (hit?.length > 1) hit = hit.filter(s => s.car === n('rush_att') && s.tgt === n('rec_tgt') && s.att === n('pass_att'));
    if (hit?.length !== 1) hit = n('pass_att') || n('rec_tgt') ? byLine.get(`${r[1]}|${team}|${n('pass_att')}|${n('rec_tgt')}|${n('rec')}|${n('rec_yd')}`) : null;
    return hit?.length === 1 ? hit[0] : null;
  };
}

// Pure: the season's log file + what nflverse says → the extra file.
//   stats:   [{id, name, team, week, att, car, tgt, rec, yds, passAir, recAir, fdPass, fdRush, fdRec}]
//   plays:   {"id|week": {scr, rzRush, rzTgt, cpoe, cpoeN, run10, rec20}}
//   contact: {"week|TEAM|name": {yac}}
//   ngs:     [{id, week (0 = season), yards, att}]
//   first:   {id: rookie season}
export function buildExtra(log, stats, plays = {}, contact = {}, ngs = [], first = {}) {
  const key = Object.fromEntries(log.keys.map((k, i) => [k, i])), find = matchGames(log, stats);
  const over = Object.fromEntries(ngs.map(n => [`${n.id}|${n.week}`, n]));
  const rows = [], through = new Set(stats.map(s => s.week)), pids = {}, carries = {};
  let missed = 0;
  for (const r of log.rows) {
    const v = {};
    for (let i = 4; i < r.length; i += 2) v[r[i]] = r[i + 1];
    const n = k => v[key[k]] || 0, week = r[1], team = TEAM[r[2]] || r[2];
    if (!through.has(week) || !(n('pass_att') || n('rec_tgt') || n('rush_att'))) continue;
    const id = `${week}|${team}|${nameKey(log.players[r[0]][0])}`;
    const s = find(r, n);
    if (!s) { missed++; continue; }
    const o = over[`${s.id}|${week}`];
    const all = { ...s, ...plays[`${s.id}|${week}`], ...(o && { ryoe: o.yards, ryoeAtt: o.att }), ...(n('rush_att') && !n('rush_yac') ? contact[id] : null) };
    pids[s.id] = r[0]; carries[s.id] = (carries[s.id] || 0) + n('rush_att');
    const row = COLS.map(c => Math.round((all[c] || 0) * 100) / 100);
    while (row.length && !row[row.length - 1]) row.pop();
    rows.push([r[0], week, ...row]);
  }
  // The season line can already hold a game from the week being played. Take that game
  // off when it's listed; a few carries more are let through until the week is done.
  const last = Math.max(0, ...through), ryoe = {};
  for (const s of ngs) {
    if (s.week || !pids[s.id]) continue;
    const late = ngs.filter(n => n.id === s.id && n.week > last), yards = s.yards - late.reduce((t, n) => t + n.yards, 0), att = s.att - late.reduce((t, n) => t + n.att, 0);
    if (Math.abs(att - carries[s.id]) < 10) ryoe[pids[s.id]] = [Math.round(yards * 100) / 100, att];
  }
  return { extra: { season: log.season, weeks: [...through].sort((a, b) => a - b), cols: COLS, rows, ryoe, rookie: Object.fromEntries(Object.entries(pids).filter(([id]) => first[id]).map(([id, pid]) => [pid, first[id]])) }, missed };
}

export async function pullExtra(log) {
  const y = log.season, stats = [], plays = {}, contact = {}, ngs = [], first = {}, num = v => Number(v) || 0;   // 'NA' and '' are 0
  const done = new Set(log.weeks);       // never a half-played week
  await Promise.all([
    eachRow(`${BASE}/stats_player/stats_player_week_${y}.csv`, g => {
      if (g('season_type') !== 'REG' || !done.has(+g('week'))) return;
      stats.push({ id: g('player_id'), name: g('player_display_name'), team: g('team'), week: +g('week'), att: num(g('attempts')), car: num(g('carries')), tgt: num(g('targets')),
        rec: num(g('receptions')), yds: num(g('receiving_yards')), passAir: num(g('passing_air_yards')), recAir: num(g('receiving_air_yards')),
        fdPass: num(g('passing_first_downs')), fdRush: num(g('rushing_first_downs')), fdRec: num(g('receiving_first_downs')) });
    }),
    // A play wiped out by a penalty names nobody.
    eachRow(`${BASE}/pbp/play_by_play_${y}.csv.gz`, g => {
      if (g('season_type') !== 'REG') return;
      const week = +g('week'), rusher = g('rusher_player_id'), target = g('receiver_player_id'), passer = g('passer_player_id');
      const add = (id, k, v) => { if (id && id !== 'NA') { const p = plays[`${id}|${week}`] ||= {}; p[k] = (p[k] || 0) + v; } };
      if (g('qb_scramble') === '1') add(rusher, 'scr', 1);
      const cpoe = g('cpoe');
      if (cpoe && cpoe !== 'NA') { add(passer, 'cpoe', +cpoe); add(passer, 'cpoeN', 1); }
      if (g('two_point_attempt') === '1') return;
      if (num(g('rushing_yards')) >= 10) add(rusher, 'run10', 1);
      if (num(g('receiving_yards')) >= 20) add(target, 'rec20', 1);
      const spot = g('yardline_100');
      if (spot && +spot <= 20) { if (g('rush_attempt') === '1') add(rusher, 'rzRush', 1); add(target, 'rzTgt', 1); }
    }),
    eachRow(`${BASE}/pfr_advstats/advstats_week_rush_${y}.csv`, g => {
      if (g('game_type') === 'REG') contact[`${+g('week')}|${g('team')}|${nameKey(g('pfr_player_name'))}`] = { yac: num(g('rushing_yards_after_contact')) };
    }),
    eachRow(`${BASE}/players/players.csv`, g => { if (num(g('rookie_season'))) first[g('gsis_id')] = num(g('rookie_season')); }),
    eachRow(`${BASE}/nextgen_stats/ngs_rushing.csv.gz`, g => {
      if (+g('season') === y && g('season_type') === 'REG') ngs.push({ id: g('player_gsis_id'), week: +g('week'), yards: num(g('rush_yards_over_expected')), att: num(g('rush_attempts')) });
    }),
  ]);
  const { extra, missed } = buildExtra(log, stats, plays, contact, ngs, first);
  if (!extra.rows.length || missed > extra.rows.length * 0.05) throw new Error(`nflverse ${y}: ${missed} games not matched, ${extra.rows.length} matched`);
  return extra;
}
