// end-to-end agent wallet with on-chain limits against a local build whose Elysium RPC points at an anvil fork
// node test/allowance.mjs http://localhost:8788 http://127.0.0.1:8548   (fork only: test keys are generated here)
import { createPublicClient, createTestClient, createWalletClient, http, parseEther, encodeFunctionData, parseAbi, formatEther } from 'viem';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
const B = (process.argv[2] || 'http://localhost:8788').replace(/\/$/, ''), RPC = process.argv[3] || 'http://127.0.0.1:8548';
const chain = { id: 99901, name: 'fork', nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const pub = createPublicClient({ chain, transport: http(RPC) }), test = createTestClient({ chain, mode: 'anvil', transport: http(RPC) });
let pass = 0, fail = 0; const ok = (n, c, i = '') => { c ? pass++ : fail++; console.log(c ? 'PASS' : 'FAIL', n, i); };
const t = async (name, args) => { const r = await fetch(B + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }); const j = await r.json(); return { err: j.result?.isError ? j.result.content[0].text : null, d: j.result?.structuredContent }; };
const owner = privateKeyToAccount(generatePrivateKey()), agent = privateKeyToAccount(generatePrivateKey()), stranger = privateKeyToAccount(generatePrivateKey()), dest = privateKeyToAccount(generatePrivateKey()).address;
for (const a of [owner, agent, stranger]) await test.setBalance({ address: a.address, value: parseEther('5') });
const send = async (acct, tx) => { const w = createWalletClient({ account: acct, chain, transport: http(RPC) }); const h = await w.sendTransaction({ to: tx.to, data: tx.data, value: BigInt(tx.value || 0) }); return (await pub.waitForTransactionReceipt({ hash: h })).status; };
const TOKEN = '0x392bc408d01e6186c195ac630758bfabcd9133b6';

let p = await t('agent_wallet_plan', { chain: 'elysium', owner: owner.address, agent: agent.address, limit: '0.1', reset_hours: 24 });
ok('plan: create step, owner only', p.d?.step === 'create' && p.d.owners_after.length === 1 && p.d.create.sign_url, p.err || p.d.predicted_safe);
const safe = p.d.predicted_safe;
ok('owner creates Safe', await send(owner, p.d.create.tx) === 'success');
p = await t('agent_wallet_plan', { chain: 'elysium', owner: owner.address, agent: agent.address, limit: '0.1', safe });
ok('plan with safe: configure tx + sign link', p.d?.step === 'configure' && p.d.tx && p.d.sign_url, p.err || p.d.verdict + ' ' + (p.d.rules || []).join(','));
ok('owner sends configure', await send(owner, p.d.tx) === 'success');
await send(owner, { to: safe, value: parseEther('1') });
let g = await t('get_allowance', { chain: 'elysium', safe });
const row = g.d?.delegates?.[0]?.allowances?.[0];
ok('get_allowance: module on, agent not owner, 0.1 left', g.d?.module_enabled && g.d.owners.length === 1 && !g.d.delegates[0].is_owner && row?.left === '0.1', JSON.stringify(row));
let s = await t('allowance_transfer', { chain: 'elysium', safe, agent: agent.address, to: dest, amount: '0.06' });
ok('transfer 0.06 within limit -> tx', s.d?.verdict !== 'block' && s.d.tx, s.err || s.d.verdict + ' ' + s.d.reason);
ok('agent sends it, module accepts', s.d?.tx && await send(agent, s.d.tx) === 'success');
s = await t('allowance_transfer', { chain: 'elysium', safe, agent: agent.address, to: dest, amount: '0.05' });
ok('transfer 0.05 over limit -> block, no tx', s.d?.verdict === 'block' && !s.d.tx && s.d.rules.some(r => r.id === 'allowance_exceeded'), s.d?.reason);
// even if the agent ignores the gateway, the module refuses
const raw = encodeFunctionData({ abi: parseAbi(['function executeAllowanceTransfer(address,address,address,uint96,address,uint96,address,bytes)']), functionName: 'executeAllowanceTransfer', args: [safe, '0x0000000000000000000000000000000000000000', dest, parseEther('0.05'), '0x0000000000000000000000000000000000000000', 0n, agent.address, '0x'] });
let rev = false; try { await pub.call({ account: agent.address, to: '0xAA46724893dedD72658219405185Fb0Fc91e091C', data: raw }); } catch { rev = true; }
ok('module rejects over-limit even sent directly', rev);
rev = false; try { await pub.call({ account: agent.address, to: safe, data: encodeFunctionData({ abi: parseAbi(['function enableModule(address)']), functionName: 'enableModule', args: [agent.address] }) }); } catch { rev = true; }
ok('agent cannot call the Safe directly', rev);
s = await t('allowance_transfer', { chain: 'elysium', safe, agent: stranger.address, to: dest, amount: '0.01' });
ok('non-delegate -> block', s.d?.verdict === 'block' && !s.d.tx, s.d?.reason);
ok('dest received exactly 0.06', formatEther(await pub.getBalance({ address: dest })) === '0.06');
// token allowance on the same Safe
await test.impersonateAccount({ address: '0xa6a35c98e06378e754426b6e2ab57cd7a129934a' }); await test.setBalance({ address: '0xa6a35c98e06378e754426b6e2ab57cd7a129934a', value: parseEther('1') });
const wh = createWalletClient({ account: '0xa6a35c98e06378e754426b6e2ab57cd7a129934a', chain, transport: http(RPC) });
await pub.waitForTransactionReceipt({ hash: await wh.sendTransaction({ to: TOKEN, data: encodeFunctionData({ abi: parseAbi(['function transfer(address,uint256)']), functionName: 'transfer', args: [safe, parseEther('500')] }) }) });
p = await t('agent_wallet_plan', { chain: 'elysium', owner: owner.address, agent: agent.address, limit: '100', token: TOKEN, safe });
ok('token plan on configured Safe (module already on)', p.d?.module_enabled === true && p.d.tx.steps === 2, p.err);
ok('owner sends token configure', await send(owner, p.d.tx) === 'success');
s = await t('allowance_transfer', { chain: 'elysium', safe, agent: agent.address, to: dest, amount: '40', token: TOKEN });
ok('token transfer 40 within 100', s.d?.verdict !== 'block' && s.d.tx && await send(agent, s.d.tx) === 'success', s.d?.reason);
s = await t('allowance_transfer', { chain: 'elysium', safe, agent: agent.address, to: dest, amount: '61', token: TOKEN });
ok('token transfer 61 over remaining 60 -> block', s.d?.verdict === 'block', s.d?.reason);
p = await t('agent_wallet_plan', { chain: 'elysium', owner: owner.address, agent: owner.address, limit: '1' });
ok('owner = agent rejected', !!p.err, p.err);
console.log(`\n${pass} passed, ${fail} failed`); if (fail) process.exit(1);
