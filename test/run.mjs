// end-to-end checks against a running deployment: node test/run.mjs https://host
const B = (process.argv[2] || 'http://localhost:8788').replace(/\/$/, '');
let pass = 0, fail = 0; const fails = [];
const ok = (name, cond, info = '') => { if (cond) { pass++; console.log('PASS', name, info); } else { fail++; fails.push(name); console.log('FAIL', name, info); } };
let id = 1;
const _f0 = globalThis.fetch;
const PK = process.env.PREVIEW_KEY_FILE ? (await import('node:fs')).readFileSync(process.env.PREVIEW_KEY_FILE, 'utf8').trim() : '';
const _f = (u, o = {}) => PK && String(u).startsWith(B) ? _f0(u, { ...o, headers: { ...(o.headers || {}), 'x-onrecord-preview': PK } }) : _f0(u, o);
globalThis.fetch = async (u, o) => { for (let i = 0; i < 4; i++) { const r = await _f(u, o); if (r.status !== 429 && r.status !== 402) return r; await new Promise(z => setTimeout(z, 20000)); } return _f(u, o); };
async function mcp(method, params) {
  const r = await fetch(B + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: id++, method, params }) });
  return r.json();
}
async function tool(name, args) { const r = await mcp('tools/call', { name, arguments: args }); return r.result; }
async function rpcDirect(url, method, params) { const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }); return (await r.json()).result; }

const CH = {
  hyperevm: { addr: '0x5555555555555555555555555555555555555555', rpc: 'https://rpc.hyperliquid.xyz/evm' },
  ethereum: { addr: '0x28C6c06298d514Db089934071355E5743bf21d60', rpc: 'https://ethereum-rpc.publicnode.com' },
  base: { addr: '0x4200000000000000000000000000000000000006', rpc: 'https://mainnet.base.org' },
  arbitrum: { addr: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1', rpc: 'https://arb1.arbitrum.io/rpc' },
  elysium: { addr: '0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67', rpc: 'https://rpc.elysium.kinetiq.xyz' },
  robinhood: { addr: '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73', rpc: 'https://rpc.mainnet.chain.robinhood.com' },
};

const init = await mcp('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
ok('mcp initialize', init.result?.serverInfo?.name === 'onrecord', init.result?.protocolVersion);
const note = await fetch(B + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
ok('mcp notification 202', note.status === 202);
ok('mcp ping', !!(await mcp('ping', {})).result);
const list = await mcp('tools/list', {});
ok('mcp tools/list', list.result?.tools?.length >= 14, list.result?.tools?.length + ' tools');
const g = await fetch(B + '/mcp'); ok('mcp GET 405', g.status === 405);
const batch = await (await fetch(B + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify([{ jsonrpc: '2.0', id: 91, method: 'ping' }, { jsonrpc: '2.0', id: 92, method: 'tools/list' }]) })).json();
ok('mcp batch', Array.isArray(batch) && batch.length === 2);

const r0 = await tool('about', {}); ok('tool about', !r0.isError);
const r1 = await tool('get_chains', {}); ok('tool get_chains', r1.structuredContent?.every?.(c => c.ok), r1.structuredContent?.map?.(c => c.key + ':' + c.block).join(' '));

for (const [k, c] of Object.entries(CH)) {
  const b = await tool('get_balance', { chain: k, address: c.addr }); ok(`get_balance ${k}`, !b.isError && b.structuredContent.balance !== undefined, b.structuredContent?.balance);
  const t = await tool('get_tokens', { chain: k, address: c.addr }); ok(`get_tokens ${k}`, !t.isError, (t.structuredContent?.tokens || []).length + ' tokens');
  const bn = await rpcDirect(c.rpc, 'eth_blockNumber', []);
  let hash = null;
  for (let i = k === 'robinhood' ? 50 : 1; i < 80 && !hash; i++) { const blk = await rpcDirect(c.rpc, 'eth_getBlockByNumber', ['0x' + (BigInt(bn) - BigInt(i)).toString(16), false]); hash = blk?.transactions?.[0] || null; }
  if (hash) { const tx = await tool('get_tx', { chain: k, hash }); ok(`get_tx ${k}`, !tx.isError && tx.structuredContent.found, tx.structuredContent?.status); }
  else ok(`get_tx ${k}`, false, 'no recent tx found');
  const sim = await tool('simulate_tx', { chain: k, to: '0x000000000000000000000000000000000000dEaD', value: '0.001' }); ok(`simulate_tx ${k}`, !sim.isError && sim.structuredContent.simulation.ok, 'trace=' + sim.structuredContent?.simulation?.trace);
  const ex = await tool('explain_tx', { chain: k, to: c.addr, data: '0x095ea7b3000000000000000000000000000000000022d473030f116ddee9f6b43ac78ba3ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff' }); ok(`explain_tx ${k}`, !ex.isError && ex.structuredContent.plain, ex.structuredContent?.plain);
  const rc = await tool('risk_check', { chain: k, to: '0x000000000000000000000000000000000000dEaD', value: '0.001' }); ok(`risk_check ${k}`, !rc.isError && ['pass', 'warn', 'block'].includes(rc.structuredContent.verdict), rc.structuredContent?.verdict + ' ' + (rc.structuredContent?.rules || []).map(r => r.id).join(','));
  const pr = await tool('prepare_tx', { chain: k, to: '0x000000000000000000000000000000000000dEaD', value: '0.001' }); ok(`prepare_tx ${k}`, !pr.isError && (pr.structuredContent.sign_url || pr.structuredContent.verdict === 'block'), pr.structuredContent?.verdict + ' ' + (pr.structuredContent?.sign_url || '').slice(0, 60));
  const aw = await tool('agent_wallet_plan', { chain: k, owner: '0x4444444444444444444444444444444444444444', agent: '0x5555555555555555555555555555555555555556', limit: '0.1' }); ok(`agent_wallet_plan ${k}`, !aw.isError && /^0x[0-9a-f]{40}$/.test(aw.structuredContent.predicted_safe || ''), aw.structuredContent?.predicted_safe);
  const ga = await tool('get_allowance', { chain: k, safe: c.addr }); ok(`get_allowance ${k}`, !ga.isError);
}
// rules
const eoa = await tool('risk_check', { chain: 'base', token: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', to: '0x000000000000000000000000000000000000bEEF', amount: '10', action: 'approve' });
ok('rule approval_to_eoa -> block', eoa.structuredContent?.verdict === 'block' && eoa.structuredContent.rules.some(r => r.id === 'approval_to_eoa'));
const self = await tool('risk_check', { chain: 'ethereum', token: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', to: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', amount: '1' });
ok('rule token_to_itself -> block', self.structuredContent?.rules?.some(r => r.id === 'token_to_itself'));
const pepe = await tool('risk_check', { chain: 'ethereum', token: '0x6982508145454Ce325dDbE47a25d4ec3d2311933', to: '0x000000000022D473030F116dDEE9F6B43aC78BA3', amount: '1000', action: 'approve' });
ok('transfer simulation on a token', (pepe.structuredContent?.layers?.transfer_sim || []).length > 0, JSON.stringify(pepe.structuredContent?.layers?.transfer_sim));
const at = await tool('allowance_transfer', { chain: 'base', safe: '0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67', agent: '0x5555555555555555555555555555555555555556', to: '0x000000000000000000000000000000000000bEEF', amount: '0.01' });
ok('allowance_transfer on a non-Safe -> error', at.isError === true, at.content?.[0]?.text);
const bad = await tool('get_balance', { chain: 'solana', address: '0x0' }); ok('bad input isError', bad.isError === true);

// REST
for (const p of ['/api/v1/health', '/api/v1/config', '/api/v1/openapi.json', '/api/v1/tools', '/api/v1/records?limit=5', '/api/v1/digests', '/api/v1/stats', '/api/v1/demo', '/llms.txt', '/robots.txt', '/sitemap.xml']) {
  const r = await fetch(B + p); ok('GET ' + p, r.status === 200, r.status);
}
const recs = await (await fetch(B + '/api/v1/records?limit=1&source=all')).json();
const rid = recs.records?.[0]?.id;
const v = await (await fetch(B + '/api/v1/verify/' + rid)).json(); ok('verify recomputes hash', v.hash_ok === true, rid);
const signUrl = (await tool('prepare_tx', { chain: 'base', to: '0x000000000000000000000000000000000000dEaD', value: '0.001' })).structuredContent.sign_url;
const tok = signUrl.split('/sign/')[1];
const s = await (await fetch(B + '/api/v1/sign/' + tok)).json(); ok('sign link loads + re-simulates', s.verdict && s.tx?.to && !s.expired, s.verdict);
const tamper = await fetch(B + '/api/v1/sign/' + tok.slice(0, -2) + 'xx'); ok('tampered sign link rejected', tamper.status === 400);
const sub = await (await fetch(B + `/api/v1/records/${s.record_id}/submitted`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tx_hash: '0x' + '1'.repeat(64) }) })).json(); ok('submitted unknown tx -> pending', sub.status === 'pending');
const tier = await (await fetch(B + '/api/v1/tier', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: '0x4444444444444444444444444444444444444444' }) })).json(); ok('tier returns message (gasless)', tier.status === 'needs_signature');
console.log(`\n${pass} passed, ${fail} failed`, fails.join(', '));
process.exit(fail ? 1 : 0);
