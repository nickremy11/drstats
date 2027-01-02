// Weekly NFL stat lines for Dr. Stats, the League Analyzer's Analytics view and the
// matchup colours in Lineups / the Scoreboard. Files per season, built
// from Sleeper's weekly stats and all free of any league's scoring:
//
//   GET /api/nfl/log?season=      every QB/RB/WR/TE's stat line, one row a game,
//                                 plus `snap`, his share of the offence's snaps
//   GET /api/nfl/defense?season=  the same lines summed per offence + position,
//                                 one row a game: what each defence gave up
//   GET /api/nfl/other?season=    K, team D/ST and IDP lines, [pos, week, …stats].
//                                 Only read for leagues that start them
//   GET /api/nfl/line?season=     offensive linemen: [pid, week, team, snap share]
//                                 (0 = active, no snaps). Player splits' teammates
//   GET /api/nfl/games?season=    kickoff times and coaches, one row a team a game (nfl-games.js)
//   GET /api/nfl/extra?season=    what nflverse adds: air yards, first downs… (nfl-extra.js)
//   GET /api/nfl/xfp?season=      expected stats, priced in the browser (nfl-xfp.js)
//
// Fantasy scoring is a dot product over these stats, so one file prices every
// league in the browser. A finished season never changes and is built once; the
// current one is rebuilt daily (stat corrections) and when a week completes.

import { pullExtra } from './nfl-extra.js';
import { pullGames } from './nfl-games.js';
import { pullXfp } from './nfl-xfp.js';

// Every response is the same for every caller, so any site may read it.
export const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS' };
const cacheFor = rule => ({ 'Cache-Control': `public, ${rule}` });
const jsonBody = (body, extra = {}) => new Response(body, { headers: { ...CORS, 'Content-Type': 'application/json;charset=UTF-8', ...extra } });

const STATS = 'https://api.sleeper.com/stats/nfl';
const STATE = 'https://api.sleeper.app/v1/state/nfl';
export const NFL_LOG_FIRST = 2018;
const lastWeek = season => season < 2021 ? 17 : 18;   // the 17th game came in 2021
const POS = { QB: 'QB', RB: 'RB', FB: 'RB', WR: 'WR', TE: 'TE' };
// A past season never changes under one file version. The current one changes about once
// a day: after an hour a browser still shows its copy at once and checks behind it.
const PAST_BROWSER = `max-age=${60 * 60 * 24 * 365}, immutable`;
const LIVE_BROWSER = `max-age=${60 * 60}, stale-while-revalidate=${60 * 60 * 24}`;

// Rates, ranks, snap counts and Sleeper's own totals: nothing a league scores.
// bonus_rec_{pos} is only receptions again; the reader prices it off `rec`.
const DROP = /^(pos_rank|rank_|pts_|tm_|gms|idp_|anytime|first_td|cmp_pct|penalty)|_(snp|ypa|ypc|ypr|ypt|lng|rtg|yar|yac|btkl)$|_rz_|_air_yd$|_tkl_loss|^(gs|gp|snp|bonus_rec_(qb|rb|wr|te))$/;

// The file versions. Bump one when its contents change, with LA_FILE_V in
// league-analytics.js (browsers keep a past season for a year).
const FILE_V = { log: 3, defense: 1, other: 1, extra: 4, line: 1, games: 1, xfp: 1 };
const fileKey = (kind, season) => `nfl_${kind}_v${FILE_V[kind]}_${season}`;

const OTHER_POS = { K: 'K', DEF: 'DEF', DL: 'DL', DE: 'DL', DT: 'DL', NT: 'DL', LB: 'LB', ILB: 'LB', OLB: 'LB', MLB: 'LB', DB: 'DB', CB: 'DB', S: 'DB', SS: 'DB', FS: 'DB' };
// As above, but idp_* and pts_allow_* are exactly what these positions score.
const OTHER_DROP = /^(pos_rank|rank_|pts_(std|ppr|half_ppr|idp)$|tm_|gms|fan_pts|anytime|first_td|penalty|h1_|q1_)|_(snp|lng|ypa|pct)$|^(gs|gp)$/;

// The weeks of `season` that are completely played. Sleeper's `week` moves on
// once the prior week has finished; a half-played week would make replacement
// level meaningless, so it never counts.
export function completedWeeks(state, season) {
  const cur = Number(state.season);
  if (season < cur) return lastWeek(season);
  if (season > cur || state.season_type === 'pre') return 0;
  if (state.season_type !== 'regular') return lastWeek(season);
  return Math.max(0, Math.min(lastWeek(season), (Number(state.week) || 1) - 1));
}

// No league scores these, so only the log gets them, for the Player stats tables.
// Receiving yards after catch; rushing yards after contact; broken tackles (no longer shown).
const LOG_ONLY = ['rec_yar', 'rush_yac', 'rush_btkl'];

// Share of the offence's snaps, in percent. Until 2019 Sleeper only has all his
// snaps, special teams included, so those can run a little high.
const snapShare = s => { const n = s.off_snp ?? s.snp; return n > 0 && s.tm_off_snp ? Math.min(100, Math.max(1, Math.round(n / s.tm_off_snp * 100))) : 0; };

// One Sleeper week → [{pid, name, pos, team, opp, s}], players who played only.
export function weekRows(raw) {
  const out = [];
  for (const x of raw || []) {
    const pos = POS[x.player?.position];
    if (!pos || !x.stats?.gp || !x.team || !x.opponent) continue;
    const s = {};
    for (const [k, v] of Object.entries(x.stats)) if (typeof v === 'number' && v && !DROP.test(k)) s[k] = v;
    const snap = snapShare(x.stats);
    const more = {};
    for (const k of LOG_ONLY) if (x.stats[k]) more[k] = x.stats[k];
    out.push({ snap, more, pid: String(x.player_id), name: `${x.player.first_name || ''} ${x.player.last_name || ''}`.trim(), pos, team: x.team, opp: x.opponent, s });
  }
  return out;
}

export function otherRows(raw) {
  const out = [];
  for (const x of raw || []) {
    const pos = OTHER_POS[x.player?.position];
    if (!pos || !x.stats?.gp) continue;
    const s = {};
    for (const [k, v] of Object.entries(x.stats)) if (typeof v === 'number' && v && !OTHER_DROP.test(k)) s[k] = v;
    out.push({ pos, s });
  }
  return out;
}

// Offensive linemen: who played, and how much. Sleeper mixes OL, T, OT, G… so all are
// OL here. A man listed at a skill position today is in the log already.
export const lineRows = raw => (raw || []).filter(x => x.stats?.gp && x.team && !POS[x.player?.position])
  .map(x => ({ pid: String(x.player_id), name: `${x.player.first_name || ''} ${x.player.last_name || ''}`.trim(), team: x.team, snap: snapShare(x.stats) }));
export function buildLine(season, byWeek) {
  const weeks = weeksOf(byWeek), players = {};
  const rows = weeks.flatMap(w => byWeek[w].map(r => { players[r.pid] = [r.name, 'OL']; return [r.pid, w, r.team, r.snap]; }));
  return { line: { season, weeks, players, rows } };
}

// Stats as flat [keyIndex, value, …] pairs, sharing one key list per file.
function packer() {
  const keys = [], at = {};
  const pack = s => Object.entries(s).flatMap(([k, v]) => {
    if (at[k] === undefined) { at[k] = keys.length; keys.push(k); }
    return [at[k], Math.round(v * 100) / 100];
  });
  return { keys, pack };
}
const weeksOf = byWeek => Object.keys(byWeek).map(Number).sort((a, b) => a - b);

export function buildOther(season, byWeek) {
  const { keys, pack } = packer(), weeks = weeksOf(byWeek);
  return { other: { season, weeks, keys, rows: weeks.flatMap(w => byWeek[w].map(r => [r.pos, w, ...pack(r.s)])) } };
}

// {week: rows} → the two files.
export function buildFiles(season, byWeek) {
  const { keys, pack } = packer(), weeks = weeksOf(byWeek);
  const players = {}, rows = [], groups = new Map();
  for (const w of weeks) for (const r of byWeek[w]) {
    players[r.pid] = [r.name, r.pos];
    rows.push([r.pid, w, r.team, r.opp, ...pack({ ...r.s, ...r.more, ...(r.snap ? { snap: r.snap } : {}) })]);
    const id = `${w}|${r.team}|${r.opp}|${r.pos}`;
    const g = groups.get(id) || groups.set(id, {}).get(id);
    for (const [k, v] of Object.entries(r.s)) g[k] = (g[k] || 0) + v;
  }
  const drows = [...groups].map(([id, s]) => { const [w, t, o, p] = id.split('|'); return [p, +w, t, o, ...pack(s)]; });
  return { log: { season, weeks, keys, players, rows }, defense: { season, weeks, keys, rows: drows } };
}

async function getJson(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'dr-stats/1.0' } });
  if (!r.ok) throw new Error(`Sleeper stats answered ${r.status}`);
  return r.json();
}

// The pulls: which positions to ask for, how to read a week, what to store.
const SKILL = { positions: ['QB', 'RB', 'WR', 'TE'], read: weekRows, files: buildFiles };
const OTHER = { positions: ['K', 'DEF', 'DL', 'LB', 'DB'], read: otherRows, files: buildOther };
const LINE = { positions: ['OL', 'T', 'OT', 'G', 'OG', 'C'], read: lineRows, files: buildLine, few: 120 };

async function build(env, season, through, set) {
  let byWeek = {}, empty = false;
  const queue = Array.from({ length: through }, (_, i) => i + 1);
  const pos = set.positions.map(p => `position[]=${p}`).join('&');
  // Three at a time: each week is ~700 KB of JSON and is trimmed as it lands.
  await Promise.all([0, 1, 2].map(async () => {
    for (let w; (w = queue.shift());) {
      const rows = set.read(await getJson(`${STATS}/${season}/${w}?season_type=regular&${pos}`));
      // In the offseason Sleeper can already be on a season with no games yet.
      if (w === 1 && !rows.length) empty = true;
      if (empty) { queue.length = 0; return; }
      // A short week is a bad read, not a quiet one: fail rather than store a hole.
      if (rows.length < (set.few || 200)) { if (w > 1 && !rows.length && !byWeek[1]) continue; throw new Error(`Week ${w} of ${season} came back with ${rows.length} players`); }
      byWeek[w] = rows;
    }
  }));
  if (empty) byWeek = {};
  else if (Object.keys(byWeek).length !== through) throw new Error(`${season} came back with weeks missing`);
  const files = set.files(season, byWeek);
  const opts = { metadata: { through }, ...(empty ? { expirationTtl: 21600 } : {}) };
  const out = Object.fromEntries(Object.entries(files).map(([k, v]) => [k, JSON.stringify(v)]));
  await Promise.all(Object.entries(out).map(([k, v]) => env.SLEEPER_KV.put(fileKey(k, season), v, opts)));
  return out;
}

// A browser's miss builds it once; after that only the daily job does, so a week
// nflverse hasn't posted yet doesn't send every visitor back for 25 MB.
const buildExtraFile = (env, season, through) => buildBeside(env, season, through, 'extra', pullExtra);
const buildXfpFile = (env, season, through) => buildBeside(env, season, through, 'xfp', pullXfp);
async function buildBeside(env, season, through, kind, pull) {
  const kept = await env.SLEEPER_KV.getWithMetadata(fileKey('log', season), 'text');
  const log = JSON.parse(kept.value && kept.metadata?.through >= through ? kept.value : (await build(env, season, through, SKILL)).log);
  const body = JSON.stringify(await pull(log));
  await env.SLEEPER_KV.put(fileKey(kind, season), body, { metadata: { through } });
  return body;
}

async function buildGamesFile(env, season, through) {
  const body = JSON.stringify(await pullGames(season));
  await env.SLEEPER_KV.put(fileKey('games', season), body, { metadata: { through } });
  return body;
}

export async function rebuildNflLog(env) {
  const state = await getJson(STATE), season = Number(state.season);
  const through = completedWeeks(state, season);
  if (through) {
    await build(env, season, through, SKILL);
    await build(env, season, through, OTHER);
    await build(env, season, through, LINE).catch(e => console.error('[nfl line] failed:', e.message));
    await buildGamesFile(env, season, through).catch(e => console.error('[nfl games] failed:', e.message));
    await buildExtraFile(env, season, through).catch(e => console.error('[nfl extra] failed:', e.message));
    await buildXfpFile(env, season, through).catch(e => console.error('[nfl xfp] failed:', e.message));
  }
  return { season, through };
}

export async function handleNflLog(env, url) {
  const kind = url.pathname.replace('/api/nfl/', '');
  if (!['log', 'defense', 'other', 'extra', 'line', 'games', 'xfp'].includes(kind)) return new Response('Not found', { status: 404, headers: CORS });
  const season = Number(url.searchParams.get('season'));
  try {
    let state = await env.SLEEPER_KV.get('nfl_log_state', 'json');
    if (!state) {
      state = await getJson(STATE);
      await env.SLEEPER_KV.put('nfl_log_state', JSON.stringify(state), { expirationTtl: 900 });
    }
    if (!Number.isInteger(season) || season < NFL_LOG_FIRST || season > Number(state.season)) {
      return new Response('Unknown season', { status: 400, headers: CORS });
    }
    const through = completedWeeks(state, season);
    const cache = cacheFor(season < Number(state.season) ? PAST_BROWSER : LIVE_BROWSER);
    if (!through) return jsonBody(JSON.stringify({ season, weeks: [], keys: [], players: {}, rows: [] }), cache);
    const hit = await env.SLEEPER_KV.getWithMetadata(fileKey(kind, season), 'text');
    if (hit.value && (kind === 'extra' || kind === 'games' || kind === 'xfp' || hit.metadata?.through >= through)) return jsonBody(hit.value, { 'X-Cache': 'HIT', ...cache });
    try {
      if (kind === 'games') return jsonBody(await buildGamesFile(env, season, through), { 'X-Cache': 'MISS', ...cache });
      if (kind === 'xfp') return jsonBody(await buildXfpFile(env, season, through), { 'X-Cache': 'MISS', ...cache });
      if (kind === 'extra') return jsonBody(await buildExtraFile(env, season, through), { 'X-Cache': 'MISS', ...cache });
      return jsonBody((await build(env, season, through, { other: OTHER, line: LINE }[kind] || SKILL))[kind], { 'X-Cache': 'MISS', ...cache });
    } catch (e) {
      // Last week's numbers beat none while Sleeper is unwell.
      if (hit.value) return jsonBody(hit.value, { 'X-Cache': 'STALE' });
      throw e;
    }
  } catch (e) {
    return new Response(e?.message || 'Upstream error', { status: 502, headers: CORS });
  }
}
