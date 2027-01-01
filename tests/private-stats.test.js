// The owner's private numbers: who may read them, what an upload does, and how rows
// find their player. Run: node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const worker = import('../src/private-stats.js');
const pages = path.join(__dirname, '..', 'pages'), helper = path.join(__dirname, '..', '..', 'sleeper-helper', 'pages');
const src = [[helper, 'shared-core.js'], [helper, 'shared-utils.js'], [pages, 'league-analytics.js'], [pages, 'private-stats.js']].map(f => fs.readFileSync(path.join(...f), 'utf8')).join('\n');
const ctx = { console, URLSearchParams, location: { hostname: 'helper.ffhistorian.com' }, window: { addEventListener() {} }, STP: { logs: [], team: '' }, stpWeeksIn: l => new Set(l.weeks) };
vm.createContext(ctx);
const E = vm.runInContext(`${src}\n;({ ppMatch, ppAdd, PP, STP, PP_COLS, laStatVal })`, ctx);

const HEAD = 'name,position,status,season,routes_run,route_participation,slot_routes,evaded_tackles,targets,receptions,receiving_yards,carries,rushing_yards';
const CSV = `${HEAD}\nAl Back,RB,active,2026,200,50.5,,40,30,20,150,180,800\nAl Back,RB,active,2026,200,50.5,,40,30,20,150,180,800\nBo Wide,WR,active,2026,500,90,125,,120,80,1000,,\nCy Arm,QB,active,2026,,,,,,,,30,100`;
const SITE = 'https://drstats.ffhistorian.com';
function env(sessions = {}) {
  const kv = new Map();
  return { kv, SLEEPER_KV: { get: async k => kv.has(k) ? JSON.parse(kv.get(k)) : null, put: async (k, v) => kv.set(k, v), delete: async k => kv.delete(k) },
    DB: { prepare: () => ({ bind: (id, now) => ({ first: async () => { const s = sessions[id]; return s && s.expires > now ? { is_admin: s.admin } : null; } }) }) } };
}
const soon = Date.now() + 1e6;
const people = { owner: { admin: 1, expires: soon }, user: { admin: 0, expires: soon }, old: { admin: 1, expires: 1 } };
const ask = (method, who, { origin = SITE, body } = {}) => new Request(`${SITE}/api/private/stats`, { method, body, headers: { ...(who && { Cookie: `a=b; sh_session=${who}` }), ...(origin && { Origin: origin }) } });

test('only the owner gets in; everyone else sees a plain 404', async () => {
  const { handlePrivateStats } = await worker, e = env(people);
  assert.equal((await handlePrivateStats(ask('POST', 'owner', { body: CSV }), e)).status, 200);
  const before = e.kv.get('private_pp_v1');
  for (const who of [null, 'user', 'old', 'nobody']) for (const method of ['GET', 'POST', 'DELETE']) {
    const r = await handlePrivateStats(ask(method, who, { body: method === 'POST' ? CSV : undefined }), e), text = await r.text();
    assert.equal(r.status, 404, `${who} ${method}`);
    assert.equal(text, 'Not found');
  }
  assert.equal(e.kv.get('private_pp_v1'), before);
  const broken = { ...e, DB: { prepare() { throw new Error('down'); } } };
  assert.equal((await handlePrivateStats(ask('GET', 'owner'), broken)).status, 404);   // no check, no data
});
test('private answers are never cached or readable by another site', async () => {
  const { handlePrivateStats } = await worker, r = await handlePrivateStats(ask('GET', 'owner'), env(people));
  assert.equal(r.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), null);
});
test('a change has to come from this page', async () => {
  const { handlePrivateStats } = await worker, e = env(people);
  for (const origin of ['https://helper.ffhistorian.com', 'https://evil.example', null]) for (const method of ['POST', 'DELETE'])
    assert.equal((await handlePrivateStats(ask(method, 'owner', { origin, body: method === 'POST' ? CSV : undefined }), e)).status, 403);
  assert.equal(e.kv.size, 0);
});
test('an export: repeats and passers dropped, blanks stay unknown', async () => {
  const { parseExport } = await worker;
  assert.deepEqual(parseExport(CSV), [['Al Back', 'RB', 2026, 200, 50.5, null, 40, 30, 20, 150, 180, 800], ['Bo Wide', 'WR', 2026, 500, 90, 125, null, 120, 80, 1000, null, null]]);
  assert.throws(() => parseExport('name,position,season\nA,RB,2026'), /missing: routes_run/);
  assert.throws(() => parseExport(HEAD), /Nothing was changed/);
});
test('a bad file changes nothing; a new one replaces only its seasons and positions', async () => {
  const { handlePrivateStats, mergeRows } = await worker, e = env(people);
  await handlePrivateStats(ask('POST', 'owner', { body: CSV }), e);
  const before = e.kv.get('private_pp_v1'), r = await handlePrivateStats(ask('POST', 'owner', { body: 'nope' }), e);
  assert.equal(r.status, 400); assert.equal(e.kv.get('private_pp_v1'), before);
  assert.deepEqual(mergeRows([['a', 'RB', 2025], ['b', 'RB', 2026], ['c', 'WR', 2026]], [['d', 'RB', 2026]]), [['a', 'RB', 2025], ['c', 'WR', 2026], ['d', 'RB', 2026]]);
  await handlePrivateStats(ask('DELETE', 'owner'), e);
  assert.equal(e.kv.size, 0);
});
test('rows find their player by name, then by the season totals', () => {
  const log = { season: 2026, weeks: [1], keys: ['rec_tgt', 'rec', 'rec_yd', 'rush_att', 'rush_yd', 'snap'],
    players: { 1: ['Mike Same', 'RB'], 2: ['Mike Same', 'RB'], 3: ['Gabe Davis', 'WR'], 4: ['Tom Davis', 'WR'] },
    rows: [[1, 1, 'NYJ', 'BUF', 3, 50, 4, 200], [2, 1, 'NYJ', 'BUF', 3, 5, 4, 12], [3, 1, 'BUF', 'NYJ', 0, 40, 1, 30, 2, 400], [4, 1, 'BUF', 'NYJ', 0, 90, 1, 60, 2, 900]].map(r => [String(r[0]), ...r.slice(1)]) };
  const cols = ['routes_run', 'targets', 'receptions', 'receiving_yards', 'carries', 'rushing_yards'];
  const data = { cols, rows: [['Mike Same', 'RB', 2026, 7, 0, 0, 0, 5, 12], ['Gabriel Davis', 'WR', 2026, 300, 40, 30, 402, 0, 0], ['Sam Davis', 'WR', 2026, 9, 25, 10, 100, 0, 0], ['Mike Same', 'RB', 2025, 1, 0, 0, 0, 50, 200]] };
  const m = E.ppMatch(log, data);
  assert.deepEqual(Object.fromEntries(Object.entries(m.by).map(([k, r]) => [k, r[3]])), { 2: 7, 3: 300 });
  assert.deepEqual([...m.missed], ['Sam Davis']);
});
test('rates: unknown stays blank, and more slot routes than routes is not a rate', () => {
  const v = (table, key, t) => E.laStatVal(E.PP_COLS[table].find(c => c.key === key), t);
  assert.equal(v('rec', 'slot', { 'p.routes_run': 500, 'p.slot_routes': 125 }), 25);
  for (const t of [{}, { 'p.routes_run': 500, 'p.slot_routes': null }, { 'p.routes_run': 16, 'p.slot_routes': 20 }, { 'p.routes_run': null, 'p.slot_routes': 2 }]) assert.equal(v('rec', 'slot', t), null);
  assert.equal(v('rush', 'evdt', { 'p.evaded_tackles': 40, 'p.touches': 200 }), 0.2);
  assert.equal(v('rush', 'evd', {}), null);
});
test('per route: targets and yards over routes, blank without routes', () => {
  const v = (key, t) => E.laStatVal(E.PP_COLS.rec.find(c => c.key === key), t), t = { 'p.routes_run': 400, 'p.targets': 100, 'p.receiving_yards': 1000 };
  assert.equal(v('tprr', t), 25);
  assert.equal(v('yprr', t), 2.5);
  for (const k of ['tprr', 'yprr']) for (const r of [null, 0]) assert.equal(v(k, { ...t, 'p.routes_run': r }), null);
});
test("rates use Sleeper's totals, through the week the export covers", () => {
  const log = { season: 2026, weeks: [1, 2, 3], keys: ['rec_tgt', 'rec', 'rec_yd', 'rush_att', 'snap'], players: { 1: ['Mike Evans', 'WR'], 2: ['Al Back', 'RB'] },
    rows: [1, 2, 3].flatMap(w => [['1', w, 'SF', 'LA', 0, 10, 1, 5, 2, 70, 4, 60], ['2', w, 'SF', 'LA', 0, 2, 1, 2, 2, 9, 3, 18, 4, 50]]) };
  const cols = ['routes_run', 'evaded_tackles', 'targets', 'receptions', 'receiving_yards', 'carries', 'rushing_yards'];
  E.PP.data = { cols, rows: [['Mike Evans', 'WR', 2026, 50, 0, 21, 10, 222, 0, 0], ['Al Back', 'RB', 2026, 30, 10, 4, 4, 18, 36, 0]] };
  E.STP.logs = [log];
  const rows = ['1', '2'].map(pid => ({ pid, season: 2026, t: {} })), v = (i, tb, key) => E.laStatVal(E.PP_COLS[tb].find(c => c.key === key), rows[i].t);
  E.ppAdd(rows);
  assert.equal(E.ppMatch(log, E.PP.data).through, 2);          // their catches stop at Week 2
  assert.equal(v(0, 'rec', 'yprr'), 2.8); assert.equal(v(0, 'rec', 'tprr'), 40);      // 140 yards, not 222 or 210
  assert.equal(v(1, 'rush', 'evdt'), 0.25);
});
