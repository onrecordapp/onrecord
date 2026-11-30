import sys, json, asyncio
from playwright.async_api import async_playwright
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); from preview import preview_cookies
B = sys.argv[1].rstrip('/'); OUT = sys.argv[2]
PAGES = sys.argv[3:] + ['/', '/record', '/verify', '/wallets', '/developers', '/docs', '/token', '/burns', '/transparency', '/roadmap', '/terms', '/sign/', '/nope-404']
async def main():
    res = {}
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        for vw, vh, tag in [(1440, 900, 'desktop'), (390, 844, 'mobile')]:
            ctx = await br.new_context(viewport={'width': vw, 'height': vh}, device_scale_factor=1 if tag == 'desktop' else 2)
            if preview_cookies(B): await ctx.add_cookies(preview_cookies(B))
            for path in PAGES:
                pg = await ctx.new_page(); errs = []
                pg.on('console', lambda m, e=errs: e.append('console.' + m.type + ': ' + m.text) if m.type in ('error', 'warning') else None)
                pg.on('pageerror', lambda x, e=errs: e.append('pageerror: ' + str(x)))
                pg.on('requestfailed', lambda r, e=errs: e.append('reqfail: ' + r.url))
                pg.on('response', lambda r, e=errs: e.append(f'http {r.status}: {r.url}') if r.status >= 400 and '/nope-404' not in r.url else None)
                await pg.goto(B + path, wait_until='networkidle', timeout=60000)
                await pg.wait_for_timeout(2500)
                name = (path.strip('/').split('.')[0].replace('/', '_') or 'home')
                await pg.screenshot(path=f'{OUT}/{tag}_{name}.png', full_page=True)
                await pg.screenshot(path=f'{OUT}/{tag}_{name}_top.png')
                res[f'{tag} {path}'] = errs
                await pg.close()
            await ctx.close()
        await br.close()
    print(json.dumps(res, indent=1))
asyncio.run(main())
