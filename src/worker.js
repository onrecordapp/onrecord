import { handleMcp } from './mcp.js';
import { handleApi } from './api.js';
import { json, CORS } from './util.js';
import { rateLimit } from './db.js';
import { tierFromHeader } from './actions.js';

const SEC = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.hostname.startsWith('www.')) { url.hostname = url.hostname.slice(4); return Response.redirect(url.toString(), 301); }
    const origin = env.PUBLIC_ORIGIN && url.hostname.endsWith('.pages.dev') === false ? env.PUBLIC_ORIGIN : url.origin;
    const path = url.pathname;
    const isApi = path.startsWith('/api/') || path === '/api' || path === '/mcp' || path === '/api/mcp';
    if (isApi) {
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
      try {
        const ip = req.headers.get('cf-connecting-ip') || 'local';
        const tier = await tierFromHeader(env, req.headers.get('x-onrecord-tier'));
        const rl = await rateLimit(env, ip, tier ? 300 : 60);
        if (!rl.ok) return json({ error: 'rate limited: 60 requests per minute per IP' }, 429, { 'retry-after': '60' });
        const res = (path === '/mcp' || path === '/api/mcp') ? await handleMcp(req, env, origin) : await handleApi(req, env, url, origin);
        res.headers.set('x-ratelimit-remaining', String(rl.remaining));
        return res;
      } catch (e) {
        if (e.user) return json({ error: e.message }, 400);
        return json({ error: 'upstream error', detail: String(e.message || e).slice(0, 200) }, 502);
      }
    }
    // pretty routes served by static pages
    let asset = req;
    if (/^\/sign\/[^/]+$/.test(path)) asset = new Request(new URL('/sign/', url), req);
    else if (/^\/record\/r_[a-z0-9]+$/.test(path)) asset = new Request(new URL('/record/', url), req);
    const res = await env.ASSETS.fetch(asset);
    const out = new Response(res.body, res);
    const ct = out.headers.get('content-type') || '';
    if (ct.includes('text/html')) for (const [k, v] of Object.entries(SEC)) out.headers.set(k, v);
    if (url.hostname.endsWith('.pages.dev')) out.headers.set('x-robots-tag', 'noindex');
    if (path === '/llms.txt' || path === '/robots.txt' || path === '/sitemap.xml') out.headers.set('access-control-allow-origin', '*');
    return out;
  },
};
