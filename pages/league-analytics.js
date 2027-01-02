// League analytics: WAR, position tiers and adjusted points allowed. Pure, no
// DOM. Needs SLOT_ELIG / FLEX_ORDER (helper's shared-utils.js). Data: src/nfl-log.js.
// Loaded by Dr. Stats itself and, from here, by League Assist (League Analyzer,
// Lineups, Scoreboard): deploy this before pages that need a change in it.
//
// WAR, week by week:
//   1. Fill every team's offensive slots with that week's top scorers, dedicated
//      slots first, then flexes narrowest first.
//   2. Replacement = the best player at the position left out.
//   3. A slot's average and spread cover everyone who filled it, whatever their
//      position. A player is measured against the slots he can fill, weighted by
//      how many the league has.
//   4. spread = Σ slots × that slot's standard deviation, IDP slots
//      included. K and D/ST are left out on purpose (the user's call)
//      WAR += Φ((pts − avg) / spread) − Φ((replacement − avg) / spread)
// This reproduces Dynasty Daddy's WAR to about 0.01 in three offence-only leagues
// and runs about 10% above it in leagues with K + D/ST, which it counts. Dec 2026.

const LA_POS = ['QB', 'RB', 'WR', 'TE'];
// Fantasy seasons end a week before the NFL's, whose last week is rest week. The
// NFL played 17 weeks until 2020 and 18 since.
const laLastWeek = season => season < 2021 ? 16 : 17;
const LA_FIRST_SEASON = 2018;
const LA_MIN_GAMES = 4;           // games before a defence gets a colour

// The yardsticks a league is compared with (the user's definitions): one for
// leagues that can start two QBs, one for 1QB leagues. Same teams and
// scoring, except that only superflex has a TE premium.
const LA_BASE_SCORING = { pass_yd: 0.04, pass_td: 6, pass_int: -3, rush_yd: 0.1, rush_td: 6, rec: 1, rec_yd: 0.1, rec_td: 6,
  fum_lost: -2, pass_2pt: 2, rush_2pt: 2, rec_2pt: 2 };
const LA_BASELINES = {
  sf: { label: 'superflex', teams: 12, scoring: { ...LA_BASE_SCORING, bonus_rec_te: 0.5 },
    rosterPositions: ['QB', 'RB', 'RB', 'WR', 'WR', 'WR', 'TE', 'FLEX', 'FLEX', 'SUPER_FLEX'],
    text: '12 teams, superflex, 10 starters (1 QB, 2 RB, 3 WR, 1 TE, 2 FLEX, 1 SF), full PPR + 0.5 TE premium' },
  oneQb: { label: '1QB', teams: 12, scoring: LA_BASE_SCORING,
    rosterPositions: ['QB', 'RB', 'RB', 'WR', 'WR', 'TE', 'FLEX'],
    text: '12 teams, 1QB, 7 starters (1 QB, 2 RB, 2 WR, 1 TE, 1 FLEX), full PPR, no TE premium' },
};
const LA_BASE_SCORING_TEXT = '6-point passing TDs, −3 interceptions';
function laBaseline(rosterPositions) {
  const n = p => (rosterPositions || []).filter(x => x === p).length;
  return n('SUPER_FLEX') || n('QB') > 1 ? LA_BASELINES.sf : LA_BASELINES.oneQb;
}

function laPhi(z) {               // normal CDF (Abramowitz–Stegun 7.1.26)
  const x = Math.abs(z) / Math.SQRT2, t = 1 / (1 + 0.3275911 * x);
  const e = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z < 0 ? (1 - e) / 2 : (1 + e) / 2;
}
const laMean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0;
const laSd = a => { const m = laMean(a); return Math.sqrt(laMean(a.map(x => (x - m) ** 2))); };

// Packed [key, value, …] pairs from index `from`, priced in one league's scoring.
function laScore(row, from, keys, pos, scoring) {
  let pts = 0;
  const bonus = scoring['bonus_rec_' + pos.toLowerCase()] || 0;
  for (let i = from; i < row.length; i += 2) {
    const k = keys[row[i]];
    pts += row[i + 1] * ((scoring[k] || 0) + (k === 'rec' ? bonus : 0));
  }
  return pts;
}

// His expected stats in a game (src/nfl-xfp.js), priced the same way. Attempts, carries and
// targets are the real ones. Fumbles, sacks and yardage bonuses have no expected
// version, so they only ever show in the points he scored. `s`: his real line.
function laExpected(x, s, pos, scoring) {
  const e = { ...x, pass_att: s.pass_att || 0, rush_att: s.rush_att || 0, rec_tgt: s.rec_tgt || 0, pass_inc: Math.max(0, (s.pass_att || 0) - (x.pass_cmp || 0)) }, p = pos.toLowerCase();
  e['bonus_rec_' + p] = x.rec || 0;
  e['bonus_fd_' + p] = (x.rush_fd || 0) + ((pos === 'QB' ? x.pass_fd : x.rec_fd) || 0);
  return Object.entries(e).reduce((t, [k, v]) => t + v * (scoring[k] || 0), 0);
}

// {slot: count} in fill order. Bench, K, D/ST and IDP slots drop out.
function laSlots(rosterPositions) {
  const n = {};
  for (const p of rosterPositions || []) n[p] = (n[p] || 0) + 1;
  const out = {};
  for (const p of [...LA_POS, ...FLEX_ORDER.filter(f => f !== 'IDP_FLEX')]) if (n[p]) out[p] = n[p];
  return out;
}
// IDP slots, which only widen the spread. {slot: count}. No K or D/ST.
function laOtherSlots(rosterPositions) {
  const out = {};
  for (const p of ['DL', 'LB', 'DB', 'IDP_FLEX']) {
    const n = (rosterPositions || []).filter(x => x === p).length;
    if (n) out[p] = n;
  }
  return out;
}
// {week: spread added by those slots}, filled like every other slot.
function laOtherSpread(file, slots, scoring, teams) {
  const by = {}, out = {};
  for (const row of file.rows) (by[row[1]] ||= []).push({ pos: row[0], v: laScore(row, 2, file.keys, row[0], scoring) });
  for (const [w, list] of Object.entries(by)) out[w] = laFill(list.sort((a, b) => b.v - a.v), slots, teams).spread;
  return out;
}
const laElig = slot => SLOT_ELIG[slot] || [slot];

// Fill the league's slots from a list sorted best first ({pos, v}).
function laFill(sorted, slots, teams) {
  const used = new Set(), fill = {};
  for (const [slot, n] of Object.entries(slots)) {
    const elig = laElig(slot), take = [];
    for (const x of sorted) {
      if (take.length >= n * teams) break;
      if (!used.has(x) && elig.includes(x.pos)) { used.add(x); take.push(x); }
    }
    fill[slot] = take;
  }
  const rep = {}, avg = {}, count = {};
  for (const p of LA_POS) {
    rep[p] = sorted.find(x => x.pos === p && !used.has(x)) || null;
    count[p] = [...used].filter(x => x.pos === p).length;
    let sum = 0, w = 0;
    for (const [slot, n] of Object.entries(slots)) {
      if (!laElig(slot).includes(p) || !fill[slot].length) continue;
      sum += n * laMean(fill[slot].map(x => x.v)); w += n;
    }
    avg[p] = w ? sum / w : null;    // no slot takes him: no value in this league
  }
  const spread = Object.entries(slots).reduce((s, [slot, n]) => s + n * laSd(fill[slot].map(x => x.v)), 0);
  return { rep, avg, count, spread };
}

// The season-long replacement: combined points per game of the five players around
// the cutoff, centred on the first one left out (QB23-27 when 24 start). One player
// alone moved the bar 3.5 points a game when two QBs a point apart swapped places.
function laSeasonBar(list, started) {
  if (list.length <= started) return 0;    // nobody left out
  const five = list.slice(Math.max(0, started - 2), started + 3);
  return five.reduce((t, x) => t + x.tot, 0) / five.reduce((t, x) => t + x.g, 0);
}

// Every player's season in one league: {players: {pid: …}, pos: {QB: …}, weeks}.
// `war`/`porp` are week by week; `warS`/`porpS` use season averages against
// the season's cutoff at his position (laSeasonBar), as if it were there every week.
// `other` (the IDP lines) is needed when `otherSlots` has any.
function laWar(log, { scoring, rosterPositions, teams, otherSlots = {}, otherScoring = scoring, other = null }) {
  const slots = laSlots(rosterPositions), weeks = log.weeks.filter(w => w <= laLastWeek(log.season));
  const byWeek = {}, players = {};
  for (const w of weeks) byWeek[w] = [];
  for (const row of log.rows) {
    if (!byWeek[row[1]]) continue;
    const [name, pos] = log.players[row[0]];
    byWeek[row[1]].push({ pid: row[0], name, pos, opp: row[3], team: row[2], v: laScore(row, 4, log.keys, pos, scoring) });
  }
  const extra = other && Object.keys(otherSlots).length ? laOtherSpread(other, otherSlots, otherScoring, teams) : {};
  const spreads = [], reps = {}, counts = {};
  for (const p of LA_POS) { reps[p] = []; counts[p] = []; }
  for (const w of weeks) {
    const list = byWeek[w].sort((a, b) => b.v - a.v);
    const f = laFill(list, slots, teams);
    f.spread += extra[w] || 0;
    spreads.push(f.spread);
    for (const p of LA_POS) { reps[p].push(f.rep[p]?.v ?? 0); counts[p].push(f.count[p]); }
    for (const x of list) {
      const r = f.rep[x.pos]?.v ?? 0, a = f.avg[x.pos];
      const me = players[x.pid] || (players[x.pid] = { pid: x.pid, name: x.name, pos: x.pos, g: 0, pts: 0, porp: 0, war: 0, usable: 0, strong: 0, weeks: [] });
      me.g++; me.pts += x.v; me.team = x.team;
      if (a != null) {
        me.porp += x.v - r;
        if (f.spread) me.war += laPhi((x.v - a) / f.spread) - laPhi((r - a) / f.spread);
        if (x.v > r) me.usable++;
        if (x.v >= a) me.strong++;
      }
      me.weeks.push({ w, pts: x.v, opp: x.opp, rep: r });
    }
  }
  const all = Object.values(players);
  for (const p of all) { p.ppg = p.pts / p.g; p.usable /= p.g; p.strong /= p.g; }
  // Season-long: one fill on season totals, compared per game.
  const season = all.map(p => ({ pos: p.pos, v: p.ppg, tot: p.pts, g: p.g })).sort((a, b) => b.tot - a.tot);
  const s = laFill(season, slots, teams), spread = laMean(spreads), bar = {};
  for (const p of LA_POS) bar[p] = laSeasonBar(season.filter(x => x.pos === p), s.count[p]);
  for (const p of all) {
    const r = bar[p.pos] ?? 0, a = s.avg[p.pos];
    p.porpS = a == null ? 0 : (p.ppg - r) * p.g;
    p.warS = a == null || !spread ? 0 : p.g * (laPhi((p.ppg - a) / spread) - laPhi((r - a) / spread));
  }
  for (const pos of LA_POS) for (const [k, out] of [['war', 'rank'], ['warS', 'rankS']]) {
    all.filter(p => p.pos === pos).sort((a, b) => b[k] - a[k]).forEach((p, i) => { p[out] = i + 1; });
  }
  const pos = {};
  for (const p of LA_POS) pos[p] = { rep: laMean(reps[p]), repS: bar[p], started: laMean(counts[p]) };
  return { players, pos, weeks, season: log.season, teams, slots };
}

// Natural tiers of a descending list: the fewest groups that explain most of
// the differences (Jenks breaks), so the sizes come from the players, not from
// us. Returns [[start, end)] index pairs.
function laTiers(vals, { fit = 0.93, max = 6 } = {}) {
  const n = vals.length;
  if (!n) return [];
  const S = [0], Q = [0];
  vals.forEach((v, i) => { S.push(S[i] + v); Q.push(Q[i] + v * v); });
  const sse = (a, b) => Q[b] - Q[a] - (S[b] - S[a]) ** 2 / (b - a);
  const total = sse(0, n);
  if (total < 1e-9) return [[0, n]];
  let prev = Array.from({ length: n + 1 }, (_, j) => j ? sse(0, j) : 0);
  const cuts = [];
  for (let k = 1; ; k++) {
    if (1 - prev[n] / total >= fit || k >= Math.min(max, n)) {
      const out = []; let end = n;
      for (let c = cuts.length - 1; c >= 0; c--) { out.unshift([cuts[c][end], end]); end = cuts[c][end]; }
      return [[0, end], ...out];
    }
    const cur = Array(n + 1).fill(Infinity), cut = Array(n + 1).fill(0);
    for (let j = k + 1; j <= n; j++) for (let i = k; i < j; i++) {
      const v = prev[i] + sse(i, j);
      if (v < cur[j]) { cur[j] = v; cut[j] = i; }
    }
    cuts.push(cut); prev = cur;
  }
}

// Enough games to be ranked with the regulars: a quarter of the weeks. Without it a
// one-game player near 0 WAR outranks a weekly starter who runs slightly below it.
const laRegular = (p, res) => p.g >= res.weeks.length / 4;

// One position's tiers among the players the league starts in a week.
function laPosTiers(res, pos, key = 'war') {
  const list = Object.values(res.players).filter(p => p.pos === pos && laRegular(p, res)).sort((a, b) => b[key] - a[key]).slice(0, Math.round(res.pos[pos].started));
  return laTiers(list.map(p => p[key])).map(([a, b]) => list.slice(a, b));
}

// The ends of a colour scale around 0, each side scaled to its own extreme.
// `floor` keeps a list where everything is near 0 from being painted boldly.
const laRange = (vals, floor) => ({ hi: Math.max(floor, ...vals), lo: Math.min(-floor, ...vals) });

// Background for a −1…1 position on such a scale.
function laShade(heat) {
  const pct = Math.round(Math.min(1, Math.abs(heat)) * 60);
  return pct ? `background:color-mix(in srgb, var(${heat > 0 ? '--c-green' : '--c-red'}) ${pct}%, transparent)` : '';
}

// Adjusted points allowed: for each game, what the offence's position group
// scored minus its average in its OTHER games, averaged over the defence's games.
// → {QB: {MIN: {adj, raw, g, rank, of, heat}}}; rank 1 = toughest. heat runs from
// −1 (the toughest defence) through 0 (no effect) to 1 (the easiest).
function laDefense(file, scoring) {
  const off = {}, out = {};
  for (const row of file.rows) (off[row[0] + '|' + row[2]] ||= []).push({ d: row[3], v: laScore(row, 4, file.keys, row[0], scoring) });
  const acc = {};
  for (const [id, games] of Object.entries(off)) {
    if (games.length < 2) continue;
    const pos = id.split('|')[0], sum = games.reduce((s, g) => s + g.v, 0);
    for (const g of games) {
      const a = ((acc[pos] ||= {})[g.d] ||= { adj: 0, raw: 0, g: 0 });
      a.adj += g.v - (sum - g.v) / (games.length - 1); a.raw += g.v; a.g++;
    }
  }
  for (const [pos, teams] of Object.entries(acc)) {
    out[pos] = teams;
    for (const t of Object.values(teams)) { t.adj /= t.g; t.raw /= t.g; }
    const order = Object.values(teams).sort((a, b) => a.adj - b.adj);
    order.forEach((t, i) => { t.rank = i + 1; t.of = order.length; });
    const { hi, lo } = laRange(order.map(t => t.adj), 1);
    for (const t of order) t.heat = t.adj > 0 ? t.adj / hi : -t.adj / lo;
  }
  return out;
}

// ── Player splits ── player A's games with and without teammate B.
// A log's rows by player and each offence's targets, pass attempts and carries, worked out once.
const LA_SPLIT_IX = new WeakMap();
function laSplitIndex(log) {
  let ix = LA_SPLIT_IX.get(log);
  if (ix) return ix;
  const tgt = log.keys.indexOf('rec_tgt'), att = log.keys.indexOf('pass_att'), rush = log.keys.indexOf('rush_att'), snap = log.keys.indexOf('snap');
  const touch = new Set(['pass_att', 'rush_att', 'rec_tgt'].map(k => log.keys.indexOf(k)));
  ix = { by: {}, tgt: {}, att: {}, rush: {} };
  for (const row of log.rows) {
    const g = { w: row[1], team: row[2], opp: row[3], row, snap: 0, played: false };
    for (let i = 4; i < row.length; i += 2) {
      if (row[i] === snap) { g.snap = row[i + 1]; g.played = true; }
      else if (touch.has(row[i])) g.played = true;       // a few lines carry a touch but no snaps
      if (row[i] === tgt) ix.tgt[row[1] + row[2]] = (ix.tgt[row[1] + row[2]] || 0) + row[i + 1];
      if (row[i] === att) ix.att[row[1] + row[2]] = (ix.att[row[1] + row[2]] || 0) + row[i + 1];
      if (row[i] === rush) ix.rush[row[1] + row[2]] = (ix.rush[row[1] + row[2]] || 0) + row[i + 1];
    }
    (ix.by[row[0]] ||= []).push(g);
  }
  for (const list of Object.values(ix.by)) list.sort((x, y) => x.w - y.w);
  LA_SPLIT_IX.set(log, ix);
  return ix;
}
// The extra file's numbers by player and game, and each offence's air yards.
// Air yards are the passers', throws with nobody targeted included: nflverse's air yards share.
const LA_SPLIT_X = new WeakMap();
function laSplitExtra(log, file) {
  if (!file) return null;
  let x = LA_SPLIT_X.get(file);
  if (x) return x;
  const team = {};
  for (const r of log.rows) team[r[0] + '|' + r[1]] = r[2];
  x = { by: {}, air: {} };
  for (const r of file.rows) {
    const id = r[0] + '|' + r[1], e = x.by[id] = Object.fromEntries(file.cols.map((c, i) => [c, r[i + 2] || 0])), k = r[1] + team[id];
    x.air[k] = (x.air[k] || 0) + (e.passAir || 0);
  }
  LA_SPLIT_X.set(file, x);
  return x;
}
// The same for a season's linemen, who have snaps and nothing else. {} without the file.
const LA_LINE_IX = new WeakMap();
function laLineIndex(file) {
  if (!file) return {};
  let by = LA_LINE_IX.get(file);
  if (by) return by;
  by = {};
  for (const [pid, w, team, snap] of file.rows) (by[pid] ||= []).push({ w, team, snap, played: snap > 0 });   // in week order
  LA_LINE_IX.set(file, by);
  return by;
}
// Whose player he was in week w: that of his last game up to then, else his next
// one, so an injured player still counts for his team. null = no games that year.
function laTeamAt(games, w) {
  let team = null;
  for (const g of games || []) { if (g.w > w && team) break; team = g.team; if (g.w > w) break; }
  return team;
}
// Kickoffs and coaches by week and team, from the games file ({} without it).
// Coaches are who called the plays: {at: '20:20' (Eastern), hc, oc, dc}.
const LA_GAMES_IX = new WeakMap(), laFran = t => t === 'OAK' ? 'LV' : t;
function laGamesIndex(file) {
  if (!file) return {};
  let by = LA_GAMES_IX.get(file);
  if (by) return by;
  by = {};
  for (const [w, team, at, hc, oc, dc] of file.rows) by[w + team] = { at, hc, oc, dc };
  LA_GAMES_IX.set(file, by);
  return by;
}
// What a game counts as when it isn't split by a teammate. null = not known, so on neither side.
//   time  night = kickoff at 7 PM Eastern or later     opp  the opponent
//   vs    h:/d: the other side's head coach and defensive play caller
//   with  h:/o: his own head coach and offensive play caller
const LA_NIGHT = '19:00';
const LA_SPLIT_BY = {
  time: me => me.at ? [me.at >= LA_NIGHT ? 'night' : 'day'] : null,
  opp: (me, them, opp) => [opp],
  vs: (me, them) => them.hc && them.dc ? ['h:' + them.hc, 'd:' + them.dc] : null,
  with: me => me.hc && me.oc ? ['h:' + me.hc, 'o:' + me.oc] : null,
};
// Every game A played on offence, newest first: {season, w, team, opp, kind, snapB, s, pts, x, …team totals}.
// `x` is his line in the extra file ({season: file}): zeros when he had no touches, null
// when the file is missing that game. `lines` ({season: file}) lets B be a lineman.
//   with / without   B played / missed it, both on the same team
//   short            B played under `min`% of the snaps: on neither side
//   apart            B wasn't on the team (`apart: true` makes these `without`)
// With `by` (LA_SPLIT_BY) there's no B: a game with any of the tags in `vals` is `with`,
// any other `without`, and one missing from `games` ({season: file}) is `unknown`.
function laSplitGames(logs, a, b, { min = 25, apart = false, scoring = {}, extras = {}, lines = {}, by = null, vals = [], games = {} } = {}) {
  const out = [];
  for (const log of logs) {
    const ix = laSplitIndex(log), mate = ix.by[b] || laLineIndex(lines[log.season])[b] || [], ex = laSplitExtra(log, extras[log.season]), sched = laGamesIndex(games[log.season]);
    for (const g of ix.by[a] || []) {
      if (!g.played) continue;
      const m = mate.find(x => x.w === g.w), same = laTeamAt(mate, g.w) === g.team;
      const me = sched[g.w + laFran(g.team)], them = sched[g.w + laFran(g.opp)];
      const tags = by && me && them ? LA_SPLIT_BY[by](me, them, laFran(g.opp)) : null;
      const kind = by ? (!tags ? 'unknown' : tags.some(t => vals.includes(t)) ? 'with' : 'without') : !same ? (apart ? 'without' : 'apart') : !m?.played ? 'without' : m.snap && m.snap < min ? 'short' : 'with';
      const s = {};
      for (let i = 4; i < g.row.length; i += 2) s[log.keys[g.row[i]]] = g.row[i + 1];
      const at = g.w + g.team, idle = !s.pass_att && !s.rush_att && !s.rec_tgt;
      const x = ex?.by[a + '|' + g.w] || (idle && ex?.air[at] != null ? {} : null);
      out.push({ season: log.season, w: g.w, team: g.team, opp: g.opp, kind, tags, at: me?.at, x, teamAir: ex?.air[at] || 0, snapB: same && m?.played ? m.snap : 0, s,
        pts: laScore(g.row, 4, log.keys, log.players[a][1], scoring), teamTgt: ix.tgt[at] || 0, teamAtt: ix.att[at] || 0, teamRush: ix.rush[at] || 0 });
    }
  }
  return out.sort((x, y) => y.season - x.season || y.w - x.w);
}
// Everyone who shared a team with A in these seasons, best first, with how many of
// A's games each played and missed.
function laTeammates(logs, a, opts = {}) {
  const ids = {};
  for (const log of logs) {
    const ix = laSplitIndex(log), teams = new Set((ix.by[a] || []).filter(g => g.played).map(g => g.team));
    const line = opts.lines?.[log.season], who = { ...line?.players, ...log.players };
    for (const [pid, games] of Object.entries({ ...laLineIndex(line), ...ix.by })) {
      if (pid === a || !games.some(g => g.played && teams.has(g.team))) continue;
      const me = ids[pid] ||= { pid, name: who[pid][0], pos: who[pid][1], snap: 0 };
      for (const g of games) if (teams.has(g.team)) me.snap += g.snap;
    }
  }
  return Object.values(ids).map(m => {
    const n = k => games.filter(g => g.kind === k).length, games = laSplitGames(logs, a, m.pid, { ...opts, apart: false });
    return { ...m, with: n('with'), without: n('without') };
  }).filter(m => m.with || m.without).sort((x, y) => y.snap - x.snap);
}
// The stats shown per position, in groups: [key, label, decimals, value(sum, games), lower is better].
// x.… come from the extra file, over the xGames / xAtt / xTgt it has, as in Player stats.
const laPer = (...ks) => (t, n) => ks.reduce((x, k) => x + (t[k] || 0), 0) / n;
const laPart = (top, under, by = 1) => t => t[under] ? (t[top] || 0) / t[under] * by : null;
const LA_SPLIT_RTD = ['rtd', 'Rushing TDs', 2, laPer('rush_td')], LA_SPLIT_PTS = ['pts', 'Fantasy points', 1, laPer('pts')];
const LA_SPLIT_TD = ['td', 'Total TDs', 2, laPer('rush_td', 'rec_td')], LA_SPLIT_SNAP = ['snap', 'Snap share', '%', laPart('snap', 'snapGames')];
const LA_SPLIT_PASS = ['Passing', [['pa', 'Attempts', 1, laPer('pass_att')], ['pc', 'Completions', 1, laPer('pass_cmp')], ['cmpp', 'Completion %', '%', laPart('pass_cmp', 'pass_att', 100)],
  ['py', 'Pass yards', 1, laPer('pass_yd')], ['ypa', 'Yards per attempt', 2, laPart('pass_yd', 'pass_att')], ['padot', 'ADOT', 1, laPart('x.passAir', 'xAtt')],
  ['ptd', 'Passing TDs', 2, laPer('pass_td')], ['int', 'Interceptions', 2, laPer('pass_int'), true], ['p1d', 'First downs', 1, laPart('x.fdPass', 'xGames')]]];
const LA_SPLIT_RUSH = ['Rushing', [['ra', 'Rush attempts', 1, laPer('rush_att')], ['rshare', 'Rush share', '%', laPart('rush_att', 'teamRush', 100)],
  ['ry', 'Rush yards', 1, laPer('rush_yd')], ['ypc', 'Yards per carry', 2, laPart('rush_yd', 'rush_att')], LA_SPLIT_RTD]];
const LA_SPLIT_REC = ['Receiving', [['tgt', 'Targets', 1, laPer('rec_tgt')], ['share', 'Target share', '%', laPart('rec_tgt', 'teamTgt', 100)], ['ashare', 'Air yards share', '%', laPart('x.recAir', 'teamAir', 100)],
  ['rzt', 'Red zone targets', 2, laPart('x.rzTgt', 'xGames')], ['rec', 'Receptions', 1, laPer('rec')], ['recy', 'Receiving yards', 1, laPer('rec_yd')],
  ['ypr', 'Yards per reception', 2, laPart('rec_yd', 'rec')], ['yptpa', 'Yards per team pass attempt', 2, laPart('rec_yd', 'teamAtt')], ['adot', 'ADOT', 1, laPart('x.recAir', 'xTgt')], ['rectd', 'Receiving TDs', 2, laPer('rec_td')]]];
const LA_SPLIT_STATS = {
  QB: [LA_SPLIT_PASS, LA_SPLIT_RUSH, ['Overall', [LA_SPLIT_SNAP, LA_SPLIT_PTS]]],
  RB: [LA_SPLIT_RUSH, LA_SPLIT_REC, ['Overall', [LA_SPLIT_SNAP, LA_SPLIT_TD, LA_SPLIT_PTS]]],
  WR: [LA_SPLIT_REC, ['Overall', [LA_SPLIT_SNAP, LA_SPLIT_RTD, LA_SPLIT_TD, LA_SPLIT_PTS]]],
};
LA_SPLIT_STATS.TE = LA_SPLIT_STATS.WR;
// {stat key: per-game value} over some games; null when there are none.
function laSplitLine(games, pos) {
  if (!games.length) return null;
  const t = {}, add = (k, v) => { t[k] = (t[k] || 0) + (v || 0); };
  for (const g of games) {
    for (const [k, v] of Object.entries(g.s)) add(k, v);
    for (const k of ['pts', 'teamTgt', 'teamAtt', 'teamRush']) add(k, g[k]);
    add('snapGames', g.s.snap ? 1 : 0);             // a few lines have touches but no snaps
    if (!g.x) continue;
    for (const [k, v] of Object.entries(g.x)) add('x.' + k, v);
    add('xGames', 1); add('xAtt', g.s.pass_att); add('xTgt', g.s.rec_tgt); add('teamAir', g.teamAir);
  }
  return Object.fromEntries(LA_SPLIT_STATS[pos].flatMap(([, list]) => list).map(([k, , , f]) => [k, f(t, games.length)]));
}

// ── Player stats ─────────────────────────────────────────────────────────────
// One row per player and season, over the weeks and team asked for.
//   weeksIn(log)  the weeks of that season that count, as a Set
// Air yards, first downs, red zone looks and the like come from the season's `extra`
// file (src/nfl-extra.js), named x.… here. xAtt, xTgt, xSack and xDrop only count games
// it has, so one it's missing is left out of a rate instead of counting as zero.
// Bills at Bengals, Week 17 of 2022, was abandoned: the NFL's totals don't have it,
// Sleeper's weekly lines still do.
const laVoided = (season, w, team) => season === 2022 && w === 17 && (team === 'BUF' || team === 'CIN');
const teamsOf = games => new Set(games.filter(g => g.played).map(g => g.team)).size;
// table: 'pass' | 'rush' | 'rec', who did any of it. pos: ['WR', 'TE'], or null for everyone. pids: only these players.
const LA_ST_MIN = { pass: 'pass_att', rush: 'rush_att', rec: 'rec_tgt' };
// exp: the year of his career that season was, 1 = rookie, null if unknown.
// scoring + xfps ({season: file}): points a game and expected points a game, if both are given.
function laStatRows(logs, extras, { table, pos = null, team = '', pids = [], weeksIn, scoring = null, xfps = {} }) {
  const out = [], rookie = Object.assign({}, ...Object.values(extras).map(f => f?.rookie));
  for (const log of logs) {
    const ix = laSplitIndex(log), weeks = weeksIn(log), more = {}, file = extras[log.season], full = log.weeks.every(w => weeks.has(w));
    for (const r of file?.rows || []) more[r[0] + '|' + r[1]] = Object.fromEntries(file.cols.map((c, i) => [c, r[i + 2] || 0]));
    const xf = scoring && xfps[log.season], xWeeks = new Set(xf?.weeks), exp = {};
    for (const r of xf?.rows || []) exp[r[0] + '|' + r[1]] = Object.fromEntries(xf.cols.map((c, i) => [c, r[i + 2] || 0]));
    for (const id of pids.length ? pids : Object.keys(ix.by)) {
      const [name, p] = log.players[id] || [];
      if (!p || (pos && !pos.includes(p))) continue;
      const t = { teamTgt: 0, teamAtt: 0 }, teams = [];
      let g = 0;
      const add = (k, v) => { t[k] = (t[k] || 0) + (v || 0); };
      for (const x of ix.by[id]) {
        if (!x.played || !weeks.has(x.w) || (team && x.team !== team) || laVoided(log.season, x.w, x.team)) continue;
        g++;
        if (!teams.includes(x.team)) teams.push(x.team);
        const s = {}, e = more[id + '|' + x.w];
        for (let i = 4; i < x.row.length; i += 2) s[log.keys[x.row[i]]] = x.row[i + 1];
        for (const [k, v] of Object.entries(s)) add(k, v);
        add('teamTgt', ix.tgt[x.w + x.team]); add('teamAtt', ix.att[x.w + x.team]);
        if (scoring) {
          const pts = laScore(x.row, 4, log.keys, p, scoring), xs = exp[id + '|' + x.w];
          add('fpGames', 1); add('fp', pts);
          // No touches is an expected zero; touches the file doesn't have are unknown.
          if (xs || (xWeeks.has(x.w) && !(s.pass_att || s.rush_att || s.rec_tgt))) { add('xfGames', 1); add('xf', xs ? laExpected(xs, s, p, scoring) : 0); add('xfReal', pts); }
        }
        if (!e) continue;
        for (const [k, v] of Object.entries(e)) add('x.' + k, v);
        if (!s.rush_yac) add('rush_yac', e.yac);
        add('xGames', 1); add('xAtt', s.pass_att); add('xTgt', s.rec_tgt); add('xSack', s.pass_sack);
        add('xDrop', (s.pass_att || 0) + (s.pass_sack || 0) + e.scr);
      }
      // Rush yards over expected for a whole season is the league's own line, or nothing:
      // its games alone would skip every one with under 10 carries.
      if (full && (!team || teamsOf(ix.by[id]) === 1)) [t['x.ryoe'], t['x.ryoeAtt']] = file?.ryoe?.[id] || [0, 0];
      if (t[LA_ST_MIN[table]]) out.push({ pid: id, name, pos: p, season: log.season, exp: rookie[id] ? log.season - rookie[id] + 1 : null, team: teams.join('/'), g, t });
    }
  }
  return out;
}
// {key, group, label, tip, dp, pct, f(totals), n(totals): how much a rate rests on}
const laTot = (key, group, label, tip, stat) => ({ key, group, label, tip, dp: 0, f: t => t[stat] || 0 });
const laRate = (key, group, label, tip, top, under, dp, pct = false) =>
  ({ key, group, label, tip, dp, pct, f: t => t[under] ? (t[top] || 0) / t[under] * (pct ? 100 : 1) : null, n: t => t[under] || 0 });
// A total that's only in the extra file: unknown, not zero, without it.
const laTotX = (key, group, label, tip, stat) => ({ key, group, label, tip, dp: 0, f: t => t.xGames ? t['x.' + stat] || 0 : null });
const LA_1D = ' (touchdowns count, as in the official stats)';
// Counts first, then rates: the owner's route columns go between the two groups.
const LA_REC_RATES = 'Receiving rates';
const LA_FP = 'Fantasy';
const LA_ST_FP = [
  laRate('ppg', LA_FP, 'PPG', 'Fantasy points per game in the scoring chosen above. Everything he did counts, whichever table this is', 'fp', 'fpGames', 1),
  laRate('xppg', LA_FP, 'xPPG', 'Expected fantasy points per game: what an average player would score on the same throws and carries, in the scoring chosen above', 'xf', 'xfGames', 1),
  { key: 'fpoe', group: LA_FP, label: 'vs xPPG', tip: 'Points per game above or below expected. Below means the usage was worth more than he got from it', dp: 1, sign: true,
    f: t => t.xfGames ? (t.xfReal - t.xf) / t.xfGames : null, n: t => t.xfGames || 0 }];
const LA_ST_REC = [
  laTot('tgt', 'Receiving', 'Tgt', 'Targets', 'rec_tgt'), laRate('share', 'Receiving', 'Tgt %', "Target share: his part of the team's targets in the games he played", 'rec_tgt', 'teamTgt', 1, true),
  laTot('rec', 'Receiving', 'Rec', 'Receptions', 'rec'), laTot('recy', 'Receiving', 'Yds', 'Receiving yards', 'rec_yd'),
  laTot('rectd', 'Receiving', 'TD', 'Receiving touchdowns', 'rec_td'),
  laTotX('rec1d', 'Receiving', '1D', 'Receiving first downs' + LA_1D, 'fdRec'), laTotX('rzt', 'Receiving', 'RZ Tgt', 'Red zone targets: thrown from the 20-yard line or closer', 'rzTgt'),
  laTotX('rec20', 'Receiving', '20+ yd rec', 'Receptions that gained 20 yards or more', 'rec20'),
  laRate('yptpa', LA_REC_RATES, 'YPTPA', 'Yards per team pass attempt: his receiving yards over every pass his team threw in the games he played', 'rec_yd', 'teamAtt', 2),
  laRate('ypr', LA_REC_RATES, 'Y/R', 'Yards per catch', 'rec_yd', 'rec', 1), laRate('adot', LA_REC_RATES, 'ADOT', 'Average depth of target: air yards per target, caught or not', 'x.recAir', 'xTgt', 1),
  laRate('yacr', LA_REC_RATES, 'YAC/R', 'Yards after the catch per catch', 'rec_yar', 'rec', 1)];
const LA_ST_FUM = laTot('fum', 'Fumbles', 'Lost', 'Fumbles lost, of any kind', 'fum_lost');
const LA_RYOE = 'Rush yards over expected (NFL Next Gen Stats): what he gained beyond an average runner with the same blocking and defenders';
// One table per kind of play, whatever his position. Routes, slot rate and evaded tackles
// are private: pages/private-stats.js adds them for the owner.
const LA_STATS = {
  pass: [...LA_ST_FP, laTot('att', 'Passing', 'Att', 'Pass attempts', 'pass_att'), laTot('cmp', 'Passing', 'Cmp', 'Completions', 'pass_cmp'), laRate('cmpp', 'Passing', 'Cmp %', 'Completion percentage', 'pass_cmp', 'pass_att', 1, true),
    laTot('py', 'Passing', 'Yds', 'Passing yards', 'pass_yd'), laTot('ptd', 'Passing', 'TD', 'Passing touchdowns', 'pass_td'), laRate('tdp', 'Passing', 'TD %', 'Touchdowns per attempt', 'pass_td', 'pass_att', 1, true),
    laTot('pint', 'Passing', 'INT', 'Interceptions', 'pass_int'), laRate('intp', 'Passing', 'INT %', 'Interceptions per attempt', 'pass_int', 'pass_att', 1, true),
    laTotX('pass1d', 'Passing', '1D', 'Passing first downs' + LA_1D, 'fdPass'), laRate('ypa', 'Passing', 'Y/A', 'Yards per attempt', 'pass_yd', 'pass_att', 1), laRate('padot', 'Passing', 'ADOT', 'Average depth of target: air yards per attempt, caught or not', 'x.passAir', 'xAtt', 1),
    { ...laRate('cpoe', 'Passing', 'CPOE', 'Completion percentage over expected: how much more often his passes are caught than passes of the same difficulty', 'x.cpoe', 'x.cpoeN', 1), sign: true },
    laRate('sackp', 'Passing', 'Sack %', 'Sacks per dropback (attempts + sacks + scrambles)', 'xSack', 'xDrop', 1, true),
    laRate('scr', 'Passing', 'Scr %', 'Scrambles per dropback (attempts + sacks + scrambles)', 'x.scr', 'xDrop', 1, true), LA_ST_FUM],
  rush: [...LA_ST_FP, laTot('ra', 'Rushing', 'Att', 'Rush attempts', 'rush_att'), laTot('ry', 'Rushing', 'Yds', 'Rush yards', 'rush_yd'),
    laRate('ypc', 'Rushing', 'Y/C', 'Yards per carry', 'rush_yd', 'rush_att', 1), laTot('rtd', 'Rushing', 'TD', 'Rushing touchdowns', 'rush_td'),
    laTotX('rush1d', 'Rushing', '1D', 'Rushing first downs' + LA_1D, 'fdRush'), laTotX('rza', 'Rushing', 'RZ Att', 'Red zone carries: from the 20-yard line or closer', 'rzRush'),
    laTotX('run10', 'Rushing', '10+ yd runs', 'Runs that gained 10 yards or more, scrambles included', 'run10'), laRate('yco', 'Rushing', 'YCo/C', 'Yards after contact per carry', 'rush_yac', 'rush_att', 1),
    { key: 'ryoe', group: 'Rushing', label: 'RYOE', tip: LA_RYOE, dp: 0, sign: true, f: t => t['x.ryoeAtt'] ? t['x.ryoe'] : null },
    { ...laRate('ryoec', 'Rushing', 'RYOE/C', LA_RYOE + ', per carry', 'x.ryoe', 'x.ryoeAtt', 2), sign: true }, LA_ST_FUM],
  rec: [...LA_ST_FP, ...LA_ST_REC, LA_ST_FUM],
};
// The number as the table shows it, for filters and the cell itself.
const laStatVal = (col, t) => { const v = col.f(t); return v == null ? null : Number(v.toFixed(col.dp)); };

// ── Loading (shared by the analyzer, Lineups and the Scoreboard) ─────────────
// The stat files sit beside this script, whichever site is loading it.
const LA_API = typeof document !== 'undefined' && document.currentScript?.src
  ? new URL('/api', document.currentScript.src).href : 'https://drstats.ffhistorian.com/api';
const LA_FILES = {}, LA_FILE_V = { log: 3, defense: 1, other: 1, extra: 4, line: 1, games: 1, xfp: 1 };   // matches FILE_V in src/nfl-log.js
function laFetch(kind, season) {
  const k = kind + season;
  return LA_FILES[k] ||= fetch(`${LA_API}/nfl/${kind}?season=${season}&v=${LA_FILE_V[kind]}`)
    .then(r => { if (!r.ok) throw new Error('NFL stats could not be loaded'); return r.json(); })
    .catch(e => { delete LA_FILES[k]; throw e; });
}

// Matchup colours: load once, then laOppAttrs() is synchronous. A failed load
// just leaves opponents uncoloured.
const LA_MATCH = { file: null, by: new Map() };
async function laLoadMatchups(season) {
  try { LA_MATCH.file = await laFetch('defense', season); LA_MATCH.by.clear(); } catch (_) {}
  return !!LA_MATCH.file;
}
function laMatchup(scoring, pos, opp) {
  if (!LA_MATCH.file?.rows.length || !scoring || !LA_POS.includes(pos)) return null;
  const team = String(opp || '').replace(/^(vs |@)/, '');
  const key = JSON.stringify(scoring);
  if (!LA_MATCH.by.has(key)) LA_MATCH.by.set(key, Object.values(scoring).some(Boolean) ? laDefense(LA_MATCH.file, scoring) : {});
  return LA_MATCH.by.get(key)[pos]?.[team] || null;
}
const laSigned = (v, d = 1) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d);
// An opponent label's look: {style, title}: a green (easy) or red (tough)
// background, lighter the closer the matchup is to average; ±0 stays plain.
function laOppLook(scoring, pos, opp) {
  const m = laMatchup(scoring, pos, opp);
  if (!m || m.g < LA_MIN_GAMES) return { style: '', title: "This week's opponent" };
  const team = String(opp).replace(/^(vs |@)/, '');
  const bg = laShade(m.heat);
  return { style: bg && bg + ';color:var(--card-text);padding:1px 6px;border-radius:4px',
    title: `${team} vs ${pos}s: ${laSigned(m.adj)} adjusted points allowed, ${m.rank} of ${m.of} (1 = toughest) in this league's scoring` };
}

if (typeof module !== 'undefined') module.exports = {};
