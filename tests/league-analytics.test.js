// WAR, tiers and adjusted points allowed (pages/league-analytics.js) plus the
// worker's file builder (src/nfl-log.js). Reads League Assist's shared files from
// the sleeper-helper checkout beside this one.
// Run: node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const pages = path.join(__dirname, '..', 'pages');
const helper = path.join(__dirname, '..', '..', 'sleeper-helper', 'pages');
const src = [[helper, 'shared-core.js'], [helper, 'shared-utils.js'], [pages, 'league-analytics.js']].map(f => fs.readFileSync(path.join(...f), 'utf8')).join('\n');
const ctx = { console, URLSearchParams, location: { hostname: 'helper.ffhistorian.com' }, window: { addEventListener() {} } };
vm.createContext(ctx);
const E = vm.runInContext(`${src}\n;({ laPhi, laSlots, laWar, laTiers, laDefense, laOtherSlots, laPosTiers, laFill, LA_MATCH, laOppLook, laBaseline, laSplitGames, laSplitLine, laTeammates, laSeasonBar, laStatRows, laStatVal, LA_STATS, laExpected })`, ctx);
const plain = v => JSON.parse(JSON.stringify(v));
const worker = import('../src/nfl-log.js');
const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} vs ${b}`);

const logOf = async games => {
  const { buildFiles } = await worker;
  const by = {};
  for (const [w, pid, pos, team, opp, yd] of games) (by[w] ||= []).push({ pid, name: pid, pos, team, opp, s: { rec_yd: yd } });
  return plain(buildFiles(2026, by));
};
const PT = { rec_yd: 1 };

test('normal curve', () => { near(E.laPhi(0), 0.5, 1e-6); near(E.laPhi(1.96), 0.975, 1e-4); near(E.laPhi(-1), 1 - E.laPhi(1), 1e-9); });

test('slots: offence only, dedicated before flexes, narrowest flex first', () => {
  assert.deepEqual(Object.keys(plain(E.laSlots(['SUPER_FLEX', 'FLEX', 'REC_FLEX', 'WR', 'QB', 'K', 'DL', 'IDP_FLEX', 'BN']))), ['QB', 'WR', 'REC_FLEX', 'FLEX', 'SUPER_FLEX']);
});

test('replacement is the best player left out, and slots average every position in them', () => {
  const l = [['QB', 30], ['WR', 20], ['QB', 18], ['WR', 10], ['QB', 4]].map(([pos, v]) => ({ pos, v }));
  const f = plain(E.laFill(l, { QB: 1, SUPER_FLEX: 1 }, 1));
  assert.equal(f.rep.QB.v, 18); assert.equal(f.rep.WR.v, 10);
  assert.equal(f.avg.QB, 25);   // (QB slot 30 + superflex 20) / 2
  assert.equal(f.avg.WR, 20);   // superflex only
});

test('a position no slot takes is worth nothing', async () => {
  const { log } = await logOf([[1, 'q', 'QB', 'A', 'B', 50], [1, 'w1', 'WR', 'A', 'B', 20], [1, 'w2', 'WR', 'B', 'A', 5]]);
  const r = E.laWar(log, { scoring: PT, rosterPositions: ['WR'], teams: 1 });
  assert.equal(r.players.q.war, 0); assert.equal(r.players.w1.porp, 15);
});

test('week 18 never counts', async () => {
  const { log } = await logOf([[17, 'a', 'WR', 'A', 'B', 20], [18, 'a', 'WR', 'A', 'B', 90]]);
  assert.equal(E.laWar(log, { scoring: PT, rosterPositions: ['WR'], teams: 1 }).players.a.g, 1);
});

test('before 2021 the fantasy season ends in week 16 and the NFL plays 17 weeks', async () => {
  const { buildFiles, completedWeeks } = await worker;
  const wk = v => [{ pid: 'a', name: 'a', pos: 'WR', team: 'A', opp: 'B', s: { rec_yd: v } }];
  const { log } = plain(buildFiles(2020, { 16: wk(20), 17: wk(90) }));
  assert.equal(E.laWar(log, { scoring: PT, rosterPositions: ['WR'], teams: 1 }).players.a.pts, 20);
  assert.equal(completedWeeks({ season: '2026', season_type: 'regular', week: 3 }, 2020), 17);
  assert.equal(completedWeeks({ season: '2026', season_type: 'regular', week: 3 }, 2021), 18);
});

test('baseline: 1QB leagues get their own, anything that can start two QBs gets superflex', () => {
  const b = (...p) => E.laBaseline([...p, 'RB', 'WR', 'BN']).label;
  assert.equal(b('QB', 'FLEX'), '1QB'); assert.equal(b('QB', 'SUPER_FLEX'), 'superflex');
  assert.equal(E.laBaseline(['QB']).scoring.bonus_rec_te, undefined); assert.equal(E.laBaseline(['SUPER_FLEX']).scoring.bonus_rec_te, 0.5);
  assert.equal(b('SUPER_FLEX'), 'superflex'); assert.equal(b('QB', 'QB'), 'superflex');
});

test('tiers follow the gaps: 2 elite, 7 good, 12 meh', () => {
  const v = [2.0, 1.9, ...[1.05, 1.03, 1.0, 1.0, 0.98, 0.96, 0.95], ...Array.from({ length: 12 }, (_, i) => 0.3 - i * 0.01)];
  assert.deepEqual(plain(E.laTiers(v)), [[0, 2], [2, 9], [9, 21]]);
  assert.deepEqual(plain(E.laTiers([1, 1, 1])), [[0, 3]]);
  assert.deepEqual(plain(E.laTiers([])), []);
});

test('points allowed compares each offence with its other games', async () => {
  // A scores 10 and 20 elsewhere (avg 15), 6 against D → −9. B scores 30 elsewhere, 33 against D → +3.
  const { defense } = await logOf([[1, 'a', 'WR', 'A', 'X', 10], [2, 'a', 'WR', 'A', 'Y', 20], [3, 'a', 'WR', 'A', 'D', 6],
    [1, 'b', 'WR', 'B', 'X', 30], [2, 'b', 'WR', 'B', 'D', 33]]);
  const d = plain(E.laDefense(defense, PT)).WR.D;
  near(d.adj, -3); near(d.raw, 19.5); assert.equal(d.g, 2); 
  const w = plain(E.laDefense(defense, PT)).WR;   // the ends of the scale are the extremes
  assert.equal(Math.max(...Object.values(w).map(t => t.heat)), 1); assert.equal(Math.min(...Object.values(w).map(t => t.heat)), -1);
});

test('worker: a season with no games yet is empty, a missing week is an error', async () => {
  const { handleNflLog } = await worker;
  const p = { first_name: 'A', last_name: 'B', position: 'WR' };
  const full = Array.from({ length: 250 }, (_, i) => ({ player_id: i, player: p, team: 'KC', opponent: 'LV', stats: { gp: 1, rec: 1 } }));
  const run = async (state, week) => {
    const kv = {}, real = globalThis.fetch;
    const env = { SLEEPER_KV: { get: async () => null, getWithMetadata: async () => ({ value: null }), put: async (k, v, o) => { kv[k] = o; } } };
    globalThis.fetch = async u => Response.json(String(u).includes('/state/') ? state : week(Number(String(u).match(/\/(\d+)\?/)[1])));
    try { const r = await handleNflLog(env, new URL('https://x/api/nfl/log?season=2027')); return { status: r.status, body: await r.text(), kv }; }
    finally { globalThis.fetch = real; }
  };
  const off = await run({ season: '2027', season_type: 'off', week: 0 }, () => []);
  assert.equal(off.status, 200); assert.deepEqual(JSON.parse(off.body).weeks, []); assert.ok(off.kv.nfl_log_v3_2027.expirationTtl);
  const on = { season: '2027', season_type: 'regular', week: 5 };
  assert.deepEqual(JSON.parse((await run(on, () => full)).body).weeks, [1, 2, 3, 4]);
  const hole = await run(on, w => w === 3 ? [] : full);
  assert.equal(hole.status, 502); assert.equal(hole.kv.nfl_log_v3_2027, undefined);
});

test('worker: only finished weeks, players who played, no rates', async () => {
  const { completedWeeks, weekRows } = await worker;
  assert.equal(completedWeeks({ season: '2026', season_type: 'regular', week: 17 }, 2026), 16);
  assert.equal(completedWeeks({ season: '2026', season_type: 'pre', week: 2 }, 2026), 0);
  assert.equal(completedWeeks({ season: '2026', season_type: 'post', week: 2 }, 2026), 18);
  assert.equal(completedWeeks({ season: '2026', season_type: 'regular', week: 3 }, 2024), 18);
  const p = { first_name: 'A', last_name: 'B', position: 'FB' };
  const rows = weekRows([{ player_id: 1, player: p, team: 'KC', opponent: 'LV', stats: { gp: 1, rush_yd: 9, rush_ypa: 3, bonus_rec_rb: 1, bonus_rush_yd_100: 1, pts_ppr: 4, rec: 0 } },
    { player_id: 2, player: p, team: 'KC', opponent: 'LV', stats: { gms_active: 1 } }]);
  assert.deepEqual(rows.map(r => [r.pos, r.s]), [['RB', { rush_yd: 9, bonus_rush_yd_100: 1 }]]);
});

test('opponent colour: none with too few games, a shade by strength after that', async () => {
  const rows = [];
  for (let wk = 1; wk <= 6; wk++) for (const [t, o, base] of [['A', 'D', 30], ['B', 'E', 10], ['C', 'F', 20]]) {
    rows.push([wk * 2 - 1, t, 'WR', t, o, base], [wk * 2, t, 'WR', t, 'Z' + wk, 20]);
  }
  E.LA_MATCH.file = (await logOf(rows)).defense; E.LA_MATCH.by.clear();
  assert.match(E.laOppLook(PT, 'WR', 'vs D').style, /--c-green\) 60%/);
  assert.match(E.laOppLook(PT, 'WR', '@E').style, /--c-red\) 60%/);
  assert.equal(E.laOppLook(PT, 'WR', 'F').style, '');      // exactly average
  assert.equal(E.laOppLook(PT, 'WR', 'Z1').style, '');     // one game
  assert.equal(E.laOppLook(PT, 'K', 'D').style, '');
});

test('IDP slots widen the spread, K and D/ST never count: WAR shrinks, points over replacement stay', async () => {
  const { buildOther } = await worker;
  const { log } = await logOf([[1, 'a', 'WR', 'A', 'B', 30], [1, 'b', 'WR', 'B', 'A', 20], [1, 'c', 'WR', 'C', 'D', 8]]);
  const other = plain(buildOther(2026, { 1: [{ pos: 'DL', s: { idp_tkl: 14 } }, { pos: 'DL', s: { idp_tkl: 4 } }, { pos: 'DL', s: { idp_tkl: 1 } }, { pos: 'K', s: { idp_tkl: 99 } }] })).other;
  const opts = { scoring: { ...PT, idp_tkl: 1 }, rosterPositions: ['WR', 'K', 'DEF', 'DL', 'BN'], teams: 2 };
  const off = E.laWar(log, opts).players.a, on = E.laWar(log, { ...opts, otherSlots: E.laOtherSlots(opts.rosterPositions), other }).players.a;
  assert.equal(on.porp, off.porp);
  near(off.war, E.laPhi(5 / 5) - E.laPhi(-17 / 5)); near(on.war, E.laPhi(5 / 10) - E.laPhi(-17 / 10));   // DL spread: sd(14, 4) = 5
  assert.deepEqual(plain(E.laOtherSlots(['QB', 'FLEX', 'K', 'DEF', 'BN'])), {});
  assert.equal(E.laWar(log, { ...opts, otherSlots: {}, other }).players.a.war, off.war);                 // devy: no slots, no change
});

test('worker: K, D/ST and IDP lines keep what a league scores', async () => {
  const { otherRows } = await worker;
  const row = (position, stats) => ({ player: { position }, stats: { gp: 1, ...stats } });
  assert.deepEqual(otherRows([row('CB', { idp_tkl_solo: 3, idp_tkl_loss: 1, pts_idp: 9, def_snp: 60 }), row('DEF', { pts_allow_0: 1, pts_allow: 0, pts_std: 12, fan_pts_allow_qb: 9 }), row('QB', { pass_yd: 9 })]),
    [{ pos: 'DB', s: { idp_tkl_solo: 3, idp_tkl_loss: 1 } }, { pos: 'DEF', s: { pts_allow_0: 1 } }]);
});

test('tiers skip players with under a quarter of the games', () => {
  const p = (pid, war, g) => ({ pid, pos: 'TE', war, g });
  const res = { weeks: Array(16), pos: { TE: { started: 2 } }, players: { a: p('a', 1, 15), b: p('b', -0.1, 14), c: p('c', 0, 1) } };
  assert.deepEqual(plain(E.laPosTiers(res, 'TE')).flat().map(x => x.pid), ['a', 'b']);
});

test('season-long bar: five players around the cutoff, weighted by games', () => {
  const l = [[300, 15], [200, 10], [190, 10], [180, 12], [173, 10], [174, 12], [140, 10], [10, 1]].map(([tot, g]) => ({ tot, g }));
  near(E.laSeasonBar(l, 4), (190 + 180 + 173 + 174 + 140) / (10 + 12 + 10 + 12 + 10));   // ranks 3-7, centred on the 5th
  const swapped = [...l.slice(0, 4), l[5], l[4], ...l.slice(6)];
  near(E.laSeasonBar(swapped, 4), E.laSeasonBar(l, 4));   // two players trading places moves nothing
  assert.equal(E.laSeasonBar(l, 8), 0);                   // everyone starts
});

test('season-long WAR reads the five-player bar', async () => {
  const { log } = await logOf([60, 50, 40, 30, 20, 10].map((yd, i) => [1, 'w' + i, 'WR', 'A' + i, 'B' + i, yd]));
  const r = E.laWar(log, { scoring: PT, rosterPositions: ['WR'], teams: 3 });
  near(r.pos.WR.repS, 30);              // w1-w5: 50, 40, 30, 20, 10
  near(r.players.w0.porpS, 30); near(r.players.w3.warS, 0);
  assert.equal(r.pos.WR.rep, 30);       // week by week is still the best one left out
});

// ── Player splits ──
const splitLog = async (season, games) => {       // [week, pid, team, stats, snap]
  const { buildFiles } = await worker, by = {};
  for (const [w, pid, team, s, snap = 80] of games) (by[w] ||= []).push({ pid, name: pid, pos: 'WR', team, opp: 'X', s, snap });
  return plain(buildFiles(season, by)).log;
};
const kinds = (logs, opts) => Object.fromEntries(plain(E.laSplitGames(logs, 'a', 'b', opts)).map(g => [g.w, g.kind]));

test('splits: B out hurt is without, a cameo counts for neither side, special teams only is without', async () => {
  const a = w => [w, 'a', 'A', { rec_tgt: 5 }];
  const log = await splitLog(2025, [a(1), a(2), a(3), a(4), a(5), [2, 'b', 'A', { rec_tgt: 4 }], [3, 'b', 'A', { rec_tgt: 1 }, 10], [4, 'b', 'A', { kr: 1 }, 0]]);
  assert.deepEqual(kinds([log]), { 1: 'without', 2: 'with', 3: 'short', 4: 'without', 5: 'without' });
  assert.equal(kinds([log], { min: 5 })[3], 'with');
});

test('splits: games when B was on another team are set aside unless asked for', async () => {
  const a = w => [w, 'a', 'A', { rec_tgt: 5 }];
  const log = await splitLog(2025, [a(1), a(2), a(3), a(4), [1, 'b', 'A', { rec: 1 }], [3, 'b', 'Z', { rec: 1 }]]);
  assert.deepEqual(kinds([log]), { 1: 'with', 2: 'without', 3: 'apart', 4: 'apart' });
  assert.deepEqual(kinds([log], { apart: true }), { 1: 'with', 2: 'without', 3: 'without', 4: 'without' });
  const before = await splitLog(2024, [a(1)]);                          // a season B never played
  assert.deepEqual(kinds([before]), { 1: 'apart' });
});

test('splits: per-game line, target share over team targets, and the teammate list', async () => {
  const log = await splitLog(2025, [[1, 'a', 'A', { rec_tgt: 6, rec_yd: 50, rec_td: 1 }], [2, 'a', 'A', { rec_tgt: 9, rec_yd: 100 }], [1, 'b', 'A', { rec_tgt: 14 }], [2, 'c', 'A', { rec_tgt: 11 }], [1, 'z', 'Z', { rec_tgt: 9 }]]);
  const g = E.laSplitGames([log], 'a', 'b', { scoring: PT }), l = plain(E.laSplitLine(g, 'WR'));
  near(l.recy, 75); near(l.td, 0.5); near(l.pts, 75); near(l.share, 15 / 40 * 100);
  assert.equal(E.laSplitLine([], 'WR'), null);
  assert.deepEqual(plain(E.laTeammates([log], 'a')).map(m => [m.pid, m.with, m.without]), [['b', 1, 1], ['c', 1, 1]]);
});

test('splits: shares, YPTPA and air yards use the right games', async () => {
  const log = await splitLog(2025, [[1, 'a', 'A', { rec_tgt: 4, rec_yd: 40, rush_att: 5, rush_yd: 30, rush_td: 1 }, 60], [2, 'a', 'A', { rec_tgt: 6, rec_yd: 60, rec_td: 1 }, 80], [3, 'a', 'A', {}, 10],
    [1, 'q', 'A', { pass_att: 20, pass_cmp: 15, rush_att: 5 }], [2, 'q', 'A', { pass_att: 30, pass_cmp: 15 }], [3, 'q', 'A', { pass_att: 50 }]]);
  const line = (rows, pos = 'RB', pid = 'a') => plain(E.laSplitLine(E.laSplitGames([log], pid, 'zz', { apart: true, scoring: PT, extras: !rows ? {} : { 2025: { cols: ['recAir', 'rzTgt', 'passAir', 'fdPass'], rows } } }), pos));
  const l = line([['a', 1, 30, 2], ['a', 2, 60, 1], ['q', 1, 30, 0, 160, 8], ['q', 2, 0, 0, 240, 12], ['q', 3]]);
  near(l.snap, 50); near(l.rshare, 50); near(l.ypc, 6); near(l.rtd, 1 / 3); near(l.rectd, 1 / 3); near(l.yptpa, 1);
  near(l.ashare, 22.5); near(l.adot, 9); near(l.rzt, 1);                       // week 3: no touches, so zero, and it counts as a game
  const gap = line([['a', 1, 30, 2], ['q', 1, 0, 0, 60]]);                      // weeks 2 and 3 not in the file: left out, not zero
  near(gap.ashare, 50); near(gap.adot, 7.5); near(gap.rzt, 2);
  const none = line();
  assert.equal(none.ashare, null); assert.equal(none.adot, null); assert.equal(none.rzt, null); near(none.rec, 0);
  const q = line([['q', 1, 0, 0, 160, 8], ['q', 2, 0, 0, 240, 12]], 'QB', 'q');
  near(q.pa, 100 / 3); near(q.pc, 10); near(q.cmpp, 30); near(q.padot, 8); near(q.p1d, 10);
});

test('splits: a lineman can be the teammate', async () => {
  const { lineRows, buildLine } = await worker, a = w => [w, 'a', 'A', { rec_tgt: 5 }];
  const man = (id, position, off_snp, gp = 1) => ({ player_id: id, team: 'A', player: { first_name: 'L', last_name: id, position }, stats: { gp, off_snp, st_snp: 5, tm_off_snp: 60 } });
  const log = await splitLog(2025, [a(1), a(2), a(3), a(4)]);
  const { line } = plain(buildLine(2025, { 1: lineRows([man('t', 'T', 60), man('te', 'TE', 60), man('x', 'G', 60, 0)]), 2: [], 3: lineRows([man('t', 'T', 6)]), 4: lineRows([man('t', 'T', undefined)]) }));
  assert.deepEqual(line.rows, [['t', 1, 'A', 100], ['t', 3, 'A', 10], ['t', 4, 'A', 0]]);      // no tight end, nobody inactive
  const lines = { 2025: line }, g = plain(E.laSplitGames([log], 'a', 't', { lines }));
  assert.deepEqual(g.map(x => [x.w, x.kind]), [[4, 'without'], [3, 'short'], [2, 'without'], [1, 'with']]);
  assert.deepEqual(plain(E.laTeammates([log], 'a', { lines })).map(m => [m.name, m.pos, m.with, m.without]), [['L t', 'OL', 1, 2]]);
  assert.deepEqual(plain(E.laTeammates([log], 'a')), []);
});

test('worker: snap share comes from offensive snaps, or all snaps before 2020', async () => {
  const { weekRows } = await worker, p = { first_name: 'A', last_name: 'B', position: 'WR' };
  const r = weekRows([{ off_snp: 30, st_snp: 9, tm_off_snp: 60 }, { snp: 70, tm_off_snp: 60 }, { st_snp: 9, tm_off_snp: 60 }].map((s, i) => ({ player_id: i, player: p, team: 'KC', opponent: 'LV', stats: { gp: 1, ...s } })));
  assert.deepEqual(r.map(x => x.snap), [50, 100, 0]); assert.deepEqual(r[1].s, {});
});

// ── Player stats ──
test('splits: night and day, opponents and coaches put each game on the right side', async () => {
  const log = await splitLog(2018, [[1, 'a', 'A', { rec_tgt: 1 }], [2, 'a', 'A', { rec_tgt: 2 }], [3, 'a', 'B', { rec_tgt: 3 }], [4, 'a', 'B', { rec_tgt: 4 }]]);
  for (const [i, opp] of ['OAK', 'X', 'X', 'Y'].entries()) log.rows[i][3] = opp;
  const games = { 2018: { rows: [[1, 'A', '18:59', 'Hal', 'Oz', 'D1'], [1, 'LV', '18:59', 'Jon', 'Jon', 'Jon'], [2, 'A', '19:00', 'Hal', 'Oz', 'D1'], [2, 'X', '19:00', 'Xi', 'O', 'Dee'],
    [3, 'B', '09:30', 'Oz', 'Oz', 'D2'], [3, 'X', '09:30', 'New', 'O', 'Dee']] } };                 // week 4 isn't in the file
  const on = (by, ...vals) => plain(E.laSplitGames([log], 'a', '', { scoring: PT, by, vals, games })).reverse().map(g => ({ with: 1, without: 0, unknown: null })[g.kind]);
  assert.deepEqual(on('time', 'night'), [0, 1, 0, null]);
  assert.deepEqual(on('opp', 'LV'), [1, 0, 0, null]);
  assert.deepEqual(on('opp', 'LV', 'X'), [1, 1, 1, null]);
  assert.deepEqual(on('vs', 'h:Jon'), [1, 0, 0, null]);
  assert.deepEqual(on('vs', 'd:Dee'), [0, 1, 1, null]);
  assert.deepEqual(on('with', 'o:Oz'), [1, 1, 1, null]);
  assert.deepEqual(on('with', 'h:Oz'), [0, 0, 1, null]);
});

test('games file: two rows a game in Sleeper team codes, and a hole in the coaches fails', async () => {
  const { buildGames } = await import('../src/nfl-games.js');
  const kicks = Array.from({ length: 256 }, (_, i) => ({ week: i + 1, home: 'LA', away: 'OAK', at: '20:20' }));
  const calls = Object.fromEntries(kicks.flatMap(k => [[`${k.week}|LAR`, ['H', 'O', 'D']], [`${k.week}|LV`, ['h', 'o', 'd']]]));
  const f = buildGames(2018, kicks, calls);
  assert.deepEqual(f.rows.slice(0, 2), [[1, 'LV', '20:20', 'h', 'o', 'd'], [1, 'LAR', '20:20', 'H', 'O', 'D']]);
  assert.throws(() => buildGames(2018, kicks, {}), /incomplete/);
  assert.throws(() => buildGames(2018, kicks.slice(9, 99), calls));
});

const extra = import('../src/nfl-extra.js');
const statOf = (row, table, key) => E.laStatVal(E.LA_STATS[table].find(c => c.key === key), row.t);

test('player stats: weeks, team and traded players', async () => {
  const log = await splitLog(2025, [[1, 'a', 'A', { rec_tgt: 4, rec: 2, rec_yd: 30, rec_yar: 10 }], [2, 'a', 'A', { rec_tgt: 6, rec: 3, rec_yd: 20 }], [3, 'a', 'B', { rec_tgt: 5, rec: 5, rec_yd: 50 }],
    [1, 'm', 'A', { rec_tgt: 6 }], [4, 'n', 'A', { kr: 1 }, 0]]);
  const run = o => E.laStatRows([log], {}, { table: 'rec', pos: ['WR'], weeksIn: l => new Set(l.weeks), ...o });
  const a = run({ pids: ['a'] })[0];
  assert.equal(a.team, 'A/B'); assert.equal(a.g, 3); assert.equal(statOf(a, 'rec', 'recy'), 100); assert.equal(statOf(a, 'rec', 'yacr'), 1);
  near(statOf(a, 'rec', 'share'), 71.4); assert.equal(statOf(a, 'rec', 'adot'), null);      // 15 of 21; no air yards file
  const onA = run({ pids: ['a'], team: 'A' })[0];
  assert.equal(onA.team, 'A'); assert.equal(onA.g, 2); assert.equal(statOf(onA, 'rec', 'recy'), 50);
  assert.equal(run({ pids: ['a'], weeksIn: () => new Set([2, 3]) })[0].g, 2);
  assert.deepEqual(plain(run({ pids: ['m', 'a', 'zz'] })).map(r => r.pid), ['m', 'a']);        // two compared, an unknown one skipped
  assert.deepEqual(plain(run({})).map(r => r.pid).sort(), ['a', 'm']);                       // a returner with no touches isn't listed
});

test('player stats: a game without air yards is left out of ADOT, not counted as zero', async () => {
  const log = await splitLog(2025, [[1, 'a', 'A', { rec_tgt: 4, rush_att: 5, rush_yac: 12 }], [2, 'a', 'A', { rec_tgt: 6, rush_att: 5 }]]);
  const row = rows => { const r = E.laStatRows([log], { 2025: { cols: ['recAir', 'scr', 'yac'], rows } }, { table: 'rec', weeksIn: l => new Set(l.weeks) })[0]; return (tb, k) => statOf(r, tb, k); };
  assert.equal(row([['a', 1, 40]])('rec', 'adot'), 10);
  const v = row([['a', 1, 40, 0, 99], ['a', 2, 20, 0, 8]]);        // only week 2 lacks contact numbers
  assert.equal(v('rec', 'adot'), 6); assert.equal(v('rush', 'yco'), 2);
});

test('player stats: a table lists whoever did it, and the position filter narrows it', () => {
  const log = { season: 2025, weeks: [1], keys: ['pass_att', 'rush_att', 'rec_tgt', 'snap'], players: { 1: ['Q', 'QB'], 2: ['R', 'RB'], 3: ['W', 'WR'], 4: ['T', 'TE'] },
    rows: [['1', 1, 'A', 'B', 0, 30, 1, 5, 3, 60], ['2', 1, 'A', 'B', 1, 15, 2, 3, 3, 40], ['3', 1, 'A', 'B', 1, 1, 2, 9, 3, 55], ['4', 1, 'A', 'B', 2, 4, 3, 50]] };
  const who = (table, pos) => E.laStatRows([log], {}, { table, pos, weeksIn: l => new Set(l.weeks) }).map(r => r.name + r.pos).join();
  assert.equal(who('pass'), 'QQB'); assert.equal(who('rush'), 'QQB,RRB,WWR'); assert.equal(who('rec'), 'RRB,WWR,TTE');
  assert.equal(who('rec', ['WR', 'TE']), 'WWR,TTE'); assert.equal(who('pass', ['RB']), '');
});

test('long plays: 10+ yard runs and 20+ yard catches by game, unknown without the file', async () => {
  const { buildExtra } = await extra, log = await splitLog(2025, [[1, 'a', 'A', { rush_att: 9, rec_tgt: 4 }]]);
  const { extra: x } = buildExtra(log, [{ id: 'G', name: 'a', team: 'A', week: 1, att: 0, car: 9, tgt: 4, rec: 0, yds: 0 }], { 'G|1': { run10: 3, rec20: 1 } });
  const row = f => E.laStatRows([log], f, { table: 'rush', weeksIn: l => new Set(l.weeks) })[0];
  assert.equal(statOf(row({ 2025: x }), 'rush', 'run10'), 3); assert.equal(statOf(row({ 2025: x }), 'rec', 'rec20'), 1);
  assert.equal(statOf(row({}), 'rush', 'run10'), null);
});

test('extra file: matches by name, then by an identical line; ambiguous or unposted games stay out', async () => {
  const { buildExtra } = await extra, { buildFiles } = await worker;
  const p = (pid, name, team, s, pos = 'WR') => ({ pid, name, pos, team, opp: 'X', s, snap: 80 });
  const { log } = buildFiles(2025, { 1: [p('1', 'Mike Evans Jr.', 'LAR', { rec_tgt: 3, rec: 1, rec_yd: 9 }), p('2', 'Gabe Davis', 'BUF', { rec_tgt: 5, rec: 2, rec_yd: 41 }), p('3', 'Q B', 'BUF', { pass_att: 20 }, 'QB'), p('4', 'No Body', 'BUF', { rec_tgt: 1 })],
    2: [p('1', 'Mike Evans Jr.', 'LAR', { rec_tgt: 3 })] });
  const n = (id, name, team, att, tgt, rec, yds, passAir, recAir) => ({ id, name, team, week: 1, att, tgt, rec, yds, passAir, recAir });
  const { extra: x, missed } = buildExtra(plain(log), [n('g1', 'Mike Evans', 'LA', 0, 3, 1, 9, 0, 33), n('g2', 'Gabriel Davis', 'BUF', 0, 5, 2, 41, 0, 70), n('g3', 'Q B', 'BUF', 20, 0, 0, 0, 180, 0)], { 'g3|1': { scr: 4, cpoe: 12.5, cpoeN: 19 } });
  assert.deepEqual(x.rows, [['1', 1, 0, 33], ['2', 1, 0, 70], ['3', 1, 180, 0, 4, 0, 0, 0, 0, 0, 12.5, 19]]);
  assert.deepEqual(x.weeks, [1]); assert.equal(missed, 1);
});

test('extra file: two of a name on one team are told apart by their line', async () => {
  const { buildExtra } = await extra, log = await splitLog(2022, [[1, 'M Carter', 'NYJ', { rush_att: 7 }]]);
  const n = (id, car, fdRush) => ({ id, name: 'M Carter', team: 'NYJ', week: 1, att: 0, car, tgt: 0, rec: 0, yds: 0, fdRush });
  const { extra: x, missed } = buildExtra(log, [n('safety', 0, 0), n('back', 7, 3)]);
  assert.equal(missed, 0); assert.equal(x.rows[0][2 + x.cols.indexOf('fdRush')], 3);
});

test('csv cells: quoted commas and doubled quotes', async () => {
  const { csvCells } = await extra;
  assert.deepEqual(csvCells('1,"a, b",c'), ['1', 'a, b', 'c']); assert.deepEqual(csvCells('x,"say ""hi"", ok",,'), ['x', 'say hi, ok', '', '']);
});

test('player stats: without the extra file its totals are unknown, and sack % counts scrambles as dropbacks', async () => {
  const log = await splitLog(2025, [[1, 'q', 'A', { pass_att: 30, pass_sack: 5 }], [2, 'q', 'A', { pass_att: 40, pass_sack: 1 }]]);
  const run = x => E.laStatRows([log], x, { table: 'pass', weeksIn: l => new Set(l.weeks) })[0];
  assert.equal(statOf(run({}), 'pass', 'pass1d'), null); assert.equal(statOf(run({}), 'pass', 'sackp'), null);
  const r = run({ 2025: { cols: ['scr', 'fdPass', 'cpoe', 'cpoeN'], rows: [['q', 1, 5, 12, 60, 28], ['q', 2]] } });
  assert.equal(statOf(r, 'pass', 'pass1d'), 12); assert.equal(statOf(r, 'pass', 'sackp'), 7.4); assert.equal(statOf(r, 'pass', 'cpoe'), 2.1);   // 6 of 81; 60 / 28
});

test('RYOE: the season line for a full season, his 10-carry games for a stretch, a game in progress taken off', async () => {
  const { buildExtra } = await extra;
  const log = await splitLog(2025, [[1, 'r', 'A', { rush_att: 12 }], [2, 'r', 'A', { rush_att: 5 }], [1, 's', 'A', { rush_att: 11 }]]);
  const n = (id, name, week) => ({ id, name, team: 'A', week, att: 0, tgt: 0, rec: 0, yds: 0 });
  const g = (id, week, yards, att) => ({ id, week, yards, att });
  const { extra: x } = buildExtra(log, [n('R', 'r', 1), n('R', 'r', 2), n('S', 's', 1)], {}, {}, [g('R', 0, 30, 37), g('R', 1, 6, 12), g('R', 3, 20, 20), g('S', 1, 4, 11)]);
  assert.deepEqual(plain(x.ryoe), { r: [10, 17] });
  const run = (pid, weeks) => statOf(E.laStatRows([log], { 2025: x }, { table: 'rush', pids: [pid], weeksIn: () => new Set(weeks) })[0], 'rush', 'ryoe');
  assert.equal(run('r', [1, 2]), 10); assert.equal(run('r', [1]), 6); assert.equal(run('r', [2]), null);
  assert.equal(run('s', [1, 2]), null); assert.equal(run('s', [1]), 4);
});

test('team boxes: all 32 teams (and OAK), readable text, a traded player gets two', () => {
  const view = fs.readFileSync(path.join(pages, 'analytics-view.js'), 'utf8');
  const c = { esc: x => x }; vm.createContext(c);
  const { LAV_TEAM, lavTeam } = vm.runInContext(view.slice(view.indexOf('const LAV_TEAM'), view.indexOf('const lavKey')) + ';({ LAV_TEAM, lavTeam })', c);
  assert.equal(Object.keys(LAV_TEAM).length, 33);
  const lum = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    .reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  for (const [t, [bg, fg]] of Object.entries(LAV_TEAM)) {
    const [hi, lo] = [lum(bg), lum(fg)].sort((a, b) => b - a), r = (hi + 0.05) / (lo + 0.05);
    assert.ok(r >= 4.5, `${t} ${r.toFixed(2)}`);
  }
  assert.equal(lavTeam('LV/MIN').split('la-team').length, 3);
  assert.equal(lavTeam(''), ''); assert.equal(lavTeam('XXX'), 'XXX');
});
test('player stats: yards per team pass attempt counts every passer, only in games he played', () => {
  const log = { season: 2025, weeks: [1, 2], keys: ['pass_att', 'rec_tgt', 'rec_yd', 'snap'], players: { 1: ['A', 'WR'], 2: ['Q', 'QB'], 3: ['R', 'QB'] },
    rows: [['1', 1, 'BUF', 'NYJ', 1, 8, 2, 90, 3, 50], ['2', 1, 'BUF', 'NYJ', 0, 25, 3, 50], ['3', 1, 'BUF', 'NYJ', 0, 5, 3, 9], ['2', 2, 'BUF', 'MIA', 0, 40, 3, 60]] };
  assert.equal(statOf(E.laStatRows([log], {}, { table: 'rec', pos: ['WR'], weeksIn: l => new Set(l.weeks) })[0], 'rec', 'yptpa'), 3);
});
test('career year: from the rookie season, missed seasons included, unknown without one', async () => {
  const { buildExtra } = await extra, log = await splitLog(2025, [[1, 'a', 'A', { rec_tgt: 4 }], [1, 'b', 'A', { rec_tgt: 2 }]]);
  const n = (id, name, tgt) => ({ id, name, team: 'A', week: 1, att: 0, tgt, rec: 0, yds: 0 });
  const { extra: x } = buildExtra(log, [n('A', 'a', 4), n('B', 'b', 2)], {}, {}, [], { A: 2023 });
  assert.deepEqual(plain(x.rookie), { a: 2023 });
  const rows = E.laStatRows([log], { 2025: x }, { table: 'rec', weeksIn: l => new Set(l.weeks) });
  assert.deepEqual(plain(rows).map(r => r.exp), [3, null]);
});

const xfpSrc = import('../src/nfl-xfp.js');
test('expected stats: matched like the extra file, touchdowns taken out of first downs from 2019 on', async () => {
  const { buildXfp, XFP_COLS } = await xfpSrc;
  const run = async season => buildXfp({ ...await splitLog(2025, [[1, 'a', 'A', { rec_tgt: 4, rec: 2, rec_yd: 30 }], [1, 'b', 'A', { rec_tgt: 1 }]]), season },
    [{ id: 'g', name: 'a', team: 'A', week: 1, att: 0, car: 0, tgt: 4, rec: 2, yds: 30, x: { rec: 2.5, rec_yd: 33, rec_td: 0.4, rec_fd: 1.9 } }]);
  const at = (o, k) => o.xfp.rows[0][2 + XFP_COLS.indexOf(k)], now = await run(2025);
  assert.equal(now.missed, 1); assert.equal(now.xfp.rows.length, 1);
  assert.equal(at(now, 'rec'), 2.5); assert.equal(at(now, 'rec_fd'), 1.5); assert.equal(at(await run(2018), 'rec_fd'), 1.9);
});
test('expected points: priced in the league, premiums by position, attempts as they were', () => {
  const x = { rec: 5, rec_yd: 50, rec_td: 0.5, rec_fd: 2, rush_fd: 1, pass_fd: 9, pass_cmp: 20 };
  near(E.laExpected(x, { rec_tgt: 8 }, 'WR', { rec: 1, rec_yd: 0.1, rec_td: 6, bonus_rec_te: 0.5, fum_lost: -2 }), 13);
  near(E.laExpected(x, { rec_tgt: 8 }, 'TE', { rec: 1, rec_yd: 0.1, rec_td: 6, bonus_rec_te: 0.5 }), 15.5);
  near(E.laExpected(x, {}, 'WR', { bonus_fd_wr: 1 }), 3); near(E.laExpected(x, {}, 'QB', { bonus_fd_qb: 1 }), 10);
  near(E.laExpected(x, { pass_att: 30 }, 'QB', { pass_inc: -1, pass_att: 0.1 }), -7);
});
test('xPPG: a game without touches is zero, one the file lacks is left out of xPPG and the gap', async () => {
  const log = await splitLog(2025, [[1, 'a', 'A', { rec_tgt: 4, rec_yd: 100 }], [2, 'a', 'A', { rec_tgt: 4, rec_yd: 20 }], [3, 'a', 'A', { fum_lost: 1 }]]);
  const file = { 2025: { weeks: [1, 2, 3], cols: ['rec_yd'], rows: [['a', 1, 60]] } }, by = (weeks, xfps = file) => { const r = E.laStatRows([log], {}, { table: 'rec', weeksIn: () => new Set(weeks), scoring: { rec_yd: 0.1, fum_lost: -2 }, xfps })[0]; return k => statOf(r, 'rec', k); };
  assert.equal(by([1, 3])('ppg'), 4); assert.equal(by([1, 3])('xppg'), 3); assert.equal(by([1, 3])('fpoe'), 1);      // (10 − 2) / 2, (6 + 0) / 2
  assert.equal(by([1, 2])('ppg'), 6); assert.equal(by([1, 2])('xppg'), 6); assert.equal(by([1, 2])('fpoe'), 4);      // week 2 is unknown
  assert.equal(by([1], {})('xppg'), null); assert.equal(by([1], {})('ppg'), 10);
});
test('stat files: browsers keep a past season for a year, the current one for an hour', async () => {
  const { handleNflLog } = await worker;
  const kv = { get: async () => ({ season: '2026', week: 17, season_type: 'regular' }), getWithMetadata: async () => ({ value: '{}', metadata: { through: 18 } }) };
  const rule = async y => (await handleNflLog({ SLEEPER_KV: kv }, new URL(`https://x/api/nfl/xfp?season=${y}`))).headers.get('Cache-Control');
  assert.equal(await rule(2025), 'public, max-age=31536000, immutable');
  assert.equal(await rule(2026), 'public, max-age=3600, stale-while-revalidate=86400');
});
