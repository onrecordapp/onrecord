import { rpc, rpcBatch, hexToBig, toHex, isAddress } from './rpc.js';
import { getChain } from './chains.js';
import { memo, getJSON, tokenMeta } from './meta.js';
import { fmtUnits } from './util.js';

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const ZERO = '0x' + '0'.repeat(64);
const DEAD = '0x' + '0'.repeat(24) + '000000000000000000000000000000000000dead';
const METHODS = { '0x42966c68': 'burn()', '0x79cc6790': 'burnFrom()' };

async function creationBlock(chain, token, env) {
  if (env.TOKEN_FROM_BLOCK) return Number(env.TOKEN_FROM_BLOCK);
  if (chain.key === 'elysium') {
    const j = await getJSON(`https://elysium.kinetiq.xyz/api?module=contract&action=getcontractcreation&contractaddresses=${token}`, 86400).catch(() => null);
    const tx = j?.result?.[0]?.txHash;
    if (tx) { const r = await rpc(chain, 'eth_getTransactionReceipt', [tx]).catch(() => null); if (r?.blockNumber) return Number(hexToBig(r.blockNumber)); }
  }
  const head = Number(hexToBig(await rpc(chain, 'eth_blockNumber', [])));
  return Math.max(0, head - 2_000_000);
}

async function logsTo(chain, token, target, from, head) {
  const out = []; let span = 1_000_000; let lo = from;
  while (lo <= head) {
    const hi = Math.min(head, lo + span - 1);
    try { out.push(...await rpc(chain, 'eth_getLogs', [{ address: token, fromBlock: toHex(lo), toBlock: toHex(hi), topics: [TRANSFER, null, target] }])); lo = hi + 1; }
    catch (e) { if (span > 2000) { span = Math.floor(span / 8); continue; } throw e; }
  }
  return out;
}

export function burnsConfig(env) {
  if (!env.TOKEN_ADDRESS || !isAddress(env.TOKEN_ADDRESS)) return null;
  return { token: env.TOKEN_ADDRESS.toLowerCase(), chain: getChain(env.TOKEN_CHAIN || 'elysium') };
}

export async function burns(env) {
  const c = burnsConfig(env);
  if (!c) return { enabled: false, burns: [], note: 'The token contract is not set.' };
  return memo('burns:' + c.chain.key + c.token, 300000, async () => {
    const { chain, token } = c;
    const head = Number(hexToBig(await rpc(chain, 'eth_blockNumber', [])));
    const from = await creationBlock(chain, token, env);
    const logs = [...await logsTo(chain, token, ZERO, from, head), ...await logsTo(chain, token, DEAD, from, head)];
    const meta = await tokenMeta(chain, token).catch(() => ({ decimals: 18 }));
    const dec = Number(meta?.decimals ?? 18);
    const recent = logs.sort((x, y) => Number(hexToBig(y.blockNumber)) - Number(hexToBig(x.blockNumber))).slice(0, 200);
    const txs = [...new Set(recent.map(l => l.transactionHash))];
    const blocks = [...new Set(recent.map(l => l.blockNumber))];
    const info = {};
    for (let i = 0; i < txs.length; i += 25) {
      const r = await rpcBatch(chain, txs.slice(i, i + 25).map(h => ['eth_getTransactionByHash', [h]]));
      r.forEach((x, k) => { info[txs[i + k]] = x.result; });
    }
    const ts = {};
    for (let i = 0; i < blocks.length; i += 25) {
      const r = await rpcBatch(chain, blocks.slice(i, i + 25).map(b => ['eth_getBlockByNumber', [b, false]]));
      r.forEach((x, k) => { ts[blocks[i + k]] = x.result ? Number(hexToBig(x.result.timestamp)) : null; });
    }
    let total = 0n, viaBurn = 0n;
    for (const l of logs) total += hexToBig(l.data);
    const list = recent.map(l => {
      const t = info[l.transactionHash]; const sel = (t?.input || '').slice(0, 10);
      const method = METHODS[sel] || (l.topics[2] === DEAD ? 'transfer to dead address' : 'other');
      const raw = hexToBig(l.data);
      if (METHODS[sel] && (t?.to || '').toLowerCase() === token) viaBurn += raw;
      return { tx: l.transactionHash, block: Number(hexToBig(l.blockNumber)), time: ts[l.blockNumber], from: '0x' + l.topics[1].slice(26), amount: fmtUnits(raw, dec), raw: raw.toString(), method, direct: !!METHODS[sel] && (t?.to || '').toLowerCase() === token, explorer: chain.explorer + '/tx/' + l.transactionHash };
    });
    return { enabled: true, chain: chain.key, token, symbol: meta?.symbol || null, decimals: dec, from_block: from, head, count: logs.length, total: fmtUnits(total, dec), total_via_burn: fmtUnits(viaBurn, dec), burns: list, rule: 'Transfer events of the token to the zero or dead address, read from the chain. "burn()" means the transaction called burn on the token itself.' };
  });
}
