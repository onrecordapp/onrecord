// checks for the extended minimum against a running build configured with test values:
// node test/extended.mjs http://localhost:8788   (env: NATIVE_TX, TOKEN_TX, TIER_KEY_FILE, BURN_TX, EXPECT_TOKEN_PAY=1)
import { readFileSync } from 'node:fs';
import { privateKeyToAccount } from 'viem/accounts';
const B = (process.argv[2] || 'http://localhost:8788').replace(/\/$/, '');
const PK = process.env.PREVIEW_KEY_FILE ? readFileSync(process.env.PREVIEW_KEY_FILE, 'utf8').trim() : '';
const H = (h = {}) => PK ? { ...h, 'x-onrecord-preview': PK } : h;
let pass = 0, fail = 0; const fails = [];
const ok = (n, c, i = '') => { if (c) { pass++; console.log('PASS', n, i); } else { fail++; fails.push(n); console.log('FAIL', n, i); } };
const get = async p => { const r = await fetch(B + p, { headers: H() }); return [r, await r.json().catch(() => null)]; };
const post = async (p, body, h = {}) => { const r = await fetch(B + p, { method: 'POST', headers: H({ 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...h }), body: JSON.stringify(body) }); return [r, await r.json().catch(() => null)]; };
const pay = (tx, network = 'elysium') => Buffer.from(JSON.stringify({ x402Version: 1, scheme: 'onchain-tx', network, payload: { txHash: tx } })).toString('base64');
const TX1 = { chain: 'elysium', to: '0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67', value: '0' };

// config flags
let [, c] = await get('/api/v1/config');
ok('config: holder_fee_share false', c.features.holder_fee_share === false);
ok('config: crosscheck on', c.features.chain_crosscheck === true);
const xOn = c.features.x402_pay_per_call;

// x402
if (xOn) {
  const [, x] = await get('/api/v1/x402');
  ok('x402 terms', x.enabled && x.accepts.length >= 1 && x.accepts[0].payTo, JSON.stringify(x.accepts.map(a => a.asset)));
  const tokOpt = x.accepts.find(a => a.asset !== 'native' && a.scheme === 'onchain-tx');
  ok('x402 token option carries discount', !c.features.token_payment_discount || (tokOpt && tokOpt.extra.discount_bps > 0), tokOpt && tokOpt.extra.discount_bps);
  let [r, j] = await post('/api/v1/batch_risk_check', { txs: [TX1] });
  ok('batch without payment -> 402', r.status === 402 && j.x402Version === 1 && j.accepts.length >= 1, r.status);
  [r, j] = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'batch_risk_check', arguments: { txs: [TX1] } } });
  ok('mcp batch without payment -> 402', r.status === 402 && j.accepts, r.status);
  [r, j] = await post('/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  ok('tools/list shows batch_risk_check', j.result.tools.some(t => t.name === 'batch_risk_check'));
  [r, j] = await post('/api/v1/batch_risk_check', { txs: [TX1] }, { 'x-payment': pay('0x' + '1'.repeat(64)) });
  ok('unknown tx -> 402 with error', r.status === 402 && /not found/.test(j.error), j && j.error);
  [r, j] = await post('/api/v1/batch_risk_check', { txs: [TX1] }, { 'x-payment': 'garbage' });
  ok('bad header -> 402', r.status === 402 && /x402Version/.test(j.error), j && j.error);
  if (process.env.NATIVE_TX) {
    [r, j] = await post('/api/v1/batch_risk_check', { txs: [TX1, { ...TX1, value: '0.01' }] }, { 'x-payment': pay(process.env.NATIVE_TX, 'base') });
    ok('wrong network rejected', r.status === 402 && /wrong network/.test(j.error), j && j.error);
    [r, j] = await post('/api/v1/batch_risk_check', { txs: [TX1, { ...TX1, value: '0.01' }] }, { 'x-payment': pay(process.env.NATIVE_TX) });
    const pr = r.headers.get('x-payment-response'); const prj = pr ? JSON.parse(Buffer.from(pr, 'base64').toString()) : {};
    ok('native payment -> 200 batch', r.status === 200 && j.count === 2 && j.results.every(x => x.verdict), r.status + ' ' + (j && (j.error || j.count)));
    ok('X-PAYMENT-RESPONSE', prj.success && prj.transaction === process.env.NATIVE_TX && typeof prj.remaining === 'number', JSON.stringify(prj));
    const [r2] = await post('/api/v1/batch_risk_check', { txs: [TX1] }, { 'x-payment': pay(process.env.NATIVE_TX) });
    const prj2 = JSON.parse(Buffer.from(r2.headers.get('x-payment-response') || 'e30=', 'base64').toString());
    ok('second call spends one more credit', r2.status === 200 && prj2.remaining === prj.remaining - 1, prj2.remaining);
    [r, j] = await post('/mcp', { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'batch_risk_check', arguments: { txs: [TX1] } } }, { 'x-payment': pay(process.env.NATIVE_TX) });
    ok('mcp batch with payment', r.status === 200 && j.result && !j.result.isError, r.status);
  }
  if (process.env.TOKEN_TX) {
    [r, j] = await post('/api/v1/batch_risk_check', { txs: [TX1] }, { 'x-payment': pay(process.env.TOKEN_TX) });
    if (process.env.EXPECT_TOKEN_PAY) ok('token payment -> 200', r.status === 200 && j.count === 1, r.status + ' ' + (j && j.error));
    else ok('token tx to another address rejected', r.status === 402 && /token amount/.test(j.error), j && j.error);
  }
} else {
  const [r, j] = await post('/api/v1/batch_risk_check', { txs: [TX1] });
  ok('batch off -> 404', r.status === 404, r.status);
  const [, x] = await get('/api/v1/x402');
  ok('x402 off note', x.enabled === false);
}

// tier
if (c.features.holder_tier && process.env.TIER_KEY_FILE) {
  const acct = privateKeyToAccount(readFileSync(process.env.TIER_KEY_FILE, 'utf8').trim());
  let [, m] = await post('/api/v1/tier', { address: acct.address });
  const signature = await acct.signMessage({ message: m.message });
  let [, t] = await post('/api/v1/tier', { address: acct.address, nonce: m.nonce, expires: m.expires, signature });
  ok('holder tier from gasless signature', t.active && t.tier === 'holder' && t.pass, JSON.stringify({ tier: t.tier, balance: t.balance }));
  const r = await fetch(B + '/api/v1/health', { headers: H({ 'x-onrecord-tier': t.pass }) });
  ok('tier pass raises the limit', Number(r.headers.get('x-ratelimit-remaining')) > 60, r.headers.get('x-ratelimit-remaining'));
  const fake = privateKeyToAccount('0x' + '3'.repeat(64));
  [, m] = await post('/api/v1/tier', { address: fake.address });
  [, t] = await post('/api/v1/tier', { address: fake.address, nonce: m.nonce, expires: m.expires, signature: await fake.signMessage({ message: m.message }) });
  ok('non-holder stays free', t.active && t.tier === 'free' && !t.pass, t.tier);
}

// burns
{
  const [, b] = await get('/api/v1/burns');
  if (c.features.burn_page) {
    ok('burns read', b.enabled && Array.isArray(b.burns), b.count);
    if (process.env.BURN_TX) ok('known burn tx listed with link', b.burns.some(x => x.tx === process.env.BURN_TX && x.explorer.endsWith(process.env.BURN_TX)), b.burns.length);
  } else ok('burns empty state', b.enabled === false && b.burns.length === 0);
}

// cross-check
{
  const [, x] = await get('/api/v1/crosscheck');
  ok('crosscheck covers 5 chains', x.chains.length === 5, x.chains.map(c => c.chain + ':' + c.status).join(' '));
  const el = x.chains.find(c => c.chain === 'elysium');
  ok('elysium: two RPCs + explorer agree', el.status === 'match' && el.checks[0].explorer_used, JSON.stringify(el.sources));
  ok('every chain shows both values', x.chains.filter(c => c.status !== 'unavailable').every(c => c.checks.every(k => k.a !== undefined && k.b !== undefined)));
}

// anchor
if (c.features.onchain_anchor) {
  let [, a] = await get('/api/v1/anchor');
  ok('anchor status', a.enabled && a.contract && a.owner, a.mode);
  if (process.env.ANCHOR_WAIT) {
    for (let i = 0; i < 10 && !(a.last_onchain_hour && a.anchored_hours > 0); i++) { await get('/api/v1/health'); await new Promise(z => setTimeout(z, 4000)); [, a] = await get('/api/v1/anchor'); }
    ok('digest anchored and read back', a.last_onchain_hour > 0 && a.anchored_hours > 0, JSON.stringify({ last: a.last_onchain_hour, n: a.anchored_hours }));
    const [, d] = await get('/api/v1/digests?limit=50');
    const row = d.digests.find(x => x.hour === a.last_onchain_hour);
    ok('digest row has tx and match', row && /^0x[0-9a-f]{64}$/.test(row.anchor_tx) && row.anchor_ok === 1 && d.anchor.tx_url, row && row.anchor_tx);
  }
} else {
  const [, a] = await get('/api/v1/anchor');
  ok('anchor off note', a.enabled === false && a.note);
}

// rate limit -> 402 when paid calls are on
if (process.env.RATE) {
  let last;
  for (let i = 0; i < 70; i++) { last = await fetch(B + '/api/v1/health', { headers: H() }); if (last.status !== 200) break; }
  ok('over the limit -> ' + (xOn ? '402' : '429'), last.status === (xOn ? 402 : 429), last.status);
}
console.log(`\n${pass} passed, ${fail} failed`); if (fail) { console.log('FAILED:', fails.join(', ')); process.exit(1); }
