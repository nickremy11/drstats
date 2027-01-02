// Expected stats by player and game, from ffopportunity (ffverse; data CC BY-SA 4.0:
// credit it wherever it shows, and this file carries the same licence):
//
//   GET /api/nfl/xfp?season=   {season, weeks, cols, rows: [[pid, week, …cols]]}
//
// What an average player would have done with the same throws and carries. Kept as stats,
// under Sleeper's names, so the browser can price them in any league's scoring (laExpected
// in pages/league-analytics.js). A missing row for a game with a touch means unknown.
import { eachRow, matchGames } from './nfl-extra.js';

const URL_OF = y => `https://github.com/ffverse/ffopportunity/releases/download/latest-data/ep_weekly_${y}.csv`;
// Sleeper's stat → theirs
const FROM = { pass_cmp: 'pass_completions', pass_yd: 'pass_yards_gained', pass_td: 'pass_touchdown', pass_int: 'pass_interception', pass_2pt: 'pass_two_point_conv', pass_fd: 'pass_first_down',
  rec: 'receptions', rec_yd: 'rec_yards_gained', rec_td: 'rec_touchdown', rec_2pt: 'rec_two_point_conv', rec_fd: 'rec_first_down',
  rush_yd: 'rush_yards_gained', rush_td: 'rush_touchdown', rush_2pt: 'rush_two_point_conv', rush_fd: 'rush_first_down' };
export const XFP_COLS = Object.keys(FROM);

// Pure: the season's log file + their games [{id, name, team, week, att, car, tgt, rec, yds, x: {…}}]
export function buildXfp(log, stats) {
  const key = Object.fromEntries(log.keys.map((k, i) => [k, i])), find = matchGames(log, stats), through = new Set(stats.map(s => s.week)), rows = [];
  let missed = 0;
  for (const r of log.rows) {
    const v = {};
    for (let i = 4; i < r.length; i += 2) v[r[i]] = r[i + 1];
    const n = k => v[key[k]] || 0;
    if (!through.has(r[1]) || !(n('pass_att') || n('rec_tgt') || n('rush_att'))) continue;
    const s = find(r, n);
    if (!s) { missed++; continue; }
    const x = { ...s.x };
    // They count a touchdown as a first down. Sleeper did too, until 2019.
    if (log.season >= 2019) for (const k of ['pass', 'rec', 'rush']) x[k + '_fd'] = Math.max(0, x[k + '_fd'] - x[k + '_td']);
    const row = XFP_COLS.map(c => Math.round((x[c] || 0) * 100) / 100);
    while (row.length && !row[row.length - 1]) row.pop();
    rows.push([r[0], r[1], ...row]);
  }
  return { xfp: { season: log.season, weeks: [...through].sort((a, b) => a - b), cols: XFP_COLS, rows }, missed };
}

export async function pullXfp(log) {
  const stats = [], done = new Set(log.weeks), num = v => Number(v) || 0;
  await eachRow(URL_OF(log.season), g => {
    if (!done.has(+g('week')) || !g('player_id') || g('player_id') === 'NA') return;
    if (g('rec_yards_gained_exp') === undefined) throw new Error('ffopportunity changed its columns');
    stats.push({ id: g('player_id'), name: g('full_name'), team: g('posteam'), week: +g('week'), att: num(g('pass_attempt')), car: num(g('rush_attempt')), tgt: num(g('rec_attempt')), rec: num(g('receptions')), yds: num(g('rec_yards_gained')),
      x: Object.fromEntries(XFP_COLS.map(c => [c, num(g(FROM[c] + '_exp'))])) });
  });
  const { xfp, missed } = buildXfp(log, stats);
  if (!xfp.rows.length || missed > xfp.rows.length * 0.05) throw new Error(`ffopportunity ${log.season}: ${missed} games not matched, ${xfp.rows.length} matched`);
  return xfp;
}
