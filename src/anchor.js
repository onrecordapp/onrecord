import { encodeFunctionData, decodeAbiParameters, keccak256, toBytes, defineChain, createWalletClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { rpc, hexToBig, toHex, isAddress } from './rpc.js';
import { getChain } from './chains.js';
import { metaGet, metaSet, throttle } from './kv.js';
import { finalizeHours, HOUR } from './db.js';

export const ANCHOR_ABI = [
  { type: 'function', name: 'anchor', stateMutability: 'nonpayable', inputs: [{ name: 'hour', type: 'uint64' }, { name: 'digest', type: 'bytes32' }, { name: 'count', type: 'uint32' }, { name: 'root', type: 'bytes32' }], outputs: [] },
  { type: 'function', name: 'lastHour', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint64' }] },
  { type: 'function', name: 'poster', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'owner', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
];
export const ANCHORED_TOPIC = keccak256(toBytes('Anchored(uint64,bytes32,uint32,bytes32)'));
const SEL = { lastHour: '0x' + keccak256(toBytes('lastHour()')).slice(2, 10), poster: '0x' + keccak256(toBytes('poster()')).slice(2, 10), owner: '0x' + keccak256(toBytes('owner()')).slice(2, 10) };

export function anchorConfig(env) {
  const address = env.ANCHOR_ADDRESS && isAddress(env.ANCHOR_ADDRESS) ? env.ANCHOR_ADDRESS.toLowerCase() : null;
  if (!address) return null;
  const base = getChain(env.ANCHOR_CHAIN || 'elysium');
  const chain = env.ANCHOR_RPC ? { ...base, rpcs: env.ANCHOR_RPC.split(',').map(s => s.trim()), id: Number(env.ANCHOR_CHAIN_ID || base.id) } : base;
  const key = env.ANCHOR_KEY && /^0x[0-9a-fA-F]{64}$/.test(env.ANCHOR_KEY) ? env.ANCHOR_KEY : null;
  return { address, chain, key, fromBlock: Number(env.ANCHOR_FROM_BLOCK || 0) };
}

function b32(hex) { return '0x' + hex.replace(/^0x/, '').padStart(64, '0'); }

export function anchorCall(c, d) {
  return { to: c.address, value: '0x0', data: encodeFunctionData({ abi: ANCHOR_ABI, functionName: 'anchor', args: [BigInt(d.hour), b32(d.digest), Number(d.count), b32(d.root)] }) };
}

async function readAddr(c, sel) { const r = await rpc(c.chain, 'eth_call', [{ to: c.address, data: sel }, 'latest']); return r && r.length >= 66 ? '0x' + r.slice(-40) : null; }

// read Anchored events into the digests table and check each against our own digest
export async function syncAnchors(env, c) {
  const head = Number(hexToBig(await rpc(c.chain, 'eth_blockNumber', [])));
  let from = Number(await metaGet(env, 'anchor_cursor') || c.fromBlock || Math.max(0, head - 200000));
  let span = 50000, n = 0;
  while (from <= head && n < 20) {
    const to = Math.min(head, from + span - 1);
    let logs;
    try { logs = await rpc(c.chain, 'eth_getLogs', [{ address: c.address, fromBlock: toHex(from), toBlock: toHex(to), topics: [ANCHORED_TOPIC] }]); }
    catch (e) { if (span > 500) { span = Math.floor(span / 4); continue; } throw e; }
    for (const l of logs) {
      const hour = Number(hexToBig(l.topics[1]));
      const [digest] = decodeAbiParameters([{ type: 'bytes32' }, { type: 'uint32' }, { type: 'bytes32' }], l.data);
      const row = await env.DB.prepare('SELECT digest FROM digests WHERE hour = ?').bind(hour).first();
      const ok = row ? (row.digest === digest.slice(2) ? 1 : 0) : 0;
      await env.DB.prepare('UPDATE digests SET anchor_tx = ?, anchor_block = ?, anchor_ok = ? WHERE hour = ?').bind(l.transactionHash, Number(hexToBig(l.blockNumber)), ok, hour).run();
    }
    from = to + 1; n++;
    await metaSet(env, 'anchor_cursor', String(from));
  }
}

export async function onchainLastHour(c) {
  const r = await rpc(c.chain, 'eth_call', [{ to: c.address, data: SEL.lastHour }, 'latest']);
  return Number(hexToBig(r));
}

async function latestUnanchored(env, last) {
  await finalizeHours(env).catch(() => { });
  return env.DB.prepare('SELECT * FROM digests WHERE hour > ? ORDER BY hour DESC LIMIT 1').bind(last).first();
}

// posts the newest digest when a posting key is configured. Anchoring the newest digest commits to all earlier ones.
export async function postAnchor(env, c) {
  if (!c.key) return { posted: false, reason: 'no posting key configured' };
  const last = await onchainLastHour(c);
  const d = await latestUnanchored(env, last);
  if (!d) return { posted: false, reason: 'nothing new to anchor' };
  if (d.anchor_tx && String(d.anchor_tx).startsWith('pending:')) {
    const since = Number(String(d.anchor_tx).split(':')[2] || 0);
    if (Date.now() / 1000 - since < 600) return { posted: false, reason: 'previous anchor still pending' };
  }
  const chainDef = defineChain({ id: c.chain.id, name: c.chain.name, nativeCurrency: { name: c.chain.native, symbol: c.chain.native, decimals: 18 }, rpcUrls: { default: { http: c.chain.rpcs } } });
  const account = privateKeyToAccount(c.key);
  const wallet = createWalletClient({ account, chain: chainDef, transport: http(c.chain.rpcs[0]) });
  const call = anchorCall(c, d);
  const hash = await wallet.sendTransaction({ to: call.to, data: call.data, value: 0n });
  await env.DB.prepare('UPDATE digests SET anchor_tx = ? WHERE hour = ?').bind(`pending:${hash}:${Math.floor(Date.now() / 1000)}`, d.hour).run();
  return { posted: true, hour: d.hour, tx: hash };
}

// called in the background on API traffic; cheap when not configured
export async function anchorTick(env) {
  const c = anchorConfig(env);
  if (!c) return;
  if (await throttle(env, 'anchor_sync_at', 60)) await syncAnchors(env, c).catch(() => { });
  if (c.key && await throttle(env, 'anchor_post_at', 300)) await postAnchor(env, c).catch(() => { });
}

export async function anchorStatus(env) {
  const c = anchorConfig(env);
  if (!c) return { enabled: false, note: 'Hourly digests are public and recomputable at /verify. The on-chain anchor contract is not set yet.' };
  await syncAnchors(env, c).catch(() => { });
  const [last, poster, owner] = await Promise.all([onchainLastHour(c).catch(() => null), readAddr(c, SEL.poster).catch(() => null), readAddr(c, SEL.owner).catch(() => null)]);
  const pending = last === null ? null : await latestUnanchored(env, last);
  const anchored = await env.DB.prepare('SELECT COUNT(*) AS n, MAX(hour) AS h FROM digests WHERE anchor_ok = 1').first();
  return {
    enabled: true, mode: c.key ? 'auto' : 'owner wallet', chain: c.chain.key, chain_id: c.chain.id, contract: c.address,
    explorer: c.chain.explorer + '/address/' + c.address, owner, poster, last_onchain_hour: last, anchored_hours: anchored?.n || 0, last_anchored_hour: anchored?.h || null,
    pending: pending && !String(pending.anchor_tx || '').startsWith('0x') ? { hour: pending.hour, hour_start: pending.hour * HOUR, digest: pending.digest, count: pending.count, root: pending.root, tx: { chain: c.chain.key, ...anchorCall(c, pending) } } : null,
  };
}
