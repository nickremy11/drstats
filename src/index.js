// drstats.ffhistorian.com. The page and the engine are static files in pages/;
// this only answers /api/nfl/* (public) and /api/private/* (the owner), and keeps the current season's stat files fresh.
import { handleNflLog, rebuildNflLog, CORS } from './nfl-log.js';
import { handlePrivateStats } from './private-stats.js';

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(rebuildNflLog(env).then(s => console.log('[nfl log]', JSON.stringify(s)))
      .catch(e => console.error('[nfl log] failed:', e.message)));
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/nfl/')) {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
      if (request.method === 'GET') return handleNflLog(env, url);
    }
    if (url.pathname === '/api/private/stats') return handlePrivateStats(request, env);
    return new Response('Not found', { status: 404, headers: CORS });
  },
};
