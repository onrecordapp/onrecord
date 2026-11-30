// end-to-end agent wallet with on-chain limits against a local build whose Elysium RPC points at an anvil fork
// node test/allowance.mjs http://localhost:8788 http://127.0.0.1:8548   (fork only: test keys are generated here)
// other chain: TEST_CHAIN=robinhood (the local build needs TEST_RPC_OVERRIDE for that chain)
import { createPublicClient, createTestClient, createWalletClient, http, parseEther, encodeFunctionData, parseAbi, formatEther } from 'viem';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
const B = (process.argv[2] || 'http://localhost:8788').replace(/\/$/, ''), RPC = process.argv[3] || 'http://127.0.0.1:8548';
const CK = process.env.TEST_CHAIN || 'elysium';
const CFG = { elysium: { id: 99901, sym: 'HYPE', token: '0x392bc408d01e6186c195ac630758bfabcd9133b6' }, robinhood: { id: 4663, sym: 'ETH', token: '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73' } }[CK];
const chain = { id: CFG.id, name: 'fork', nativeCurrency: { name: CFG.sym, symbol: CFG.sym, decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const pub = createPublicClient({ chain, transport: http(RPC) }), test = createTestClient({ chain, mode: 'anvil', transport: http(RPC) });
let pass = 0, fail = 0; const ok = (n, c, i = '') => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', n, i); };
const t = async (name, args) => { const r = await fetch(B + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }); const j = await r.json(); return { err: j.result?.isError ? j.result.content[0].text : null, d: j.result?.structuredContent }; };
const owner = privateKeyToAccount(generatePrivateKey()), agent = privateKeyToAccount(generatePrivateKey()), stranger = privateKeyToAccount(generatePrivateKey()), dest = privateKeyToAccount(generatePrivateKey()).address;
for (const a of [owner, agent, stranger]) await test.setBalance({ address: a.address, value: parseEther('5') });
const send = async (acct, tx) => { const w = createWalletClient({ account: acct, chain, transport: http(RPC) }); const h = await w.sendTransaction({ to: tx.to, data: tx.data, value: BigInt(tx.value || 0) }); return (await pub.waitForTransactionReceipt({ hash: h })).status; };
const TOKEN = CFG.token;

let p = await t('agent_wallet_plan', { chain: CK, owner: owner.address, agent: agent.address, limit: '0.1', reset_hours: 24 });
ok('plan: create step, owner only', p.d?.step === 'create' && p.d.owners_after.length === 1 && p.d.create.sign_url, p.err || p.d.predicted_safe);
const safe = p.d.predicted_safe;
ok('owner creates Safe', await send(owner, p.d.create.tx) === 'success');
p = await t('agent_wallet_plan', { chain: CK, owner: owner.address, agent: agent.address, limit: '0.1', safe });
ok('plan with safe: configure tx + sign link', p.d?.step === 'configure' && p.d.tx && p.d.sign_url, p.err || p.d.verdict + ' ' + (p.d.rules || []).join(','));
ok('owner sends configure', await send(owner, p.d.tx) === 'success');
await send(owner, { to: safe, value: parseEther('1') });
let g = await t('get_allowance', { chain: CK, safe });
const row = g.d?.delegates?.[0]?.allowances?.[0];
ok('get_allowance: module on, agent not owner, 0.1 left', g.d?.module_enabled && g.d.owners.length === 1 && !g.d.delegates[0].is_owner && row?.left === '0.1', JSON.stringify(row));
let s = await t('allowance_transfer', { chain: CK, safe, agent: agent.address, to: dest, amount: '0.06' });
ok('transfer 0.06 within limit -> tx', s.d?.verdict !== 'block' && s.d.tx, s.err || s.d.verdict + ' ' + s.d.reason);
ok('agent sends it, module accepts', s.d?.tx && await send(agent, s.d.tx) === 'success');
s = await t('allowance_transfer', { chain: CK, safe, agent: agent.address, to: dest, amount: '0.05' });
ok('transfer 0.05 over limit -> block, no tx', s.d?.verdict === 'block' && !s.d.tx && s.d.rules.some(r => r.id === 'allowance_exceeded'), s.d?.reason);
// even if the agent ignores the gateway, the module refuses
const raw = encodeFunctionData({ abi: parseAbi(['function executeAllowanceTransfer(address,address,address,uint96,address,uint96,address,bytes)']), functionName: 'executeAllowanceTransfer', args: [safe, '0x0000000000000000000000000000000000000000', dest, parseEther('0.05'), '0x0000000000000000000000000000000000000000', 0n, agent.address, '0x'] });
let rev = false; try { await pub.call({ account: agent.address, to: '0xAA46724893dedD72658219405185Fb0Fc91e091C', data: raw }); } catch { rev = true; }
ok('module rejects over-limit even sent directly', rev);
rev = false; try { await pub.call({ account: agent.address, to: safe, data: encodeFunctionData({ abi: parseAbi(['function enableModule(address)']), functionName: 'enableModule', args: [agent.address] }) }); } catch { rev = true; }
ok('agent cannot call the Safe directly', rev);
s = await t('allowance_transfer', { chain: CK, safe, agent: stranger.address, to: dest, amount: '0.01' });
ok('non-delegate -> block', s.d?.verdict === 'block' && !s.d.tx, s.d?.reason);
ok('dest received exactly 0.06', formatEther(await pub.getBalance({ address: dest })) === '0.06');
// token allowance on the same Safe
await test.request({ method: 'anvil_dealERC20', params: [safe, TOKEN, '0x' + parseEther('500').toString(16)] });
p = await t('agent_wallet_plan', { chain: CK, owner: owner.address, agent: agent.address, limit: '100', token: TOKEN, safe });
ok('token plan on configured Safe (module already on)', p.d?.module_enabled === true && p.d.tx.steps === 2, p.err);
ok('owner sends token configure', await send(owner, p.d.tx) === 'success');
s = await t('allowance_transfer', { chain: CK, safe, agent: agent.address, to: dest, amount: '40', token: TOKEN });
ok('token transfer 40 within 100', s.d?.verdict !== 'block' && s.d.tx && await send(agent, s.d.tx) === 'success', s.d?.reason);
s = await t('allowance_transfer', { chain: CK, safe, agent: agent.address, to: dest, amount: '61', token: TOKEN });
ok('token transfer 61 over remaining 60 -> block', s.d?.verdict === 'block', s.d?.reason);
p = await t('agent_wallet_plan', { chain: CK, owner: owner.address, agent: owner.address, limit: '1' });
ok('owner = agent rejected', !!p.err, p.err);
// owner edits the native allowance: 0.1 -> 0.5 per 24h, replaces the old one
p = await t('agent_wallet_plan', { chain: CK, owner: owner.address, agent: agent.address, limit: '0.5', reset_hours: 24, safe });
ok('edit plan on configured Safe', p.d?.step === 'configure' && p.d.tx, p.err);
ok('owner sends edit', await send(owner, p.d.tx) === 'success');
g = await t('get_allowance', { chain: CK, safe, agent: agent.address });
const nat = g.d?.delegates?.[0]?.allowances?.find(x => x.token === 'native');
ok('allowance now 0.5', nat?.limit === '0.5', JSON.stringify(nat));
// owner revokes the agent
p = await t('agent_wallet_plan', { chain: CK, owner: owner.address, agent: agent.address, safe, revoke: true });
ok('revoke plan', p.d?.step === 'revoke' && p.d.tx, p.err);
ok('owner sends revoke', await send(owner, p.d.tx) === 'success');
s = await t('allowance_transfer', { chain: CK, safe, agent: agent.address, to: dest, amount: '0.01' });
ok('after revoke agent transfer -> block', s.d?.verdict === 'block' && !s.d.tx, s.d?.reason || s.err);
console.log(`\n${pass} passed, ${fail} failed`); if (fail) process.exit(1);
