// /api/private/stats: PlayerProfiler numbers for the site owner only (routes run, route
// participation, slot routes, evaded tackles). Every request checks the session in D1
// before anything is read, and anyone else gets the same 404 as an unknown address.
// Never copy these into the nfl_* files: those are public.
import { csvCells } from './nfl-extra.js';

const KEY = 'private_pp_v1';
const MAX_BYTES = 8 * 1024 * 1024;
const POS = ['RB', 'WR', 'TE'];
// Kept from the export: what's shown, then the totals that tell shared names apart.
const SHOWN = ['routes_run', 'route_participation', 'slot_routes', 'evaded_tackles'];
const LINE = ['targets', 'receptions', 'receiving_yards', 'carries', 'rushing_yards'];
const COLS = [...SHOWN, ...LINE];

// Private answers are never cached anywhere and carry no CORS headers.
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: {
  'Content-Type': 'application/json;charset=UTF-8', 'Cache-Control': 'private, no-store', Vary: 'Cookie', 'X-Content-Type-Options': 'nosniff' } });
const notFound = () => new Response('Not found', { status: 404, headers: { 'Cache-Control': 'private, no-store' } });

export async function isOwner(request, env) {
  const id = /(?:^|;\s*)sh_session=([^;]+)/.exec(request.headers.get('Cookie') || '')?.[1];
  if (!id) return false;
  const row = await env.DB.prepare('SELECT u.is_admin FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.expires_at > ?').bind(id, Date.now()).first();
  return row?.is_admin === 1;
}

// The export → [[name, pos, season, …COLS]]. Blank cells stay null: unknown, not zero.
export function parseExport(text) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim());
  const at = Object.fromEntries(csvCells(lines[0] || '').map((h, i) => [h.trim().toLowerCase().replace(/\s+/g, '_'), i]));
  const missing = ['name', 'position', 'season', ...COLS].filter(k => at[k] == null);
  if (missing.length) throw new Error(`That file is missing: ${missing.join(', ')}. Nothing was changed.`);
  const seen = new Set(), rows = [];
  for (const l of lines.slice(1)) {
    const c = csvCells(l).map(x => x.trim()), season = Number(c[at.season]), pos = c[at.position], name = c[at.name];
    if (!name || !POS.includes(pos) || !(season >= 2000 && season < 2100)) continue;
    const row = [name, pos, season, ...COLS.map(k => { const v = c[at[k]]; return v == null || v === '' || !isFinite(v) ? null : Number(v); })];
    const key = JSON.stringify(row);           // the export repeats a few players
    if (!seen.has(key)) { seen.add(key); rows.push(row); }
  }
  if (!rows.length) throw new Error('That file has no running backs, receivers or tight ends in it. Nothing was changed.');
  return rows;
}
// A new file replaces the seasons and positions it covers and leaves the rest.
export function mergeRows(old, rows) {
  const has = new Set(rows.map(r => r[2] + r[1]));
  return [...old.filter(r => !has.has(r[2] + r[1])), ...rows];
}

export async function handlePrivateStats(request, env) {
  let ok = false;
  try { ok = await isOwner(request, env); } catch (e) { console.error('[private] sign-in check failed:', e.message); }
  if (!ok) return notFound();
  const stored = async () => (await env.SLEEPER_KV.get(KEY, 'json')) || { updated: null, cols: COLS, rows: [] };
  if (request.method === 'GET') return reply(await stored());
  // The cookie also travels from our other sites, so a change must come from this page.
  if (request.headers.get('Origin') !== new URL(request.url).origin) return reply({ error: 'Not allowed from here' }, 403);
  if (request.method === 'DELETE') {
    await env.SLEEPER_KV.delete(KEY);
    return reply({ updated: null, cols: COLS, rows: [] });
  }
  if (request.method !== 'POST') return reply({ error: 'Method not allowed' }, 405);
  if (Number(request.headers.get('Content-Length')) > MAX_BYTES) return reply({ error: 'That file is too big (8 MB at most).' }, 413);
  const text = await request.text();
  if (text.length > MAX_BYTES) return reply({ error: 'That file is too big (8 MB at most).' }, 413);
  let rows;
  try { rows = parseExport(text); } catch (e) { return reply({ error: e.message }, 400); }
  const next = { updated: Date.now(), cols: COLS, rows: mergeRows((await stored()).rows, rows) };
  await env.SLEEPER_KV.put(KEY, JSON.stringify(next));
  return reply(next);
}
