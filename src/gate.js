import { hmac } from './util.js';

const HOLD_ASSETS = new Set(['/img/block.jpg', '/img/og.jpg', '/img/favicon.png', '/img/icon-180.png', '/fonts/geist.woff2', '/fonts/geist-mono.woff2']);

const HOLD_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>onrecord</title><meta name="description" content="onrecord"><link rel="icon" href="/img/favicon.png"><link rel="apple-touch-icon" href="/img/icon-180.png"><meta property="og:title" content="onrecord"><meta property="og:image" content="/img/og.jpg"><meta name="twitter:card" content="summary_large_image"><style>
@font-face{font-family:Geist;src:url(/fonts/geist.woff2) format("woff2");font-weight:100 900;font-display:swap}
@font-face{font-family:"Geist Mono";src:url(/fonts/geist-mono.woff2) format("woff2");font-weight:100 900;font-display:swap}
*{box-sizing:border-box;margin:0}html,body{height:100%}
body{background:#000;color:#e8eceb;font-family:Geist,system-ui,sans-serif;display:flex;align-items:center;justify-content:center;padding:32px;-webkit-font-smoothing:antialiased}
main{display:flex;flex-direction:column;align-items:center;text-align:center;gap:28px;max-width:520px}
img{width:min(260px,62vw);height:auto;filter:drop-shadow(0 0 60px rgba(80,210,193,.18))}
.mark{display:flex;align-items:center;gap:10px;font-size:17px;letter-spacing:-.01em}
.mark i{width:14px;height:14px;border:1.5px solid #97FCE4;border-radius:3px;display:inline-flex;align-items:center;justify-content:center}
.mark i:after{content:"";width:4px;height:4px;border-radius:50%;background:#97FCE4}
p{font-family:"Geist Mono",ui-monospace,monospace;font-size:13px;color:#8a9592;letter-spacing:.02em}
a{color:#97FCE4;text-decoration:none;border-bottom:1px solid rgba(151,252,228,.35);font-family:"Geist Mono",ui-monospace,monospace;font-size:13px}
a:hover{border-bottom-color:#97FCE4}
</style></head><body><main><img src="/img/block.jpg" alt=""><div class="mark"><i></i>onrecord</div><p>Not open yet.</p><a href="https://x.com/onrecordapp" rel="noopener">@onrecordapp</a></main></body></html>`;

const HOLD_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'x-robots-tag': 'noindex, nofollow',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'none'; img-src 'self'; font-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

function holdPage(status) { return new Response(HOLD_PAGE, { status, headers: HOLD_HEADERS }); }

function eq(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0;
}

function cookie(req, name) {
  const c = req.headers.get('cookie') || '';
  for (const part of c.split(';')) { const [k, ...v] = part.trim().split('='); if (k === name) return v.join('='); }
  return null;
}

// returns a Response when the request must not reach the full site, or null to let it through
export async function gate(req, env) {
  if (env.SITE_LIVE === '1') return null;
  const url = new URL(req.url);
  const path = url.pathname;
  const key = env.PREVIEW_KEY || '';
  if (key.length >= 24) {
    const token = await hmac(key, 'onrecord-preview');
    if (eq(cookie(req, 'orp') || '', token) || eq(req.headers.get('x-onrecord-preview') || '', key)) {
      if (path === '/__p/out') return new Response(null, { status: 302, headers: { location: '/', 'set-cookie': 'orp=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax', 'cache-control': 'no-store' } });
      return null;
    }
    if (path.startsWith('/__p/') && eq(path.slice(5), key)) {
      return new Response(null, { status: 302, headers: { location: '/', 'set-cookie': `orp=${token}; Path=/; Max-Age=604800; Secure; HttpOnly; SameSite=Lax`, 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
    }
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return holdPage(404);
  if (path === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n', { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
  if (HOLD_ASSETS.has(path)) return 'asset';
  return holdPage(path === '/' ? 200 : 404);
}
