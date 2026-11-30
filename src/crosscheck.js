import { keccak256 } from 'viem';
import { rpc, rpcBatch, hexToBig, toHex } from './rpc.js';
import { CHAIN_LIST, SAFE } from './chains.js';
import { memo, getJSON } from './meta.js';

// independent third sources where a public explorer API answers without a key
const EXPLORER = {
  ethereum: n => `https://eth.blockscout.com/api/v2/blocks/${n}`,
  base: n => `https://base.blockscout.com/api/v2/blocks/${n}`,
  arbitrum: n => `https://arbitrum.blockscout.com/api/v2/blocks/${n}`,
  robinhood: n => `https://robinhoodchain.blockscout.com/api/v2/blocks/${n}`,
  elysium: n => `https://elysium.kinetiq.xyz/api?module=proxy&action=eth_getBlockByNumber&tag=0x${n.toString(16)}&boolean=false`,
};

// read a block about five minutes old so explorers have indexed it
const DEPTH = { ethereum: 25, base: 150, arbitrum: 1200, robinhood: 3000, hyperevm: 300, elysium: 100 };

function host(u) { try { return new URL(u).hostname; } catch { return u; } }
function root(h) { return h.split('.').slice(-2).join('.'); }

async function explorerHash(c, n) {
  const f = EXPLORER[c.key];
  if (!f) return null;
  const j = await getJSON(f(n), 300, 6000);
  const h = j?.hash || j?.result?.hash || null;
  return h ? String(h).toLowerCase() : null;
}


// Workers allow a limited number of subrequests per request, so every provider gets one batched call
async function readAt(c, u, n) {
  const r = await rpcBatch(c, [['eth_blockNumber', []], ['eth_getBlockByNumber', [toHex(n), false]], ['eth_getCode', [SAFE.factory, toHex(n)]]], { urls: [u], noFallback: true });
  const hash = r[1]?.result?.hash?.toLowerCase() || null;
  if (!hash) throw new Error('no block');
  const code = r[2]?.result && r[2].result !== '0x' ? keccak256(r[2].result) : null;
  return { u, h: Number(hexToBig(r[0].result)), hash, code };
}

async function checkChain(c) {
  const out = { chain: c.key, name: c.name, id: c.id, sources: { a: null, b: null, explorer: EXPLORER[c.key] ? host(EXPLORER[c.key](1)) : null }, checks: [] };
  let head = null;
  for (const u of c.rpcs) { try { head = Number(hexToBig(await rpc({ ...c, rpcs: [u] }, 'eth_blockNumber', []))); break; } catch { } }
  if (head === null) { out.status = 'unavailable'; out.note = 'no RPC answered'; return out; }
  const n = head - (DEPTH[c.key] || 30);
  const exP = explorerHash(c, n).catch(() => null);
  let A = null, Bp = null;
  for (const u of c.rpcs) {
    if (A && root(host(u)) === root(host(A.u))) continue;
    try { const r = await readAt(c, u, n); if (!A) A = r; else { Bp = r; break; } } catch { }
  }
  const ex = await exP;
  out.sources.a = A ? host(A.u) : null; out.sources.b = Bp ? host(Bp.u) : null;
  const vals = [A?.hash, Bp?.hash, ex].filter(Boolean);
  out.checks.push({ what: `block ${n} hash`, block: n, a: A?.hash || null, b: Bp?.hash || null, explorer: ex, sources: vals.length, match: vals.length >= 2 ? vals.every(v => v === vals[0]) : null, explorer_used: ex !== null });
  if (A && Bp) {
    out.checks.push({ what: 'Safe factory code hash', block: n, a: A.code, b: Bp.code, explorer: null, sources: [A.code, Bp.code].filter(Boolean).length, match: A.code && Bp.code ? A.code === Bp.code : null, explorer_used: false });
    out.head = { a: A.h, b: Bp.h, delta: Math.abs(A.h - Bp.h) };
    out.checks.push({ what: 'head distance (blocks)', a: A.h, b: Bp.h, match: out.head.delta <= (c.key === 'arbitrum' ? 200 : c.key === 'robinhood' ? 600 : 20), explorer_used: false });
  } else if (A) out.note = 'only one RPC provider answered; checked against the explorer';
  if (out.checks[0].sources < 2) { out.status = 'unavailable'; out.note = 'fewer than two sources answered'; return out; }
  out.status = out.checks.some(x => x.match === false) ? 'mismatch' : 'match';
  return out;
}

let last = null;
export async function crosscheck() {
  try { const r = await fresh(); last = r; return r; }
  catch (e) {
    if (last) return last;
    return { at: Math.floor(Date.now() / 1000), chains: CHAIN_LIST.map(c => ({ chain: c.key, name: c.name, status: 'unavailable', note: 'could not read right now', checks: [] })) };
  }
}

function fresh() {
  return memo('crosscheck', 60000, async () => {
    const chains = await Promise.all(CHAIN_LIST.map(c => checkChain(c).catch(e => ({ chain: c.key, name: c.name, status: 'unavailable', note: String(e.message || e).slice(0, 120), checks: [] }))));
    return { at: Math.floor(Date.now() / 1000), rule: 'Each chain is read from two independent RPC providers (and a public explorer where one answers). A block about five minutes old must have the same hash everywhere, and the Safe factory code must hash the same.', chains, all_match: chains.every(c => c.status === 'match') };
  });
}
