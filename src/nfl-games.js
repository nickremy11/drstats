// Each team's regular season games, kickoff times and who coached them:
//
//   GET /api/nfl/games?season=   {season, cols, rows: [[week, team, kickoff, head coach, offensive play caller, defensive play caller]]}
//
// Kickoffs ("20:20", US Eastern) are nflverse's schedule. Coaches are Sam Hoppen's
// play-caller list (github.com/samhoppen/NFL_public), kept by hand, week by week: who
// called the plays, whatever his title. nflverse names a fired coach for the whole
// season, so head coaches come from that list too. Games still to come are in both.
// raw.githubusercontent.com on purpose: the zone's TLS rule blocks Workers from github.com.
import { eachRow } from './nfl-extra.js';

const RAW = 'https://raw.githubusercontent.com';
const TEAM = { LA: 'LAR', OAK: 'LV' };          // theirs → Sleeper's

// kicks: [{week, home, away, at}]   calls: {"week|TEAM": [head, offense, defense]}
export function buildGames(season, kicks, calls) {
  const rows = [], team = t => TEAM[t] || t;
  for (const g of kicks) for (const t of [g.away, g.home]) {
    const c = calls[`${g.week}|${team(t)}`];
    rows.push([g.week, team(t), g.at, ...(c || [null, null, null])]);
  }
  const blank = rows.filter(r => !r[2] || !r[3] || !r[4] || !r[5]).length;
  if (rows.length < 500 || blank > rows.length * 0.02) throw new Error(`Schedule ${season}: ${rows.length} rows, ${blank} incomplete`);
  return { season, cols: ['week', 'team', 'at', 'hc', 'oc', 'dc'], rows };
}

export async function pullGames(season) {
  const kicks = [], calls = {};
  await Promise.all([
    eachRow(`${RAW}/nflverse/nfldata/master/data/games.csv`, g => {
      if (+g('season') === season && g('game_type') === 'REG') kicks.push({ week: +g('week'), home: g('home_team'), away: g('away_team'), at: g('gametime') });
    }),
    eachRow(`${RAW}/samhoppen/NFL_public/main/data/all_playcallers.csv`, g => {
      if (+g('season') === season) calls[`${+g('week')}|${TEAM[g('team')] || g('team')}`] = [g('head_coach'), g('off_play_caller'), g('def_play_caller')].map(x => x && x !== 'NA' ? x : null);
    }),
  ]);
  return buildGames(season, kicks, calls);
}
