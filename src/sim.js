import { rpc, rpcBatch, hexToBig, toHex } from './rpc.js';
import { tokenMeta } from './meta.js';
import { fmtUnits } from './util.js';

export const SIM_FROM = '0x1111111111111111111111111111111111111111';
const T_TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const T_APPROVAL = '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925';
const T_DEPOSIT = '0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c';
const T_WITHDRAW = '0x7fcf532c15f0a6db0bd6d0e038bea71d30d808c7d98cb3bf7268a95bf5081b65';

export function revertReason(data) {
  if (!data || typeof data !== 'string') return null;
  if (data.startsWith('0x08c379a0')) {
    try {
      const h = data.slice(10); const len = parseInt(h.slice(64, 128), 16);
      const bytes = h.slice(128, 128 + len * 2).match(/../g) || [];
      return new TextDecoder().decode(new Uint8Array(bytes.map(x => parseInt(x, 16)))).slice(0, 200);
    } catch { return 'reverted'; }
  }
  if (data.startsWith('0x4e487b71')) return 'panic 0x' + data.slice(-2);
  return data.length > 10 ? 'custom error ' + data.slice(0, 10) : null;
}

export async function simulate(chain, tx, opts = {}) {
  const from = (tx.from || SIM_FROM).toLowerCase();
  const value = BigInt(tx.value || 0);
  const call = { from, to: tx.to || undefined, data: tx.data || '0x', value: toHex(value) };
  const override = !tx.from || opts.overrideBalance;
  const overrides = override ? { [from]: { balance: toHex(value + 10n ** 21n) } } : undefined;
  const out = { chain: chain.key, from, simulated_from: !tx.from ? 'simulation account' : 'your address', balance_override: !!override, trace: 'unavailable' };

  const calls = [
    ['eth_call', overrides ? [call, 'latest', overrides] : [call, 'latest']],
    ['eth_estimateGas', overrides ? [call, 'latest', overrides] : [call]],
    ['eth_gasPrice', []],
    ['eth_getBalance', [from, 'latest']],
    ['eth_blockNumber', []],
  ];
  let res;
  try {
    res = await rpcBatch(chain, calls);
    if (overrides && res[0].error && /override/i.test(res[0].error.message || '')) {
      // RPC without state overrides: run without them (the sender then needs real funds)
      out.balance_override = false; out.override_unsupported = true;
      res = await rpcBatch(chain, [['eth_call', [call, 'latest']], ['eth_estimateGas', [call]], calls[2], calls[3], calls[4]]);
    }
  }
  catch (e) { out.ok = false; out.incomplete = true; out.error = 'simulation unavailable: ' + e.message; return out; }

  const [c, g, gp, bal, bn] = res;
  out.block = bn.result ? Number(hexToBig(bn.result)) : null;
  if (c.error) {
    const msg = c.error.message || '';
    const reverted = c.error.code === 3 || /revert/i.test(msg);
    if (!reverted && !/insufficient funds|gas required exceeds/i.test(msg)) { out.ok = false; out.incomplete = true; out.error = 'simulation failed: ' + msg.slice(0, 160); return out; }
    out.ok = true; out.reverted = true; out.revert_reason = revertReason(c.error.data) || msg.replace(/^execution reverted:?\s*/i, '').slice(0, 200) || 'reverted';
  } else {
    out.ok = true; out.reverted = false; out.return_data = (c.result || '0x').slice(0, 2 + 512);
  }
  if (g.result) out.gas_estimate = Number(hexToBig(g.result));
  if (gp.result) out.gas_price_gwei = Number(hexToBig(gp.result)) / 1e9;
  if (out.gas_estimate && gp.result) {
    const fee = BigInt(out.gas_estimate) * hexToBig(gp.result);
    out.fee_native = fmtUnits(fee, 18, 8); out.fee_symbol = chain.native; out.fee_wei = fee.toString();
  }
  out.native_balance = bal.result ? fmtUnits(hexToBig(bal.result), 18) : null;
  out.native_balance_wei = bal.result ? hexToBig(bal.result).toString() : null;

  // trace with logs where the RPC allows it
  if (chain.trace.length) {
    try {
      const cfg = { tracer: 'callTracer', tracerConfig: { withLog: true } };
      if (overrides) cfg.stateOverrides = overrides;
      const tr = await rpc(chain, 'debug_traceCall', [call, 'latest', cfg], { urls: chain.trace });
      out.trace = 'callTracer';
      const changes = await assetChanges(chain, tr, from);
      out.asset_changes = changes.list;
      out.net = changes.net;
      out.calls = countCalls(tr);
      if (!out.gas_estimate && tr.gasUsed) out.gas_estimate = Number(hexToBig(tr.gasUsed));
      if (tr.error && !out.reverted) { out.reverted = true; out.revert_reason = tr.revertReason || tr.error; }
    } catch (e) { out.trace = 'unavailable'; out.trace_error = String(e.message || e).slice(0, 120); }
  }
  if (!out.asset_changes) {
    // without a trace we can still state the native value leaving the sender
    out.asset_changes = value ? [{ asset: chain.native, kind: 'native', from, to: (tx.to || '').toLowerCase(), amount: fmtUnits(value, 18), raw: value.toString() }] : [];
    out.asset_changes_source = 'request only (no trace on this RPC)';
  }
  return out;
}

function countCalls(f) { let n = 1; for (const c of f.calls || []) n += countCalls(c); return n; }

async function assetChanges(chain, root, who) {
  const list = []; const logs = [];
  (function walk(f) {
    if (f.error) return; // reverted frames move nothing
    const v = hexToBig(f.value || '0x0');
    if (v > 0n && f.type !== 'DELEGATECALL') list.push({ kind: 'native', asset: chain.native, from: (f.from || '').toLowerCase(), to: (f.to || '').toLowerCase(), raw: v });
    for (const l of f.logs || []) logs.push({ ...l, address: (l.address || '').toLowerCase() });
    for (const c of f.calls || []) walk(c);
  })(root);
  for (const l of logs) {
    const t = l.topics || [];
    if (t[0] === T_TRANSFER && t.length === 3) list.push({ kind: 'erc20', token: l.address, from: '0x' + t[1].slice(26), to: '0x' + t[2].slice(26), raw: hexToBig(l.data || '0x0') });
    else if (t[0] === T_TRANSFER && t.length === 4) list.push({ kind: 'nft', token: l.address, from: '0x' + t[1].slice(26), to: '0x' + t[2].slice(26), token_id: hexToBig(t[3]).toString() });
    else if (t[0] === T_DEPOSIT && t.length === 2) list.push({ kind: 'erc20', token: l.address, from: '0x0000000000000000000000000000000000000000', to: '0x' + t[1].slice(26), raw: hexToBig(l.data || '0x0'), note: 'wrap' });
    else if (t[0] === T_WITHDRAW && t.length === 2) list.push({ kind: 'erc20', token: l.address, from: '0x' + t[1].slice(26), to: '0x0000000000000000000000000000000000000000', raw: hexToBig(l.data || '0x0'), note: 'unwrap' });
    else if (t[0] === T_APPROVAL && t.length === 3) list.push({ kind: 'approval', token: l.address, owner: '0x' + t[1].slice(26), spender: '0x' + t[2].slice(26), raw: hexToBig(l.data || '0x0') });
  }
  const net = {};
  for (const x of list.slice(0, 60)) {
    if (x.token) {
      const m = await tokenMeta(chain, x.token).catch(() => null);
      x.asset = m?.symbol || x.token.slice(0, 8);
      if (x.raw !== undefined) x.amount = x.kind === 'approval' && x.raw >= (1n << 255n) ? 'unlimited' : (m?.decimals != null ? fmtUnits(x.raw, m.decimals) : x.raw.toString());
    } else x.amount = fmtUnits(x.raw, 18);
    if (x.kind === 'native' || x.kind === 'erc20') {
      const k = x.kind === 'native' ? chain.native : x.token;
      if (x.from === who) net[k] = (net[k] || 0n) - x.raw;
      if (x.to === who) net[k] = (net[k] || 0n) + x.raw;
    }
    if (x.raw !== undefined) x.raw = x.raw.toString();
  }
  const netOut = [];
  for (const k of Object.keys(net)) {
    if (net[k] === 0n) continue;
    const isNat = k === chain.native;
    const m = isNat ? { symbol: chain.native, decimals: 18 } : await tokenMeta(chain, k).catch(() => ({}));
    netOut.push({ asset: m.symbol || k, token: isNat ? null : k, change: (net[k] > 0n ? '+' : '') + (m.decimals != null ? fmtUnits(net[k], m.decimals) : net[k].toString()) });
  }
  return { list: list.slice(0, 60), net: netOut };
}
