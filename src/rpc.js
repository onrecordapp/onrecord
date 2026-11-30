import { UserError } from './chains.js';

const TIMEOUT = 8000;

async function post(url, body) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!r.ok) throw new Error('rpc http ' + r.status + ' (' + new URL(url).hostname + ')');
  return r.json();
}

export class RpcError extends Error {
  constructor(m, code, data) { super(m); this.code = code; this.data = data; this.rpc = true; }
}

function isNodeError(e) {
  // errors that come from the EVM (revert etc.) are final, not transport failures
  return e && e.rpc && (e.code === 3 || /revert|execution reverted|out of gas|insufficient/i.test(e.message || ''));
}

export async function rpc(chain, method, params = [], opts = {}) {
  const list = opts.urls || chain.rpcs;
  let last;
  for (const url of list) {
    try {
      const j = await post(url, { jsonrpc: '2.0', id: 1, method, params });
      if (j.error) {
        const err = new RpcError(j.error.message || 'rpc error', j.error.code, j.error.data);
        if (isNodeError(err)) throw err;
        last = err; continue;
      }
      return j.result;
    } catch (e) {
      if (isNodeError(e)) throw e;
      last = e;
    }
  }
  throw last || new Error('no rpc available');
}

// batch: returns array of {result} | {error}
export async function rpcBatch(chain, calls, opts = {}) {
  const list = opts.urls || chain.rpcs;
  let last;
  for (const url of list) {
    try {
      const body = calls.map((c, i) => ({ jsonrpc: '2.0', id: i, method: c[0], params: c[1] }));
      const j = await post(url, body);
      if (!Array.isArray(j)) { last = new Error('batch not supported'); continue; }
      const out = new Array(calls.length);
      for (const it of j) out[it.id] = it.error ? { error: it.error } : { result: it.result };
      if (out.some(x => x === undefined)) { last = new Error('partial batch'); continue; }
      const unsupported = out.find(x => x.error && (x.error.code === -32601 || x.error.code === -32603 || x.error.code === -32005 || /not served|not supported|not available|not allowed|method not found|rate limit|too many|internal error|unknown block|header not found/i.test(x.error.message || '')));
      if (unsupported && url !== list[list.length - 1]) { last = new Error(unsupported.error.message); continue; }
      return out;
    } catch (e) { last = e; }
  }
  // fallback: sequential single calls
  if (opts.noFallback) throw last;
  return Promise.all(calls.map(async c => {
    try { return { result: await rpc(chain, c[0], c[1], opts) }; } catch (e) { return { error: { message: e.message, code: e.code, data: e.data } }; }
  }));
}

export function hexToBig(h) { return h ? BigInt(h) : 0n; }
export function toHex(n) { return '0x' + BigInt(n).toString(16); }

export function isAddress(a) { return typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a); }
export function needAddress(a, name) {
  if (!isAddress(a)) throw new UserError((name || 'address') + ' must be a 0x address (40 hex chars)');
  return a.toLowerCase();
}
export function needHex(d, name) {
  if (d === undefined || d === null || d === '') return '0x';
  if (typeof d !== 'string' || !/^0x([0-9a-fA-F]{2})*$/.test(d)) throw new UserError((name || 'data') + ' must be 0x-prefixed hex');
  if (d.length > 200000) throw new UserError((name || 'data') + ' is too large');
  return d.toLowerCase();
}
