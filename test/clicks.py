import sys, os, json, asyncio, re
from playwright.async_api import async_playwright
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); from preview import preview_cookies
from eth_account import Account
from eth_account.messages import encode_defunct
B = sys.argv[1].rstrip('/')
acct = Account.from_key(open(os.environ['CLICK_KEY_FILE']).read().strip()) if os.environ.get('CLICK_KEY_FILE') else Account.create()
MOCK = """
(() => {
  const A = '%s'; let cid = '0x1';
  window.ethereum = { isMock: true, on(){}, removeListener(){}, async request({method, params}) {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [A];
    if (method === 'eth_chainId') return cid;
    if (method === 'wallet_switchEthereumChain') { cid = params[0].chainId; return null; }
    if (method === 'wallet_addEthereumChain') { cid = params[0].chainId; return null; }
    if (method === 'personal_sign') return await window.__sign(params[0]);
    if (method === 'eth_sendTransaction') return '0x' + 'ab'.repeat(32);
    throw Object.assign(new Error('unsupported ' + method), {code: 4200});
  }};
})();
""" % acct.address.lower()
R = {}; ERR = []; BAD = []
def ok(k, cond, info=''): R[k] = ('PASS' if cond else 'FAIL') + (' ' + str(info)[:160] if info else '')
async def txt(pg, sel): return (await pg.text_content(sel) or '').strip()
async def main():
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        ctx = await br.new_context(viewport={'width': 1440, 'height': 900}, permissions=['clipboard-read', 'clipboard-write'], bypass_csp=True)
        if preview_cookies(B): await ctx.add_cookies(preview_cookies(B))
        await ctx.add_init_script(MOCK)
        await ctx.expose_function('__sign', lambda h: '0x' + acct.sign_message(encode_defunct(hexstr=h) if h.startswith('0x') else encode_defunct(text=h)).signature.hex().removeprefix('0x'))
        def watch(pg):
            pg.on('console', lambda m: ERR.append(pg.url + ' ' + m.text) if m.type == 'error' else None)
            pg.on('pageerror', lambda x: ERR.append(pg.url + ' pageerror ' + str(x)))
            async def bad(r):
                if r.status >= 500:
                    try: BAD.append(f'{r.status} {r.url} ' + (await r.text())[:200])
                    except Exception: BAD.append(f'{r.status} {r.url}')
            pg.on('response', lambda r: asyncio.ensure_future(bad(r)))
        pg = await ctx.new_page(); watch(pg)
        # home
        await pg.goto(B + '/', wait_until='networkidle'); await pg.wait_for_timeout(1500)
        vs = []
        for i in range(5):
            await pg.click(f'#asks button >> nth={i}')
            await pg.wait_for_function('document.querySelector("#r-vt").textContent.trim() && !document.querySelector("#rec").classList.contains("fade")', timeout=60000)
            await pg.wait_for_timeout(2500)
            vs.append(await txt(pg, '#r-vt'))
        ok('home demo 5 verdicts', vs == ['PASS', 'WARN', 'BLOCK', 'PASS', 'PASS'], vs)
        chains = await txt(pg, '#chains'); ok('home live blocks', chains.count('block') >= 5, chains[:120])
        rl = await txt(pg, '#recline'); ok('home record line', 'verdicts on record' in rl, rl)
        await pg.click('#top button:has-text("Copy")') if await pg.query_selector('#top button:has-text("Copy")') else None
        codes = set()
        for t in ['claude', 'chatgpt', 'cursor', 'vscode', 'grok', 'http']:
            await pg.click(f'#tabs [data-t={t}]'); codes.add(await txt(pg, '#code') + await txt(pg, '#how-list'))
        ok('home connect tabs', len(codes) == 6)
        await pg.click('#copy-code'); clip = await pg.evaluate('navigator.clipboard.readText()'); ok('copy button', B in clip, clip[:60])
        await pg.locator('#faq details >> nth=0').click(); ok('faq opens', await pg.locator('#faq details >> nth=0').get_attribute('open') is not None)
        await pg.locator('#cap-day').evaluate('e => { e.value = e.max; e.dispatchEvent(new Event("input", {bubbles:true})) }')
        ok('cap slider', await txt(pg, '#cap-day-v') != '', await txt(pg, '#cap-day-v'))
        # record
        await pg.goto(B + '/record', wait_until='networkidle'); await pg.wait_for_timeout(1500)
        await pg.click('#vtabs [data-v=pass]'); await pg.wait_for_timeout(2000)
        vt = await pg.locator('#feed tr td:nth-child(3)').all_text_contents()
        ok('record filter pass', vt and all('PASS' in v for v in vt), len(vt))
        await pg.select_option('#f-chain', 'elysium'); await pg.wait_for_timeout(2000)
        ct = await pg.locator('#feed tr td:nth-child(2)').all_text_contents()
        ok('record filter chain', ct and all('elysium' in c.lower() for c in ct), len(ct))
        await pg.click('#vtabs [data-v=all]'); await pg.select_option('#f-chain', 'all'); await pg.wait_for_timeout(2000)
        dg = await txt(pg, '#digests'); ok('digests shown', len(dg) > 20, dg[:100])
        ac = await pg.locator('#digests tr td:nth-child(5)').all_text_contents(); ok('digests on-chain column', ac and all(a.strip() for a in ac), ac[:3])
        await pg.locator('#feed tr >> nth=0').click(); await pg.wait_for_timeout(2500)
        ok('record detail', '/record/r_' in pg.url and not await pg.locator('#rec-one').is_hidden(), pg.url)
        await pg.click('#one-verify'); await pg.wait_for_timeout(4000)
        vo = await txt(pg, '#v-out'); ok('verify from record', 'match' in vo.lower(), vo[:140])
        # verify page
        await pg.goto(B + '/verify', wait_until='networkidle'); await pg.click('#v-latest'); await pg.wait_for_timeout(4000)
        vo = await txt(pg, '#v-out'); ok('verify latest', 'match' in vo.lower() and 'mismatch' not in vo.lower(), vo[:140])
        await pg.wait_for_function('/Read \\d|Could not/.test(document.querySelector("#xc-note").textContent)', timeout=60000)
        xr = await pg.locator('#xc-rows b.pill').all_text_contents(); ok('crosscheck table', len(xr) >= 10 and xr.count('MATCH') >= len(xr) - 3, f"{xr.count('MATCH')}/{len(xr)} " + await txt(pg, '#xc-note'))
        await pg.click('#xc-go'); await pg.wait_for_function('/Read \\d|Could not/.test(document.querySelector("#xc-note").textContent)', timeout=60000); ok('crosscheck re-run', True, await txt(pg, '#xc-note'))
        ak = await txt(pg, '#anc-kv'); ok('anchor panel', ('Live on' in ak) or ('not set yet' in ak), ak[:140])
        if not await pg.locator('#anc-act').is_hidden():
            await pg.click('#anc-go'); await pg.wait_for_timeout(3000); ao = await txt(pg, '#anc-out')
            ok('anchor write with wallet (mock, no broadcast)', 'Sent:' in ao or 'not the owner' in ao, ao[:120])
        # burns
        await pg.goto(B + '/burns', wait_until='networkidle'); await pg.wait_for_timeout(4000)
        br_ = await txt(pg, '#b-rows'); ok('burns page', ('…' in br_ and 'transfer' in br_.lower()) or 'not live yet' in br_ or 'No transfers' in br_, br_[:140])
        # developers
        await pg.goto(B + '/developers', wait_until='networkidle'); await pg.wait_for_timeout(2000)
        tg = await pg.locator('#toolgrid > div').count(); want = len((await (await pg.request.get(B + '/api/v1/tools')).json())['tools']); ok('tools list', tg == want and tg >= 15, f'{tg}/{want}')
        x4 = await txt(pg, '#x4-kv'); ok('developers x402 terms', 'per call' in x4 or 'not enabled' in x4, x4[:120])
        st = await pg.locator('#status-rows tr').count(); ok('chain status', st == 5, st)
        await pg.click('#t-go'); await pg.wait_for_selector('#t-out .verdict', timeout=60000)
        ok('playground risk', True, await txt(pg, '#t-out .verdict'))
        await pg.click('#t-prep'); await pg.wait_for_selector('#t-out .note.okk a', timeout=60000)
        link = await pg.get_attribute('#t-out .note.okk a', 'href'); ok('playground sign link', '/sign/' in link, link)
        # sign
        await pg.goto(link, wait_until='networkidle'); await pg.wait_for_timeout(4000)
        ok('sign page loads', not await pg.locator('#s-body').is_hidden(), await txt(pg, '#s-plain'))
        await pg.click('#s-connect'); await pg.wait_for_timeout(1000)
        ok('sign connect (mock)', not await pg.locator('#s-send-btn').is_hidden(), await txt(pg, '#s-acct'))
        await pg.click('#s-send-btn'); await pg.wait_for_function('document.querySelector("#s-msg").textContent.includes("Transaction")', timeout=40000)
        ok('sign send (mock, no broadcast)', 'Transaction' in await txt(pg, '#s-msg'), await txt(pg, '#s-msg'))
        await pg.goto(link[:-3] + 'xyz', wait_until='networkidle'); await pg.wait_for_timeout(2500)
        ok('sign tampered rejected', 'does not work' in await txt(pg, '#s-title'), await txt(pg, '#s-err'))
        # wallets
        await pg.goto(B + '/wallets', wait_until='networkidle'); await pg.wait_for_timeout(1000)
        await pg.click('#w-connect'); ok('wallets connect (mock)', 'Owner' in await txt(pg, '#w-acct'))
        await pg.select_option('#w-chain', 'base'); await pg.fill('#w-agent', Account.create().address)
        await pg.click('#w-plan'); await pg.wait_for_selector('#w-out dl', timeout=60000)
        wo = await txt(pg, '#w-out'); ok('wallets plan (owner only + module delegate)', 'Predicted Safe' in wo and 'only owner' in wo and 'AllowanceModule' in wo, wo[:160])
        await pg.click('#w-create'); await pg.wait_for_function('document.querySelector("#w-out").textContent.includes("Creation sent")', timeout=40000); ok('wallets create (mock)', 'Creation sent' in await txt(pg, '#w-out'))
        await pg.click('#w-config'); await pg.wait_for_function('document.querySelector("#w-out").textContent.includes("does not exist yet") || document.querySelector("#w-out").textContent.includes("Limit transaction sent")', timeout=40000)
        ok('turn on limit waits for the Safe (mock create)', 'does not exist yet' in await txt(pg, '#w-out'))
        await pg.fill('#w-safe', ''); await pg.click('#w-revoke'); await pg.wait_for_timeout(300); ok('remove agent needs the Safe', 'EXISTING SAFE' in await txt(pg, '#w-out'))
        await pg.select_option('#l-chain', 'base'); await pg.fill('#l-safe', '0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67'); await pg.click('#l-go'); await pg.wait_for_function('!document.querySelector("#l-out").textContent.includes("Reading")', timeout=40000)
        ok('safe lookup', 'not a Safe' in await txt(pg, '#l-out'), await txt(pg, '#l-out'))
        # token
        await pg.goto(B + '/token', wait_until='networkidle'); await pg.click('#tier-go'); await pg.wait_for_timeout(5000)
        to = await txt(pg, '#tier-out'); ok('holder check (gasless sign)', 'Signature checked' in to or 'Tier' in to, to)
        tk = await txt(pg, '#tok-kv'); ok('token live settings', 'Holder tier' in tk and 'Fee share' in tk, tk[:160])
        # transparency
        await pg.goto(B + '/transparency', wait_until='networkidle'); await pg.wait_for_timeout(1500)
        await pg.click('#tr-check'); await pg.wait_for_timeout(10000)
        oks = await pg.locator('#tr-out b[data-v=pass]').count(); ok('factory on 5 chains', oks == 5, oks)
        ta = await txt(pg, '#tr-anc'); ok('transparency anchor', len(ta) > 10, ta[:100])
        r = await pg.request.get(B + '/contracts/OnrecordAnchor.sol'); ok('contract source served', r.status == 200 and 'contract OnrecordAnchor' in await r.text())
        # mobile menu
        m = await ctx.new_page(); watch(m); await m.set_viewport_size({'width': 390, 'height': 844})
        await m.goto(B + '/', wait_until='networkidle'); await m.click('.menu-btn, #menu, button:has-text("Menu")'); await m.wait_for_timeout(500)
        ok('mobile menu', await m.locator('#mnav').is_visible())
        await m.click('#mnav a:has-text("Record")'); await m.wait_for_timeout(1000); ok('mobile menu nav', m.url.rstrip('/').endswith('/record'), m.url)
        # links
        links = set()
        for path in ['/', '/record', '/verify', '/wallets', '/developers', '/docs', '/token', '/burns', '/transparency', '/terms']:
            await pg.goto(B + path, wait_until='networkidle')
            for h in await pg.eval_on_selector_all('a[href]', 'as => as.map(a => a.href)'): links.add(h.split('#')[0])
        bad = []; ext = []
        for h in sorted(links):
            if h.startswith(B):
                r = await pg.request.get(h); 
                if r.status >= 400: bad.append((h, r.status))
            else: ext.append(h)
        ok('internal links 200', not bad, bad)
        R['_external_links'] = ext
        await br.close()
    R['_console_errors'] = ERR
    R['_server_errors'] = BAD
    print(json.dumps(R, indent=1))
asyncio.run(main())
