import { handleMcp } from './mcp.js';
import { handleApi } from './api.js';
import { json, CORS } from './util.js';
import { rateLimit } from './db.js';
import { tierFromHeader } from './actions.js';
import { gate } from './gate.js';
import { CHAINS } from './chains.js';
import { x402Config, spend, paymentRequired, paymentResponseHeader } from './x402.js';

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
    // local testing only: point a chain at a fork, e.g. {"elysium":"http://127.0.0.1:8548"}
    if (env.TEST_RPC_OVERRIDE) { try { for (const [k, u] of Object.entries(JSON.parse(env.TEST_RPC_OVERRIDE))) if (CHAINS[k]) { CHAINS[k].rpcs = [u]; CHAINS[k].archive = [u]; CHAINS[k].trace = []; } } catch { } }
    const g = await gate(req, env);
    if (g === 'asset') { const a = await env.ASSETS.fetch(req); const o = new Response(a.body, a); o.headers.set('x-robots-tag', 'noindex'); return o; }
    if (g) return g;
    if (url.hostname.startsWith('www.')) { url.hostname = url.hostname.slice(4); return Response.redirect(url.toString(), 301); }
    const origin = env.PUBLIC_ORIGIN && url.hostname.endsWith('.pages.dev') === false ? env.PUBLIC_ORIGIN : url.origin;
    const path = url.pathname;
    // cancelled digest-anchor source may still sit in Pages ASSETS cache for the custom domain
    if (path === '/contracts' || path.startsWith('/contracts/')) {
      const res = await env.ASSETS.fetch(new Request(new URL('/404', url), req));
      const headers = new Headers(res.headers);
      headers.delete('location');
      headers.delete('etag');
      headers.set('content-type', 'text/html; charset=utf-8');
      headers.set('cache-control', 'no-store');
      for (const [k, v] of Object.entries(SEC)) headers.set(k, v);
      if (url.hostname.endsWith('.pages.dev') || env.SITE_LIVE !== '1') headers.set('x-robots-tag', 'noindex');
      return new Response(res.body, { status: 404, headers });
    }
    const isApi = path.startsWith('/api/') || path === '/api' || path === '/mcp' || path === '/api/mcp';
    if (isApi) {
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
      try {
        const ip = req.headers.get('cf-connecting-ip') || 'local';
        const xc = x402Config(env);
        const resource = origin + path;
        let paid = null;
        const ph = req.headers.get('x-payment');
        if (ph) {
          if (!xc) return json({ error: 'pay-per-call is not enabled' }, 400);
          const s = await spend(env, xc, ph, resource, 'paid call');
          if (!s.ok) return paymentRequired(xc, resource, 'paid call', s.error);
          paid = s;
        }
        if (!paid && await isPremium(req, path)) {
          if (!xc) return json({ error: 'batch_risk_check is not enabled' }, 404);
          return paymentRequired(xc, resource, 'batch_risk_check: up to 20 transactions in one call');
        }
        let rl = null;
        if (!paid) {
          const tier = await tierFromHeader(env, req.headers.get('x-onrecord-tier'));
          rl = await rateLimit(env, ip, tier ? 300 : 60);
          if (!rl.ok) return xc ? paymentRequired(xc, resource, 'one call above the free rate limit', 'rate limited: 60 requests per minute per IP. Wait a minute or pay per call.') : json({ error: 'rate limited: 60 requests per minute per IP' }, 429, { 'retry-after': '60' });
        }
        const res = (path === '/mcp' || path === '/api/mcp') ? await handleMcp(req, env, origin) : await handleApi(req, env, url, origin);
        if (rl) res.headers.set('x-ratelimit-remaining', String(rl.remaining));
        if (paid) res.headers.set('x-payment-response', paymentResponseHeader(paid));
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
    if (url.hostname.endsWith('.pages.dev') || env.SITE_LIVE !== '1') out.headers.set('x-robots-tag', 'noindex');
    if (path === '/llms.txt' || path === '/robots.txt' || path === '/sitemap.xml') out.headers.set('access-control-allow-origin', '*');
    return out;
  },
};

async function isPremium(req, path) {
  if (req.method !== 'POST') return false;
  if (path === '/api/v1/batch_risk_check') return true;
  if (path !== '/mcp' && path !== '/api/mcp') return false;
  try {
    const b = await req.clone().json();
    return (Array.isArray(b) ? b : [b]).some(m => m && m.method === 'tools/call' && m.params && m.params.name === 'batch_risk_check');
  } catch { return false; }
}
