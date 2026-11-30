import { encodeFunctionData, parseAbi, recoverMessageAddress, decodeAbiParameters } from 'viem';
import { getChain, CHAINS, SAFE, UserError } from './chains.js';
import { rpc, rpcBatch, hexToBig, toHex, needAddress, needHex, isAddress } from './rpc.js';
import { parseUnits, fmtUnits, hmac, randId, safeEq } from './util.js';
import { riskCheck } from './risk.js';
import { tokenMeta } from './meta.js';
import { addRecord, payloadHash, getRecord } from './db.js';

const SAFE_ABI = parseAbi([
  'function setup(address[] owners, uint256 threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)',
  'function createProxyWithNonce(address singleton, bytes initializer, uint256 saltNonce) returns (address)',
  'function getTransactionHash(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, uint256 nonce) view returns (bytes32)',
]);
const ERC20_T = parseAbi(['function transfer(address to, uint256 amount)', 'function approve(address spender, uint256 amount)']);
const SIGN_TTL = 30 * 60;
const ZERO = '0x0000000000000000000000000000000000000000';

// ---- build a tx from friendly args
export async function buildTx(a) {
  const chain = getChain(a.chain);
  const tx = {};
  if (a.from) tx.from = needAddress(a.from, 'from');
  if (a.token) {
    const token = needAddress(a.token, 'token');
    const to = needAddress(a.to, 'to');
    const m = await tokenMeta(chain, token);
    if (!m.is_erc20) throw new UserError('token is not an ERC-20 on ' + chain.name);
    const amt = parseUnits(a.amount, m.decimals);
    tx.to = token; tx.value = 0n;
    tx.data = a.action === 'approve' ? encodeFunctionData({ abi: ERC20_T, functionName: 'approve', args: [to, amt] }) : encodeFunctionData({ abi: ERC20_T, functionName: 'transfer', args: [to, amt] });
  } else {
    if (a.to !== undefined && a.to !== null && a.to !== '') tx.to = needAddress(a.to, 'to');
    tx.data = needHex(a.data, 'data');
    if (a.value_wei !== undefined) { try { tx.value = BigInt(a.value_wei); } catch { throw new UserError('value_wei must be an integer'); } }
    else tx.value = a.value ? parseUnits(String(a.value), 18) : 0n;
    if (!tx.to && tx.data === '0x') throw new UserError('to is required');
  }
  if (tx.value < 0n) throw new UserError('value must be positive');
  return { chain, tx };
}

export function txOut(chain, tx) {
  return { chainId: chain.id, chain: chain.key, from: tx.from || null, to: tx.to || null, value: toHex(tx.value || 0n), value_native: fmtUnits(BigInt(tx.value || 0), 18) + ' ' + chain.native, data: tx.data || '0x' };
}

// ---- risk check + record
export async function checkAndRecord(env, chain, tx, { kind = 'risk_check', source = 'api', opts = {} } = {}) {
  const r = await riskCheck(chain, tx, opts);
  const rec = await addRecord(env, { chain, kind, tx, verdict: r.verdict, rules: r.rules.map(x => x.id), summary: r.explanation, source });
  return { ...r, record: { id: rec.id, hash: rec.hash, url: '/record/' + rec.id } };
}

// ---- signing links
async function mac(env, id, exp, chainId, ph) { return (await hmac(env.SIGN_SECRET, `${id}|${exp}|${chainId}|${ph}`)).slice(0, 26); }

export async function prepare(env, origin, a, source = 'api') {
  const { chain, tx } = await buildTx(a);
  let policyRules = null, safeCtx = null;
  if (a.safe) {
    const safe = needAddress(a.safe, 'safe');
    const r = await policyCheck(env, chain, safe, tx);
    policyRules = r.rules; safeCtx = { safe, policy: r.policy };
    tx.from = safe; // the Safe executes the call
  }
  const r = await checkAndRecord(env, chain, tx, { kind: a.safe ? 'prepare_safe_tx' : 'prepare_tx', source, opts: { policyRules } });
  const out = { verdict: r.verdict, reason: r.reason, explanation: r.explanation, rules: r.rules, simulation: brief(r.simulation), record: r.record, tx: txOut(chain, tx) };
  if (r.verdict === 'block') { out.sign_url = null; out.note = 'Blocked transactions get no signing link.'; return out; }
  if (safeCtx) {
    const nonceHex = await rpc(chain, 'eth_call', [{ to: safeCtx.safe, data: '0xaffed0e0' }, 'latest']);
    const nonce = hexToBig(nonceHex);
    const data = encodeFunctionData({ abi: SAFE_ABI, functionName: 'getTransactionHash', args: [tx.to, BigInt(tx.value || 0), tx.data || '0x', 0, 0n, 0n, 0n, ZERO, ZERO, nonce] });
    const h = await rpc(chain, 'eth_call', [{ to: safeCtx.safe, data }, 'latest']);
    out.safe_tx = { safe: safeCtx.safe, to: tx.to, value: toHex(tx.value || 0n), data: tx.data || '0x', operation: 0, safeTxGas: '0', baseGas: '0', gasPrice: '0', gasToken: ZERO, refundReceiver: ZERO, nonce: nonce.toString(), safe_tx_hash: h };
    out.next = 'The agent signs safe_tx_hash with its own key and calls execTransaction on the Safe. Onrecord never sees the key.';
    await env.DB.prepare('INSERT INTO spends (safe,chain,ts,value,record_id) VALUES (?,?,?,?,?)').bind(safeCtx.safe, chain.key, Math.floor(Date.now() / 1000), String(BigInt(tx.value || 0)), r.record.id).run();
    return out;
  }
  const id = r.record.id.slice(2);
  const exp = Math.floor(Date.now() / 1000) + SIGN_TTL;
  const ph = await payloadHash(chain, tx);
  const token = `${id}.${exp}.${await mac(env, id, exp, chain.id, ph)}`;
  await env.DB.prepare('INSERT INTO signs (id,exp,chain,tx,record_id,safe) VALUES (?,?,?,?,?,?)').bind(id, exp, chain.key, JSON.stringify(txOut(chain, tx)), r.record.id, null).run();
  out.sign_url = origin + '/sign/' + token;
  out.expires_at = exp;
  out.note = 'Open the link, review the fresh simulation and sign in your own wallet. The link expires in 30 minutes.';
  return out;
}

export async function loadSign(env, token) {
  const m = /^([a-z0-9]{14})\.(\d{10})\.([A-Za-z0-9_-]{26})$/.exec(String(token || ''));
  if (!m) throw new UserError('invalid signing link');
  const [, id, expS, sig] = m; const exp = Number(expS);
  const row = await env.DB.prepare('SELECT * FROM signs WHERE id = ?').bind(id).first();
  if (!row) throw new UserError('signing link not found');
  const chain = getChain(row.chain);
  const t = JSON.parse(row.tx);
  const tx = { from: t.from || undefined, to: t.to || undefined, value: hexToBig(t.value), data: t.data };
  const ph = await payloadHash(chain, tx);
  if (!safeEq(sig, await mac(env, id, exp, chain.id, ph)) || exp !== row.exp) throw new UserError('signing link signature does not match');
  const expired = exp < Date.now() / 1000;
  const out = { expired, expires_at: exp, record_id: row.record_id, tx: t, chain: { key: chain.key, id: chain.id, name: chain.name, native: chain.native, explorer: chain.explorer } };
  if (expired) return out;
  const r = await riskCheck(chain, tx);
  return { ...out, verdict: r.verdict, reason: r.reason, explanation: r.explanation, rules: r.rules, simulation: brief(r.simulation) };
}

export function brief(s) {
  if (!s) return s;
  const { ok, reverted, revert_reason, gas_estimate, fee_native, fee_symbol, asset_changes, net, trace, block, simulated_from, balance_override, error, incomplete, asset_changes_source } = s;
  return { ok, reverted, revert_reason, gas_estimate, fee_native, fee_symbol, net, asset_changes: (asset_changes || []).slice(0, 20), asset_changes_source, trace, block, simulated_from, balance_override, error, incomplete };
}

export async function submitted(env, recordId, txHash) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash || '')) throw new UserError('tx_hash must be a 32-byte hex hash');
  const rec = await getRecord(env, recordId);
  if (!rec) throw new UserError('record not found');
  const row = await env.DB.prepare('SELECT * FROM signs WHERE record_id = ?').bind(rec.id).first();
  if (!row) throw new UserError('this record has no signing link');
  const chain = getChain(row.chain); const want = JSON.parse(row.tx);
  let tx = null;
  for (let i = 0; i < 4 && !tx; i++) { tx = await rpc(chain, 'eth_getTransactionByHash', [txHash]).catch(() => null); if (!tx) await new Promise(r => setTimeout(r, 1500)); }
  if (!tx) { await env.DB.prepare("UPDATE records SET tx_hash = ?, tx_status = 'pending' WHERE id = ?").bind(txHash.toLowerCase(), rec.id).run(); return { status: 'pending', note: 'Not visible on chain yet. Submit again later.' }; }
  const match = (tx.to || '').toLowerCase() === (want.to || '').toLowerCase() && (tx.input || '0x').toLowerCase() === (want.data || '0x').toLowerCase() && hexToBig(tx.value) === hexToBig(want.value);
  const status = match ? 'matched' : 'mismatch';
  await env.DB.prepare('UPDATE records SET tx_hash = ?, tx_status = ? WHERE id = ?').bind(txHash.toLowerCase(), status, rec.id).run();
  return { status, tx_hash: txHash.toLowerCase(), explorer: chain.explorer + '/tx/' + txHash };
}

// ---- Safe
export async function safeInfo(chain, safe) {
  safe = needAddress(safe, 'safe');
  const r = await rpcBatch(chain, [
    ['eth_getCode', [safe, 'latest']],
    ['eth_call', [{ to: safe, data: '0xa0e67e2b' }, 'latest']],
    ['eth_call', [{ to: safe, data: '0xe75235b8' }, 'latest']],
    ['eth_call', [{ to: safe, data: '0xaffed0e0' }, 'latest']],
    ['eth_call', [{ to: safe, data: '0xffa1ad74' }, 'latest']],
    ['eth_getBalance', [safe, 'latest']],
  ]);
  if (!r[0].result || r[0].result === '0x') return { safe, chain: chain.key, deployed: false };
  if (!r[1].result || r[1].result === '0x') return { safe, chain: chain.key, deployed: true, is_safe: false };
  const owners = decodeAbiParameters([{ type: 'address[]' }], r[1].result)[0].map(a => a.toLowerCase());
  let version = null; try { version = decodeAbiParameters([{ type: 'string' }], r[4].result)[0]; } catch { }
  return { safe, chain: chain.key, deployed: true, is_safe: true, owners, threshold: Number(hexToBig(r[2].result)), nonce: Number(hexToBig(r[3].result)), version, balance: fmtUnits(hexToBig(r[5].result), 18) + ' ' + chain.native, explorer: chain.explorer + '/address/' + safe };
}

export async function agentWalletPlan(env, origin, a, source = 'api') {
  const chain = getChain(a.chain);
  const owner = needAddress(a.owner, 'owner'); const agent = needAddress(a.agent, 'agent');
  if (owner === agent) throw new UserError('owner and agent must be different addresses');
  const salt = a.salt_nonce !== undefined ? BigInt(a.salt_nonce) : BigInt(Date.now());
  const singleton = chain.id === 1 ? SAFE.singleton : SAFE.singletonL2;
  const initializer = encodeFunctionData({ abi: SAFE_ABI, functionName: 'setup', args: [[owner, agent], 1n, ZERO, '0x', SAFE.fallbackHandler, ZERO, 0n, ZERO] });
  const data = encodeFunctionData({ abi: SAFE_ABI, functionName: 'createProxyWithNonce', args: [singleton, initializer, salt] });
  let predicted = null;
  try { const res = await rpc(chain, 'eth_call', [{ from: owner, to: SAFE.factory, data }, 'latest']); predicted = '0x' + res.slice(-40); } catch (e) { }
  const prep = await prepare(env, origin, { chain: chain.key, from: owner, to: SAFE.factory, data, value: '0' }, source);
  return {
    chain: chain.key, safe_version: SAFE.version, factory: SAFE.factory, singleton, fallback_handler: SAFE.fallbackHandler,
    owners: [owner, agent], threshold: 1, salt_nonce: salt.toString(), predicted_safe: predicted,
    verdict: prep.verdict, sign_url: prep.sign_url, record: prep.record, tx: prep.tx,
    next: ['Owner signs the creation link in their own wallet.', 'Fund the Safe.', 'Set a spend policy with set_policy (owner signs a message, no gas).', 'The agent prepares transactions with prepare_tx and the safe parameter; the gateway enforces the caps.'],
    limits_note: 'Caps are enforced by the gateway. The agent key is a 1-of-2 owner, so used directly it could bypass them. Revoke it any time by removing the owner.',
  };
}

// ---- policies (owner signs a plain message, no gas)
export function policyMessage(p) {
  return ['onrecord policy v1', `chain: ${p.chain}`, `safe: ${p.safe}`, `agent: ${p.agent}`, `per_tx: ${p.per_tx}`, `daily: ${p.daily}`, `allow: ${p.allow.length ? p.allow.join(',') : 'any'}`, `expires: ${p.expires}`, `nonce: ${p.nonce}`].join('\n');
}

export async function newNonce(env, ttl = 900) {
  const n = randId(16); const exp = Math.floor(Date.now() / 1000) + ttl;
  await env.DB.prepare('INSERT INTO nonces (n,exp) VALUES (?,?)').bind(n, exp).run();
  return { nonce: n, expires: exp };
}
async function useNonce(env, n) {
  const r = await env.DB.prepare('UPDATE nonces SET used = 1 WHERE n = ? AND used = 0 AND exp > ? RETURNING n').bind(String(n), Math.floor(Date.now() / 1000)).first();
  if (!r) throw new UserError('nonce is unknown, used or expired. Get a new one from /api/v1/nonce');
}

export async function setPolicy(env, a) {
  const chain = getChain(a.chain);
  const p = {
    chain: chain.key, safe: needAddress(a.safe, 'safe'), agent: needAddress(a.agent, 'agent'),
    per_tx: String(a.per_tx ?? ''), daily: String(a.daily ?? ''),
    allow: (Array.isArray(a.allow) ? a.allow : (a.allow ? String(a.allow).split(',') : [])).map(s => s.trim()).filter(Boolean).map(x => needAddress(x, 'allow entry')),
    expires: Number(a.expires || 0), nonce: a.nonce,
  };
  parseUnits(p.per_tx, 18); parseUnits(p.daily, 18);
  if (parseUnits(p.per_tx) > parseUnits(p.daily)) throw new UserError('per_tx cannot be above daily');
  const now = Math.floor(Date.now() / 1000);
  if (!p.expires) p.expires = now + 30 * 86400;
  if (p.expires <= now || p.expires > now + 366 * 86400) throw new UserError('expires must be a unix time within one year');
  if (!a.signature || !a.nonce) {
    const n = p.nonce ? { nonce: p.nonce } : await newNonce(env);
    p.nonce = n.nonce;
    return { status: 'needs_owner_signature', message: policyMessage(p), nonce: p.nonce, expires: p.expires, how: 'The human owner signs this exact message with personal_sign (no gas), then call set_policy again with the same fields plus nonce and signature. The /wallets page does this in the browser.' };
  }
  const message = policyMessage(p);
  let signer;
  try { signer = (await recoverMessageAddress({ message, signature: a.signature })).toLowerCase(); } catch { throw new UserError('signature is not valid for this message'); }
  const info = await safeInfo(chain, p.safe);
  if (!info.is_safe) throw new UserError('safe is not a deployed Safe on ' + chain.name);
  if (!info.owners.includes(signer)) throw new UserError('signer ' + signer + ' is not an owner of this Safe');
  if (signer === p.agent) throw new UserError('the agent cannot set its own policy');
  if (!info.owners.includes(p.agent)) throw new UserError('agent is not an owner of this Safe');
  await useNonce(env, p.nonce);
  await env.DB.prepare('INSERT OR REPLACE INTO policies (safe,chain,owner,agent,per_tx,daily,allow,expires,message,sig,created) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .bind(p.safe, chain.key, signer, p.agent, parseUnits(p.per_tx).toString(), parseUnits(p.daily).toString(), JSON.stringify(p.allow), p.expires, message, a.signature, now).run();
  return { status: 'active', policy: await getPolicy(env, { chain: chain.key, safe: p.safe }) };
}

export async function getPolicy(env, a) {
  const chain = getChain(a.chain); const safe = needAddress(a.safe, 'safe');
  const row = await env.DB.prepare('SELECT * FROM policies WHERE safe = ? AND chain = ?').bind(safe, chain.key).first();
  if (!row) return { chain: chain.key, safe, policy: null };
  const used = await spent24h(env, safe, chain.key);
  return { chain: chain.key, safe, policy: { owner: row.owner, agent: row.agent, per_tx: fmtUnits(BigInt(row.per_tx), 18) + ' ' + chain.native, daily: fmtUnits(BigInt(row.daily), 18) + ' ' + chain.native, allow: JSON.parse(row.allow), expires: row.expires, expired: row.expires < Date.now() / 1000, signed_message: row.message, signature: row.sig }, usage_24h: fmtUnits(used, 18) + ' ' + chain.native, enforced_by: 'gateway' };
}

async function spent24h(env, safe, chain) {
  const { results } = await env.DB.prepare('SELECT value FROM spends WHERE safe = ? AND chain = ? AND ts > ?').bind(safe, chain, Math.floor(Date.now() / 1000) - 86400).all();
  return results.reduce((s, r) => s + BigInt(r.value), 0n);
}

async function policyCheck(env, chain, safe, tx) {
  const row = await env.DB.prepare('SELECT * FROM policies WHERE safe = ? AND chain = ?').bind(safe, chain.key).first();
  if (!row) return { rules: [{ id: 'policy_missing', message: 'This Safe has no active policy on ' + chain.name + '. The owner sets one first.' }] };
  const rules = []; const v = BigInt(tx.value || 0);
  if (row.expires < Date.now() / 1000) rules.push({ id: 'policy_expired', message: 'The policy has expired.' });
  const allow = JSON.parse(row.allow);
  if (allow.length && !allow.includes((tx.to || '').toLowerCase())) rules.push({ id: 'policy_target_not_allowed', message: 'The target is not on the allowed contract list.' });
  if (v > BigInt(row.per_tx)) rules.push({ id: 'policy_tx_cap', message: `Value is above the per-transaction cap of ${fmtUnits(BigInt(row.per_tx), 18)} ${chain.native}.` });
  const used = await spent24h(env, safe, chain.key);
  if (used + v > BigInt(row.daily)) rules.push({ id: 'policy_daily_cap', message: `This would exceed the daily cap (${fmtUnits(used, 18)} of ${fmtUnits(BigInt(row.daily), 18)} ${chain.native} used in 24 h).` });
  return { rules, policy: row };
}

// ---- gasless holder check (inactive until the token address is configured)
export function tierMessage(address, nonce, exp) {
  return ['onrecord holder check', `address: ${address}`, `nonce: ${nonce}`, `expires: ${exp}`, 'This signature costs no gas and approves nothing.'].join('\n');
}
export async function tierCheck(env, a) {
  const address = needAddress(a.address, 'address');
  if (!a.signature) { const n = await newNonce(env, 600); return { status: 'needs_signature', message: tierMessage(address, n.nonce, n.expires), nonce: n.nonce, expires: n.expires }; }
  const message = tierMessage(address, a.nonce, Number(a.expires));
  let signer; try { signer = (await recoverMessageAddress({ message, signature: a.signature })).toLowerCase(); } catch { throw new UserError('bad signature'); }
  if (signer !== address) throw new UserError('signature is from a different address');
  await useNonce(env, a.nonce);
  if (!env.TOKEN_ADDRESS || !isAddress(env.TOKEN_ADDRESS)) return { status: 'signature_ok', active: false, tier: 'free', reason: 'Holder tier opens after the token is live. Free tier stays as it is.' };
  const chain = getChain(env.TOKEN_CHAIN || 'elysium');
  const bal = hexToBig(await rpc(chain, 'eth_call', [{ to: env.TOKEN_ADDRESS, data: '0x70a08231' + address.slice(2).padStart(64, '0') }, 'latest']));
  const min = parseUnits(env.TIER_MIN || '0', 18);
  const holder = min > 0n && bal >= min;
  const exp = Math.floor(Date.now() / 1000) + 86400;
  const pass = holder ? `${address}.${exp}.${(await hmac(env.SIGN_SECRET, 'tier|' + address + '|' + exp)).slice(0, 26)}` : null;
  return { status: 'signature_ok', active: true, tier: holder ? 'holder' : 'free', balance: fmtUnits(bal, 18), threshold: env.TIER_MIN, pass, pass_header: 'x-onrecord-tier' };
}
export async function tierFromHeader(env, h) {
  const m = /^(0x[0-9a-f]{40})\.(\d{10})\.([A-Za-z0-9_-]{26})$/.exec(h || '');
  if (!m || Number(m[2]) < Date.now() / 1000) return false;
  return safeEq(m[3], (await hmac(env.SIGN_SECRET, 'tier|' + m[1] + '|' + m[2])).slice(0, 26));
}
