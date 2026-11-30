// Agent wallets with on-chain limits: the user is the only Safe owner, the agent key is a delegate of the
// canonical Safe AllowanceModule with a per-token allowance that resets on a timer. The module enforces it.
import { encodeFunctionData, encodePacked, concat, parseAbi, decodeFunctionResult } from 'viem';
import { getChain, SAFE, UserError } from './chains.js';
import { rpc, rpcBatch, hexToBig, needAddress } from './rpc.js';
import { parseUnits, fmtUnits } from './util.js';
import { tokenMeta } from './meta.js';

const ZERO = '0x0000000000000000000000000000000000000000';
const SAFE_ABI = parseAbi([
  'function setup(address[] owners, uint256 threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)',
  'function createProxyWithNonce(address singleton, bytes initializer, uint256 saltNonce) returns (address)',
  'function enableModule(address module)',
  'function disableModule(address prevModule, address module)',
  'function isModuleEnabled(address module) view returns (bool)',
  'function getOwners() view returns (address[])',
  'function getThreshold() view returns (uint256)',
  'function multiSend(bytes transactions)',
  'function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool)',
]);
export const AM_ABI = parseAbi([
  'function addDelegate(address delegate)',
  'function removeDelegate(address delegate, bool removeAllowances)',
  'function setAllowance(address delegate, address token, uint96 allowanceAmount, uint16 resetTimeMin, uint32 resetBaseMin)',
  'function executeAllowanceTransfer(address safe, address token, address to, uint96 amount, address paymentToken, uint96 payment, address delegate, bytes signature)',
  'function getTokenAllowance(address safe, address delegate, address token) view returns (uint256[5])',
  'function getDelegates(address safe, uint48 start, uint8 pageSize) view returns (address[] results, uint48 next)',
  'function getTokens(address safe, address delegate) view returns (address[])',
]);
const call = (chain, to, data, from) => rpc(chain, 'eth_call', [from ? { from, to, data } : { to, data }, 'latest']);
const dec = (fn, data, abi = AM_ABI) => decodeFunctionResult({ abi, functionName: fn, data });
const MAX96 = (1n << 96n) - 1n;

async function tokenInfo(chain, token) {
  if (!token || token === 'native' || token === ZERO) return { address: ZERO, symbol: chain.native, decimals: 18 };
  const t = needAddress(token, 'token');
  const m = await tokenMeta(chain, t);
  if (!m.is_erc20) throw new UserError('token is not an ERC-20 on ' + chain.name);
  return { address: t, symbol: m.symbol || 'token', decimals: Number(m.decimals) };
}

function prevalidated(owner) { return concat(['0x' + owner.slice(2).toLowerCase().padStart(64, '0'), '0x' + '0'.repeat(64), '0x01']); }
function pack(txs) { return concat(txs.map(t => encodePacked(['uint8', 'address', 'uint256', 'uint256', 'bytes'], [0, t.to, 0n, BigInt((t.data.length - 2) / 2), t.data]))); }

// the owner's one transaction that turns the limit on: enable the module, add the agent, set its allowance
export function configureTx(safe, owner, agent, allowances, enable = true) {
  const M = SAFE.allowanceModule;
  const txs = [];
  if (enable) txs.push({ to: safe, data: encodeFunctionData({ abi: SAFE_ABI, functionName: 'enableModule', args: [M] }) });
  txs.push({ to: M, data: encodeFunctionData({ abi: AM_ABI, functionName: 'addDelegate', args: [agent] }) });
  for (const a of allowances) txs.push({ to: M, data: encodeFunctionData({ abi: AM_ABI, functionName: 'setAllowance', args: [agent, a.token, a.amount, a.resetMin, 0] }) });
  const data = encodeFunctionData({ abi: SAFE_ABI, functionName: 'execTransaction', args: [SAFE.multiSendCallOnly, 0n, encodeFunctionData({ abi: SAFE_ABI, functionName: 'multiSend', args: [pack(txs)] }), 1, 0n, 0n, 0n, ZERO, ZERO, prevalidated(owner)] });
  return { from: owner, to: safe, value: '0x0', data, steps: txs.length };
}

// the owner's transaction that removes the agent and all its allowances
export function revokeTx(safe, owner, agent) {
  const inner = encodeFunctionData({ abi: AM_ABI, functionName: 'removeDelegate', args: [agent, true] });
  const data = encodeFunctionData({ abi: SAFE_ABI, functionName: 'execTransaction', args: [SAFE.allowanceModule, 0n, inner, 0, 0n, 0n, 0n, ZERO, ZERO, prevalidated(owner)] });
  return { from: owner, to: safe, value: '0x0', data, steps: 1 };
}

export async function safeState(chain, safe) {
  const r = await rpcBatch(chain, [
    ['eth_getCode', [safe, 'latest']],
    ['eth_call', [{ to: safe, data: encodeFunctionData({ abi: SAFE_ABI, functionName: 'getOwners' }) }, 'latest']],
    ['eth_call', [{ to: safe, data: encodeFunctionData({ abi: SAFE_ABI, functionName: 'getThreshold' }) }, 'latest']],
    ['eth_call', [{ to: safe, data: encodeFunctionData({ abi: SAFE_ABI, functionName: 'isModuleEnabled', args: [SAFE.allowanceModule] }) }, 'latest']],
  ]);
  if (!r[0].result || r[0].result === '0x') return { deployed: false };
  if (!r[1].result || r[1].result === '0x') return { deployed: true, is_safe: false };
  return { deployed: true, is_safe: true, owners: dec('getOwners', r[1].result, SAFE_ABI).map(a => a.toLowerCase()), threshold: Number(hexToBig(r[2].result)), module_enabled: r[3].result && r[3].result !== '0x' ? hexToBig(r[3].result) === 1n : false };
}

function parseResetHours(h) {
  const v = h === undefined || h === null || h === '' ? 24 : Number(h);
  if (!(v >= 0 && v <= 24 * 365)) throw new UserError('reset_hours must be between 0 (one-time) and 8760');
  return Math.round(v * 60);
}

// plan: create a Safe owned only by the user (if needed) and the configure transaction
export async function agentWalletPlan(env, origin, a, prepare, source = 'api') {
  const chain = getChain(a.chain);
  const owner = needAddress(a.owner, 'owner'); const agent = needAddress(a.agent, 'agent');
  if (owner === agent) throw new UserError('owner and agent must be different addresses');
  if (a.revoke === true || a.revoke === 'true') {
    if (!a.safe) throw new UserError('revoke needs safe');
    const safe = needAddress(a.safe, 'safe');
    const st = await safeState(chain, safe);
    if (!st.deployed || !st.is_safe) throw new UserError('no Safe at this address on ' + chain.name);
    if (!st.owners.includes(owner)) throw new UserError('owner is not an owner of this Safe');
    if (st.threshold !== 1) throw new UserError('this flow needs a Safe with threshold 1. For more signers, remove the delegate from the Safe app.');
    if (!st.module_enabled) throw new UserError('the AllowanceModule is not enabled on this Safe, so no agent can spend');
    const tx = revokeTx(safe, owner, agent);
    const prep = await prepare(env, origin, { chain: chain.key, from: owner, to: tx.to, data: tx.data, value: '0' }, source);
    return { chain: chain.key, module: SAFE.allowanceModule, owner, agent, safe, step: 'revoke', tx, sign_url: prep.sign_url, verdict: prep.verdict, rules: (prep.rules || []).map(r => r.id), reason: prep.reason, record: prep.record, why: 'Removes the agent from the AllowanceModule with all its allowances. After it confirms the agent cannot move anything.', next: ['Owner signs this one transaction in their own wallet.'] };
  }
  const t = await tokenInfo(chain, a.token);
  if (a.limit === undefined || a.limit === null || a.limit === '') throw new UserError('limit is required, for example "0.5"');
  const amount = parseUnits(String(a.limit), t.decimals);
  if (amount <= 0n || amount > MAX96) throw new UserError('limit is out of range');
  const resetMin = parseResetHours(a.reset_hours);
  if (resetMin > 65535) throw new UserError('reset_hours is too large for the module (max about 45 days)');
  const allowance = { token: t.address, amount, resetMin };
  const base = { chain: chain.key, module: SAFE.allowanceModule, multisend: SAFE.multiSendCallOnly, owner, agent, owners_after: [owner], threshold: 1, limit: { token: t.address === ZERO ? 'native' : t.address, symbol: t.symbol, amount: String(a.limit), reset_hours: resetMin / 60 } };
  const why = 'The agent is not a Safe owner. It can only move funds through the AllowanceModule, up to the limit, and only as plain transfers. Anything else needs your signature.';
  if (a.safe) {
    const safe = needAddress(a.safe, 'safe');
    const st = await safeState(chain, safe);
    if (!st.deployed || !st.is_safe) throw new UserError('no Safe at this address on ' + chain.name + ' yet');
    if (!st.owners.includes(owner)) throw new UserError('owner is not an owner of this Safe');
    if (st.owners.includes(agent)) throw new UserError('the agent is a Safe owner, so it could bypass any limit. Remove it as owner first.');
    if (st.threshold !== 1) throw new UserError('this flow needs a Safe with threshold 1. For more signers, run the same batch from the Safe app.');
    const tx = configureTx(safe, owner, agent, [allowance], !st.module_enabled);
    const prep = await prepare(env, origin, { chain: chain.key, from: owner, to: tx.to, data: tx.data, value: '0' }, source);
    return { ...base, safe, step: 'configure', module_enabled: st.module_enabled, tx, sign_url: prep.sign_url, verdict: prep.verdict, rules: (prep.rules || []).map(r => r.id), reason: prep.reason, record: prep.record, why, next: ['Owner signs this one transaction in their own wallet. If the agent already had an allowance for this token, it is replaced by the new amount and period.', 'The agent then spends with allowance_transfer, within the limit.'] };
  }
  const salt = a.salt_nonce !== undefined ? BigInt(a.salt_nonce) : BigInt(Date.now());
  const singleton = chain.id === 1 ? SAFE.singleton : SAFE.singletonL2;
  const initializer = encodeFunctionData({ abi: SAFE_ABI, functionName: 'setup', args: [[owner], 1n, ZERO, '0x', SAFE.fallbackHandler, ZERO, 0n, ZERO] });
  const data = encodeFunctionData({ abi: SAFE_ABI, functionName: 'createProxyWithNonce', args: [singleton, initializer, salt] });
  let predicted = null;
  try { const res = await call(chain, SAFE.factory, data, owner); predicted = '0x' + res.slice(-40); } catch { }
  if (!predicted) throw new UserError('could not predict the Safe address on ' + chain.name);
  const prep = await prepare(env, origin, { chain: chain.key, from: owner, to: SAFE.factory, data, value: '0' }, source);
  return {
    ...base, step: 'create', safe_version: SAFE.version, factory: SAFE.factory, singleton, salt_nonce: salt.toString(), predicted_safe: predicted,
    create: { tx: { from: owner, to: SAFE.factory, value: '0x0', data }, sign_url: prep.sign_url, verdict: prep.verdict, record: prep.record },
    configure: { tx: configureTx(predicted, owner, agent, [allowance], true), note: 'Send after the Safe exists. Or call agent_wallet_plan again with safe to get a signing link for it.' },
    why,
    next: ['Owner signs the creation in their own wallet.', 'Owner signs the configure transaction (one more signature) to turn the limit on.', 'Fund the Safe.', 'The agent spends with allowance_transfer.'],
  };
}

export async function allowanceInfo(chain, safe, agent, token) {
  safe = needAddress(safe, 'safe');
  const st = await safeState(chain, safe);
  if (!st.deployed || !st.is_safe) return { chain: chain.key, safe, deployed: !!st.deployed, is_safe: false };
  const out = { chain: chain.key, safe, owners: st.owners, threshold: st.threshold, module: SAFE.allowanceModule, module_enabled: st.module_enabled, explorer: chain.explorer + '/address/' + safe, delegates: [] };
  if (!st.module_enabled) { out.note = 'The AllowanceModule is not enabled on this Safe, so no agent can spend from it without an owner signature.'; return out; }
  let delegates = [];
  if (agent) delegates = [needAddress(agent, 'agent')];
  else { try { delegates = dec('getDelegates', await call(chain, SAFE.allowanceModule, encodeFunctionData({ abi: AM_ABI, functionName: 'getDelegates', args: [safe, 0, 20] })))[0].map(x => x.toLowerCase()); } catch { } }
  const now = Math.floor(Date.now() / 60000);
  for (const d of delegates.slice(0, 10)) {
    let tokens = [];
    try { tokens = dec('getTokens', await call(chain, SAFE.allowanceModule, encodeFunctionData({ abi: AM_ABI, functionName: 'getTokens', args: [safe, d] }))).map(x => x.toLowerCase()); } catch { }
    if (token) { const t = await tokenInfo(chain, token); tokens = [t.address]; }
    const rows = [];
    for (const tk of tokens.slice(0, 10)) {
      const t = await tokenInfo(chain, tk).catch(() => ({ address: tk, symbol: '?', decimals: 18 }));
      const r = dec('getTokenAllowance', await call(chain, SAFE.allowanceModule, encodeFunctionData({ abi: AM_ABI, functionName: 'getTokenAllowance', args: [safe, d, tk] })));
      const [amount, spentRaw, resetMin, lastReset, nonce] = r.map(BigInt);
      const resets = resetMin > 0n && BigInt(now) >= lastReset + resetMin;
      const spent = resets ? 0n : spentRaw;
      rows.push({ token: tk === ZERO ? 'native' : tk, symbol: t.symbol, limit: fmtUnits(amount, t.decimals), spent: fmtUnits(spent, t.decimals), left: fmtUnits(amount > spent ? amount - spent : 0n, t.decimals), left_raw: (amount > spent ? amount - spent : 0n).toString(), reset_hours: Number(resetMin) / 60, next_reset: resetMin > 0n ? Number((resets ? BigInt(now) : lastReset) + resetMin) * 60 : null, nonce: Number(nonce) });
    }
    out.delegates.push({ agent: d, is_owner: st.owners.includes(d), allowances: rows });
  }
  return out;
}

// the transaction the agent sends from its own key; the module checks the allowance on chain
export async function allowanceTransfer(env, a, checkAndRecord, source = 'api') {
  const chain = getChain(a.chain);
  const safe = needAddress(a.safe, 'safe'); const agent = needAddress(a.agent, 'agent'); const to = needAddress(a.to, 'to');
  const t = await tokenInfo(chain, a.token);
  const amount = parseUnits(String(a.amount ?? ''), t.decimals);
  if (amount <= 0n || amount > MAX96) throw new UserError('amount is out of range');
  const info = await allowanceInfo(chain, safe, agent, t.address === ZERO ? 'native' : t.address);
  const rules = [];
  const row = info.delegates?.[0]?.allowances?.[0];
  if (!info.is_safe && info.is_safe !== undefined) throw new UserError('no Safe at this address on ' + chain.name);
  if (!info.module_enabled) rules.push({ id: 'module_not_enabled', message: 'The AllowanceModule is not enabled on this Safe. The owner runs agent_wallet_plan first.' });
  else if (info.delegates[0].is_owner) rules.push({ id: 'agent_is_owner', message: 'The agent is a Safe owner, so limits do not bind it. The owner should remove it as owner.' });
  else if (!row || row.limit === '0') rules.push({ id: 'allowance_missing', message: `The agent has no ${t.symbol} allowance on this Safe.` });
  else if (BigInt(row.left_raw) < amount) rules.push({ id: 'allowance_exceeded', message: `Over the limit: ${row.left} ${t.symbol} left of ${row.limit}${row.reset_hours ? ' until the next reset' : ''}. The module would reject it.` });
  const data = encodeFunctionData({ abi: AM_ABI, functionName: 'executeAllowanceTransfer', args: [safe, t.address, to, amount, ZERO, 0n, agent, '0x'] });
  const tx = { from: agent, to: SAFE.allowanceModule, value: 0n, data };
  let sim = null;
  try { await call(chain, SAFE.allowanceModule, data, agent); sim = { ok: true }; } catch (e) { sim = { ok: false, error: e.message }; if (!rules.length) rules.push({ id: 'allowance_exceeded', message: 'The module rejects this transfer: ' + e.message }); }
  const r = await checkAndRecord(env, chain, tx, { kind: 'allowance_transfer', source, opts: { extraRules: rules } });
  return {
    verdict: r.verdict, reason: r.reason, explanation: `Agent ${agent.slice(0, 8)}… sends ${a.amount} ${t.symbol} from Safe ${safe.slice(0, 8)}… to ${to.slice(0, 8)}… through the AllowanceModule.`,
    rules: r.rules, allowance: row || null, module_check: sim, record: r.record,
    tx: r.verdict === 'block' ? null : { chainId: chain.id, chain: chain.key, from: agent, to: SAFE.allowanceModule, value: '0x0', data },
    next: r.verdict === 'block' ? 'Nothing to send. Over the limit only the owner can move funds.' : 'The agent signs and sends tx with its own key (it pays gas). The module checks the allowance again on chain. Onrecord never sees the key.',
  };
}
