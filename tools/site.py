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
NAV = [('/record', 'Record', 'record'), ('/wallets', 'Wallets', 'wallets'), ('/developers', 'Developers', 'developers'), ('/docs', 'Docs', 'docs')]
FOOT = [('/docs', 'Docs'), ('/developers', 'Developers'), ('/record', 'Record'), ('/verify', 'Verify'), ('/token', 'Token'), ('/burns', 'Burns'), ('/transparency', 'Transparency'), ('/roadmap', 'Roadmap'), ('/terms', 'Terms'), (X, 'X'), (TG, 'Telegram'), (GH, 'GitHub')]

def layout(title, desc, key, url, body):
    canon = DOMAIN + (url if url and url != '/' else '/')
    nav = ''.join(f'<a href="{h}"{" class=on" if k == key else ""}>{t}</a>' for h, t, k in NAV)
    mnav = ''.join(f'<a href="{h}">{t}</a>' for h, t, k in [('/', 'Home', 'home')] + NAV + [('/verify', 'Verify', ''), ('/token', 'Token', ''), ('/transparency', 'Transparency', ''), ('/roadmap', 'Roadmap', '')])
    foot = ''.join(f'<a href="{h}"' + (' rel="noopener" target="_blank"' if h.startswith('http') else '') + f'>{t}</a>' for h, t in FOOT)
    t = html.escape(title); d = html.escape(desc)
    robots = '<meta name="robots" content="noindex">' if key in ('sign', 'notfound') else ''
    return f'''<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#000"><meta name="referrer" content="no-referrer">
<title>{t}</title><meta name="description" content="{d}">{robots}
<link rel="canonical" href="{canon}"><link rel="icon" href="/img/favicon.png" type="image/png"><link rel="apple-touch-icon" href="/img/icon-180.png">
<meta property="og:type" content="website"><meta property="og:site_name" content="Onrecord"><meta property="og:title" content="{t}"><meta property="og:description" content="{d}"><meta property="og:url" content="{canon}"><meta property="og:image" content="{DOMAIN}/img/og.jpg">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:site" content="@onrecordapp"><meta name="twitter:image" content="{DOMAIN}/img/og.jpg">
<link rel="preload" href="/fonts/geist.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="/css/site.css?v=5">
</head><body data-page="{key}">
<header class="nav"><div class="wrap">
  <a class="brand" href="/"><span class="mark"><i></i></span>onrecord</a>
  <nav class="links">{nav}</nav>
  <div class="row"><button class="btn sm js-copy js-mcp-copy" data-copy="{DOMAIN}/mcp">Copy MCP URL</button><button class="menu-btn" id="menu-btn" aria-expanded="false">Menu</button></div>
</div></header>
<nav class="mnav" id="mnav">{mnav}</nav>
{body}
<footer><div class="wrap"><a class="brand" href="/"><span class="mark"><i></i></span>onrecord</a><nav>{foot}</nav></div></footer>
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
