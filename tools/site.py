#!/usr/bin/env python3
"""Render pages/*.html into site/ with the shared layout."""
import os, html
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOMAIN = 'https://onrecordapp.xyz'
X = 'https://x.com/onrecordapp'
GH = 'https://github.com/onrecordapp/onrecord'
TG = 'https://t.me/onrecordapp_bot'
PAGES = [
  # (source, out path, url path, title, description, page key)
  ('home.html', 'index.html', '/', 'Onrecord: an MCP gateway that lets AI agents use the chain without blind signing', 'One MCP URL gives your AI agents HyperEVM, Elysium, Robinhood Chain, Ethereum, Base and Arbitrum. Every transaction is simulated, explained, risk-checked and left on a public record. You sign in your own wallet.', 'home'),
  ('record.html', 'record/index.html', '/record', 'Record: every verdict Onrecord has issued', 'Public feed of simulations and risk verdicts with hashes, chained hourly digests and signed transaction matches.', 'record'),
  ('verify.html', 'verify/index.html', '/verify', 'Verify a record', 'Recompute a record hash and its hourly digest in your browser.', 'verify'),
  ('sign.html', 'sign/index.html', '/sign', 'Review and sign', 'Fresh simulation and verdict before you sign in your own wallet.', 'sign'),
  ('wallets.html', 'wallets/index.html', '/wallets', 'Agent wallets with an on-chain limit', 'A Safe only you own; your agent gets a daily allowance in the Safe AllowanceModule and cannot go above it.', 'wallets'),
  ('developers.html', 'developers/index.html', '/developers', 'Developers: connect Onrecord to Claude, ChatGPT, Cursor and VS Code', 'MCP connect guides, live tool list, a playground and the HTTP API.', 'developers'),
  ('docs.html', 'docs/index.html', '/docs', 'Docs', 'How Onrecord simulates, explains, checks and records transactions, with every rule and limit.', 'docs'),
  ('token.html', 'token/index.html', '/token', 'Token', 'What the token does in Onrecord and where creator fees go.', 'token'),
  ('transparency.html', 'transparency/index.html', '/transparency', 'Transparency', 'What runs where, which contracts we use, what we store and what we never touch.', 'transparency'),
  ('burns.html', 'burns/index.html', '/burns', 'Burns', 'Every transfer of the token to the zero or dead address, with transaction links.', 'burns'),
  ('roadmap.html', 'roadmap/index.html', '/roadmap', 'Roadmap', 'What Onrecord runs now and what comes next, in phases.', 'roadmap'),
  ('terms.html', 'terms/index.html', '/terms', 'Terms and privacy', 'Terms of use and privacy for Onrecord.', 'terms'),
  ('404.html', '404.html', None, 'Not found', 'This page does not exist.', 'notfound'),
]
NAV = [('/record', 'Record', 'record'), ('/wallets', 'Wallets', 'wallets'), ('/developers', 'Developers', 'developers'), ('/docs', 'Docs', 'docs'), ('/roadmap', 'Roadmap', 'roadmap')]
FOOT = [('/docs', 'Docs'), ('/developers', 'Developers'), ('/record', 'Record'), ('/verify', 'Verify'), ('/token', 'Token'), ('/burns', 'Burns'), ('/transparency', 'Transparency'), ('/roadmap', 'Roadmap'), ('/terms', 'Terms'), (X, 'X'), (TG, 'Telegram'), (GH, 'GitHub')]

# Brand mark lives in site/img/logo.svg. Replace that file to swap the logo
# (e.g. after a pick from onrecord-ops/logo-v2) and re-render.
def brand():
    return (
        '<a class="brand" href="/" aria-label="onrecord">'
        '<img class="logo" src="/img/logo.svg" width="22" height="22" alt="">'
        '<span class="wordmark">onrecord</span>'
        '</a>'
    )

def _icon(d):
    return f'<svg viewBox="0 0 24 24" aria-hidden="true" width="16" height="16"><path fill="currentColor" d="{d}"/></svg>'

# Official-style marks; kept inline so the links are in the static HTML.
_SOCIAL = [
    (X, 'Onrecord on X', 'M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-4.714-6.231-5.401 6.231H2.744l7.727-8.835L1.254 2.25H8.08l4.253 5.622L18.244 2.25zm-1.161 17.52h1.833L7.084 4.126H5.117z'),
    (TG, 'Onrecord on Telegram', 'M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z'),
    (GH, 'Onrecord on GitHub', 'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12'),
]

def socials():
    links = ''.join(
        f'<a href="{h}" aria-label="{lab}" target="_blank" rel="noopener">{_icon(d)}</a>'
        for h, lab, d in _SOCIAL
    )
    return f'<nav class="social" aria-label="Onrecord on the web">{links}</nav>'

def layout(title, desc, key, url, body):
    canon = DOMAIN + (url if url and url != '/' else '/')
    nav = ''.join(f'<a href="{h}"{" class=on" if k == key else ""}>{t}</a>' for h, t, k in NAV)
    mnav = ''.join(f'<a href="{h}">{t}</a>' for h, t, k in [('/', 'Home', 'home')] + NAV + [('/verify', 'Verify', ''), ('/token', 'Token', ''), ('/transparency', 'Transparency', '')])
    foot = ''.join(f'<a href="{h}"' + (' rel="noopener" target="_blank"' if h.startswith('http') else '') + f'>{t}</a>' for h, t in FOOT)
    t = html.escape(title); d = html.escape(desc)
    robots = '<meta name="robots" content="noindex">' if key in ('sign', 'notfound') else ''
    return f'''<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#000"><meta name="referrer" content="no-referrer">
<title>{t}</title><meta name="description" content="{d}">{robots}
<link rel="canonical" href="{canon}"><link rel="icon" href="/img/favicon.png" type="image/png"><link rel="apple-touch-icon" href="/img/icon-180.png">
<meta property="og:type" content="website"><meta property="og:site_name" content="Onrecord"><meta property="og:title" content="{t}"><meta property="og:description" content="{d}"><meta property="og:url" content="{canon}"><meta property="og:image" content="{DOMAIN}/img/og.jpg">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:site" content="@onrecordapp"><meta name="twitter:image" content="{DOMAIN}/img/og.jpg">
<link rel="preload" href="/fonts/geist.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="/css/site.css?v=6">
</head><body data-page="{key}">
<header class="nav"><div class="wrap">
  {brand()}
  <nav class="links">{nav}</nav>
  <div class="row">{socials()}<button class="btn sm js-copy js-mcp-copy" data-copy="{DOMAIN}/mcp">Copy MCP URL</button><button class="menu-btn" id="menu-btn" aria-expanded="false">Menu</button></div>
</div></header>
<nav class="mnav" id="mnav">{mnav}</nav>
{body}
<footer><div class="wrap">{brand()}<nav>{foot}</nav></div></footer>
<div class="toast" id="toast">Copied</div>
<script src="/js/app.js?v=7" defer></script></body></html>
'''

def main():
    for src, out, url, title, desc, key in PAGES:
        body = open(os.path.join(ROOT, 'pages', src)).read()
        p = os.path.join(ROOT, 'site', out)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        open(p, 'w').write(layout(title, desc, key, url, body))
    print('rendered', len(PAGES), 'pages')

if __name__ == '__main__':
    main()
