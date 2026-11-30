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
  const r = await checkAndRecord(env, chain, tx, { kind: 'prepare_tx', source });
  const out = { verdict: r.verdict, reason: r.reason, explanation: r.explanation, rules: r.rules, simulation: brief(r.simulation), record: r.record, tx: txOut(chain, tx) };
  if (r.verdict === 'block') { out.sign_url = null; out.note = 'Blocked transactions get no signing link.'; return out; }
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

export async function newNonce(env, ttl = 900) {
  const n = randId(16); const exp = Math.floor(Date.now() / 1000) + ttl;
  await env.DB.prepare('INSERT INTO nonces (n,exp) VALUES (?,?)').bind(n, exp).run();
  return { nonce: n, expires: exp };
}
async function useNonce(env, n) {
  const r = await env.DB.prepare('UPDATE nonces SET used = 1 WHERE n = ? AND used = 0 AND exp > ? RETURNING n').bind(String(n), Math.floor(Date.now() / 1000)).first();
  if (!r) throw new UserError('nonce is unknown, used or expired. Get a new one from /api/v1/nonce');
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
  if (!env.TOKEN_ADDRESS || !isAddress(env.TOKEN_ADDRESS) || !(Number(env.TIER_MIN) > 0)) return { status: 'signature_ok', active: false, tier: 'free', reason: 'Holder tier opens after the token is live. Free tier stays as it is.' };
  const base = getChain(env.TOKEN_CHAIN || 'elysium');
  const chain = env.TOKEN_RPC ? { ...base, rpcs: env.TOKEN_RPC.split(',').map(s => s.trim()) } : base;
  const dec = Number(env.TOKEN_DECIMALS || 18);
  const bal = hexToBig(await rpc(chain, 'eth_call', [{ to: env.TOKEN_ADDRESS, data: '0x70a08231' + address.slice(2).padStart(64, '0') }, 'latest']));
  const min = parseUnits(env.TIER_MIN || '0', dec);
  const holder = min > 0n && bal >= min;
  const exp = Math.floor(Date.now() / 1000) + 86400;
  const pass = holder ? `${address}.${exp}.${(await hmac(env.SIGN_SECRET, 'tier|' + address + '|' + exp)).slice(0, 26)}` : null;
  return { status: 'signature_ok', active: true, tier: holder ? 'holder' : 'free', balance: fmtUnits(bal, dec), threshold: env.TIER_MIN || null, pass, pass_header: 'x-onrecord-tier' };
}
export async function tierFromHeader(env, h) {
  const m = /^(0x[0-9a-f]{40})\.(\d{10})\.([A-Za-z0-9_-]{26})$/.exec(h || '');
  if (!m || Number(m[2]) < Date.now() / 1000) return false;
  return safeEq(m[3], (await hmac(env.SIGN_SECRET, 'tier|' + m[1] + '|' + m[2])).slice(0, 26));
}
