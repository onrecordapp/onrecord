import { rpc, rpcBatch, hexToBig } from './rpc.js';
import { clean } from './util.js';

const mem = new Map();
export function memo(key, ttlMs, fn) {
  const hit = mem.get(key);
  if (hit && hit.exp > Date.now()) return hit.p;
  const p = Promise.resolve().then(fn).catch(e => { mem.delete(key); throw e; });
  mem.set(key, { p, exp: Date.now() + ttlMs });
  if (mem.size > 2000) mem.delete(mem.keys().next().value);
  return p;
}

export async function getJSON(url, ttl = 3600, timeout = 7000) {
  const r = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (compatible; onrecord/0.1)' }, cf: { cacheTtl: ttl, cacheEverything: true }, signal: AbortSignal.timeout(timeout) });
  if (r.status === 404) return { __404: true };
  if (!r.ok) throw new Error('http ' + r.status + ' ' + new URL(url).host);
  const t = await r.text();
  try { return JSON.parse(t); } catch { throw new Error('bad json from ' + new URL(url).host); }
}

// ---- code / token metadata
export function getCode(chain, addr) {
  return memo('code:' + chain.id + addr, 60000, () => rpc(chain, 'eth_getCode', [addr, 'latest']));
}

function decodeString(hex) {
  if (!hex || hex === '0x') return null;
  const h = hex.slice(2);
  try {
    if (h.length === 64) { // bytes32
      const bytes = h.match(/../g).map(x => parseInt(x, 16)).filter(b => b);
      return String.fromCharCode(...bytes);
    }
    const len = parseInt(h.slice(64, 128), 16);
    const data = h.slice(128, 128 + len * 2);
    const bytes = new Uint8Array(data.match(/../g)?.map(x => parseInt(x, 16)) || []);
    return new TextDecoder().decode(bytes);
  } catch { return null; }
}

export function tokenMeta(chain, addr) {
  addr = addr.toLowerCase();
  const known = chain.tokens.find(t => t[0].toLowerCase() === addr);
  return memo('tm:' + chain.id + addr, 6 * 3600e3, async () => {
    const res = await rpcBatch(chain, [
      ['eth_call', [{ to: addr, data: '0x95d89b41' }, 'latest']],
      ['eth_call', [{ to: addr, data: '0x313ce567' }, 'latest']],
      ['eth_call', [{ to: addr, data: '0x06fdde03' }, 'latest']],
      ['eth_call', [{ to: addr, data: '0x18160ddd' }, 'latest']],
    ]);
    const symbol = known ? known[1] : clean(decodeString(res[0].result) || '', 16) || null;
    const decRaw = res[1].result;
    const decimals = known ? known[2] : (decRaw && decRaw !== '0x' ? Number(hexToBig(decRaw)) : null);
    const name = clean(decodeString(res[2].result) || '', 40) || null;
    const isToken = decimals !== null && decimals <= 36 && (symbol !== null || res[3].result);
    return { address: addr, symbol, decimals: isToken ? decimals : null, name, is_erc20: !!isToken };
  });
}

// ---- verification
export function verification(chain, addr) {
  addr = addr.toLowerCase();
  return memo('ver:' + chain.id + addr, 3600e3, async () => {
    const out = { verified: false, source: null, name: null, checked: [] };
    try {
      const j = await getJSON(`https://sourcify.dev/server/v2/contract/${chain.id}/${addr}`, 3600);
      out.checked.push('sourcify');
      if (j && j.match) { out.verified = true; out.source = 'sourcify'; out.match = j.match; }
    } catch (e) { out.errors = (out.errors || []).concat('sourcify: ' + e.message); }
    if (!out.verified && chain.explorerApi) {
      try {
        const j = await getJSON(`${chain.explorerApi}?module=contract&action=getsourcecode&address=${addr}`, 3600);
        out.checked.push('explorer');
        const r = j && j.result && j.result[0];
        if (r && r.SourceCode) { out.verified = true; out.source = 'explorer'; out.name = clean(r.ContractName, 60); }
      } catch (e) { out.errors = (out.errors || []).concat('explorer: ' + e.message); }
    }
    if (!out.verified && chain.id === 1) {
      try {
        const j = await getJSON(`https://eth.blockscout.com/api/v2/smart-contracts/${addr}`, 3600);
        out.checked.push('blockscout');
        if (j && !j.__404 && (j.is_verified || j.source_code)) { out.verified = true; out.source = 'blockscout'; out.name = clean(j.name, 60); }
      } catch (e) { out.errors = (out.errors || []).concat('blockscout: ' + e.message); }
    }
    out.complete = out.checked.length > 0;
    return out;
  });
}

export function sourcifyAbi(chain, addr) {
  addr = addr.toLowerCase();
  return memo('abi:' + chain.id + addr, 6 * 3600e3, async () => {
    try {
      const j = await getJSON(`https://sourcify.dev/server/v2/contract/${chain.id}/${addr}?fields=abi,compilation`, 6 * 3600);
      if (j && Array.isArray(j.abi)) return { abi: j.abi, name: clean(j.compilation?.name || '', 60) || null };
    } catch { }
    if (chain.explorerApi) {
      try {
        const j = await getJSON(`${chain.explorerApi}?module=contract&action=getabi&address=${addr}`, 6 * 3600);
        if (j && j.status === '1') return { abi: JSON.parse(j.result), name: null };
      } catch { }
    }
    return null;
  });
}

// ---- function signatures
export function lookupSelector(sel) {
  return memo('sel:' + sel, 24 * 3600e3, async () => {
    try {
      const j = await getJSON(`https://api.openchain.xyz/signature-database/v1/lookup?function=${sel}&filter=true`, 86400, 5000);
      const list = j?.result?.function?.[sel];
      if (list && list.length) return list.map(x => x.name);
    } catch { }
    try {
      const j = await getJSON(`https://www.4byte.directory/api/v1/signatures/?hex_signature=${sel}&ordering=created_at`, 86400, 5000);
      if (j?.results?.length) return j.results.map(x => x.text_signature);
    } catch { }
    return [];
  });
}

// ---- known-bad addresses (public community list)
export function badList() {
  return memo('badlist', 6 * 3600e3, async () => {
    const j = await getJSON('https://raw.githubusercontent.com/scamsniffer/scam-database/main/blacklist/address.json', 6 * 3600, 9000);
    if (!Array.isArray(j)) throw new Error('bad list format');
    return new Set(j.map(a => String(a).toLowerCase()));
  });
}

// ---- contract age: was there code N hours ago (archive call)
export async function blocksPerHour(chain) {
  return memo('bph:' + chain.id, 3600e3, async () => {
    const latest = await rpc(chain, 'eth_getBlockByNumber', ['latest', false]);
    const n = Number(hexToBig(latest.number));
    const back = Math.min(n - 1, 5000);
    const old = await rpc(chain, 'eth_getBlockByNumber', ['0x' + (n - back).toString(16), false]);
    const dt = Number(hexToBig(latest.timestamp)) - Number(hexToBig(old.timestamp));
    return { latest: n, perHour: dt > 0 ? (back / dt) * 3600 : 3600 / chain.blockTime };
  });
}

export async function contractAge(chain, addr, hours = 72) {
  addr = addr.toLowerCase();
  return memo('age:' + chain.id + addr, 3600e3, async () => {
    if (chain.explorerApi) {
      try {
        const j = await getJSON(`${chain.explorerApi}?module=contract&action=getcontractcreation&contractaddresses=${addr}`, 86400);
        const r = j?.result?.[0];
        if (r && r.blockNumber) {
          const b = await rpc(chain, 'eth_getBlockByNumber', ['0x' + Number(r.blockNumber).toString(16), false]);
          const ageH = (Date.now() / 1000 - Number(hexToBig(b.timestamp))) / 3600;
          return { known: true, fresh: ageH < hours, age_hours: Math.round(ageH), method: 'explorer' };
        }
      } catch { }
    }
    const { latest, perHour } = await blocksPerHour(chain);
    const past = Math.max(1, Math.floor(latest - perHour * hours));
    const code = await rpc(chain, 'eth_getCode', [addr, '0x' + past.toString(16)], { urls: chain.archive.length ? chain.archive : chain.rpcs });
    return { known: true, fresh: !code || code === '0x', older_than_hours: code && code !== '0x' ? hours : undefined, method: 'archive_code_at_block', block: past };
  });
}

export function nativePriceHint() { return null; }
