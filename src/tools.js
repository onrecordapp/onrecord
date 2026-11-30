import { getChain, CHAIN_LIST, SAFE, UserError } from './chains.js';
import { rpc, rpcBatch, hexToBig, needAddress, isAddress } from './rpc.js';
import { fmtUnits, clean } from './util.js';
import { tokenMeta } from './meta.js';
import { simulate } from './sim.js';
import { explain } from './explain.js';
import { buildTx, checkAndRecord, prepare, agentWalletPlan, setPolicy, getPolicy, safeInfo, brief, txOut } from './actions.js';
import { getRecord } from './db.js';

export const VERSION = '0.1.0';
const chainProp = { type: 'string', enum: CHAIN_LIST.map(c => c.key), description: 'hyperevm (999), ethereum (1), base (8453), arbitrum (42161) or elysium (99901)' };
const addr = d => ({ type: 'string', pattern: '^0x[0-9a-fA-F]{40}$', description: d });
const txProps = {
  chain: chainProp,
  from: addr('Sender. Optional: without it the simulation uses a funded simulation account.'),
  to: addr('Target address or contract'),
  value: { type: 'string', description: 'Native amount as a decimal string, e.g. "0.25"' },
  data: { type: 'string', description: '0x calldata (optional)' },
  token: addr('Optional ERC-20: with amount, builds transfer(to, amount) for you'),
  amount: { type: 'string', description: 'Token amount as a decimal string, used with token' },
  action: { type: 'string', enum: ['transfer', 'approve'], description: 'With token: transfer (default) or approve' },
};
const RO = { readOnlyHint: true, openWorldHint: true };

export const TOOLS = [
  { name: 'about', description: 'What Onrecord is, its limits and the supported chains.', inputSchema: { type: 'object', properties: {} }, annotations: RO },
  { name: 'get_chains', description: 'Supported chains with live block height and gas price.', inputSchema: { type: 'object', properties: {} }, annotations: RO },
  { name: 'get_balance', description: 'Native balance of an address on one chain.', inputSchema: { type: 'object', properties: { chain: chainProp, address: addr('Address') }, required: ['chain', 'address'] }, annotations: RO },
  { name: 'get_tokens', description: 'Native balance plus ERC-20 balances (common tokens of the chain and any extra token addresses you pass).', inputSchema: { type: 'object', properties: { chain: chainProp, address: addr('Address'), tokens: { type: 'array', items: addr('Token'), maxItems: 20 } }, required: ['chain', 'address'] }, annotations: RO },
  { name: 'get_tx', description: 'A transaction and its receipt, with a plain-language explanation of what it called.', inputSchema: { type: 'object', properties: { chain: chainProp, hash: { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$' } }, required: ['chain', 'hash'] }, annotations: RO },
  { name: 'get_safe', description: 'Owners, threshold, nonce, version and balance of a Safe smart account.', inputSchema: { type: 'object', properties: { chain: chainProp, safe: addr('Safe address') }, required: ['chain', 'safe'] }, annotations: RO },
  { name: 'simulate_tx', description: 'Runs a transaction on the latest block without sending it: revert reason, gas, fee and asset changes (trace where the RPC allows it).', inputSchema: { type: 'object', properties: txProps, required: ['chain'] }, annotations: RO },
  { name: 'explain_tx', description: 'Decodes calldata (known ABIs, verified ABI from Sourcify, signature database) and explains it in one sentence. No AI involved.', inputSchema: { type: 'object', properties: txProps, required: ['chain'] }, annotations: RO },
  { name: 'risk_check', description: 'Simulation plus risk layers: known-bad addresses, approvals, unverified, proxy, owner privileges, fresh contracts, token transfer simulation, balance share. Verdict pass, warn or block. Incomplete mandatory layers block. Leaves a public record.', inputSchema: { type: 'object', properties: txProps, required: ['chain'] }, annotations: { readOnlyHint: false, openWorldHint: true } },
  { name: 'prepare_tx', description: 'Risk-checks a transaction and returns a signing link valid for 30 minutes. The user signs in their own wallet. Blocked transactions get no link. With safe, it prepares a Safe transaction for an agent and enforces the owner policy.', inputSchema: { type: 'object', properties: { ...txProps, safe: addr('Optional agent Safe: the call runs from the Safe under its policy') }, required: ['chain'] }, annotations: { readOnlyHint: false, openWorldHint: true } },
  { name: 'agent_wallet_plan', description: 'Plans a Safe 1-of-2 (owner + agent) with the official Safe v1.4.1 factory: predicted address, calldata and a signing link for the owner.', inputSchema: { type: 'object', properties: { chain: chainProp, owner: addr('Human owner'), agent: addr('Agent key address'), salt_nonce: { type: 'string' } }, required: ['chain', 'owner', 'agent'] }, annotations: { readOnlyHint: false, openWorldHint: true } },
  { name: 'set_policy', description: 'Sets spend caps for an agent Safe. Without signature it returns the exact message the human owner signs (no gas). With nonce and signature it activates the policy.', inputSchema: { type: 'object', properties: { chain: chainProp, safe: addr('Safe'), agent: addr('Agent owner'), per_tx: { type: 'string', description: 'Max native value per transaction' }, daily: { type: 'string', description: 'Max native value per rolling 24 h' }, allow: { type: 'array', items: addr('Allowed target') }, expires: { type: 'integer', description: 'Unix time, max one year' }, nonce: { type: 'string' }, signature: { type: 'string' } }, required: ['chain', 'safe', 'agent', 'per_tx', 'daily'] }, annotations: { readOnlyHint: false, openWorldHint: true } },
  { name: 'get_policy', description: 'Current policy of an agent Safe and its rolling 24 h usage.', inputSchema: { type: 'object', properties: { chain: chainProp, safe: addr('Safe') }, required: ['chain', 'safe'] }, annotations: RO },
  { name: 'get_record', description: 'A public record by id or hash, with the fields needed to recompute its hash.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, annotations: RO },
];

export function about(origin) {
  return {
    name: 'Onrecord', version: VERSION,
    what: 'One MCP URL that gives an AI read access to five EVM chains, simulates and explains every transaction it prepares, runs a risk check with one verdict, and leaves a public record. The user signs in their own wallet.',
    chains: CHAIN_LIST.map(c => ({ key: c.key, id: c.id, name: c.name, native: c.native, trace: c.trace.length > 0 })),
    keys: 'Onrecord never holds or asks for private keys or seed phrases and never signs.',
    limits: [
      'Simulation uses eth_call on the latest block. State can change before you sign.',
      'Asset changes come from a call trace where the public RPC allows it (not on Elysium yet).',
      'A pass is a hint, not a guarantee. No audit, no sanctions screening.',
      'Agent caps are enforced by the gateway, not by a contract module. Caps count the native coin; token transfers are limited by the allow list.',
      'Token holder tier opens after the token is live.',
    ],
    mcp: origin + '/mcp', api: origin + '/api/v1', openapi: origin + '/api/v1/openapi.json', record: origin + '/record', safe: { version: SAFE.version, factory: SAFE.factory },
  };
}

export async function callTool(env, origin, name, a = {}, source = 'mcp') {
  switch (name) {
    case 'about': return about(origin);
    case 'get_chains': return getChains();
    case 'get_balance': {
      const chain = getChain(a.chain); const address = needAddress(a.address, 'address');
      const [b, n] = await rpcBatch(chain, [['eth_getBalance', [address, 'latest']], ['eth_blockNumber', []]]);
      if (b.error) throw new Error(b.error.message);
      return { chain: chain.key, address, balance: fmtUnits(hexToBig(b.result), 18), symbol: chain.native, wei: hexToBig(b.result).toString(), block: n.result ? Number(hexToBig(n.result)) : null, source: 'eth_getBalance on a public RPC' };
    }
    case 'get_tokens': return getTokens(a);
    case 'get_tx': return getTx(a);
    case 'get_safe': return safeInfo(getChain(a.chain), a.safe);
    case 'simulate_tx': { const { chain, tx } = await buildTx(a); const s = await simulate(chain, tx); return { tx: txOut(chain, tx), simulation: s }; }
    case 'explain_tx': { const { chain, tx } = await buildTx(a); return { tx: txOut(chain, tx), ...(await explain(chain, tx)) }; }
    case 'risk_check': {
      const { chain, tx } = await buildTx(a);
      const r = await checkAndRecord(env, chain, tx, { source });
      return { verdict: r.verdict, reason: r.reason, explanation: r.explanation, rules: r.rules, simulation: brief(r.simulation), layers: r.layers, intent: r.intent, record: r.record, tx: txOut(chain, tx) };
    }
    case 'prepare_tx': return prepare(env, origin, a, source);
    case 'agent_wallet_plan': return agentWalletPlan(env, origin, a, source);
    case 'set_policy': return setPolicy(env, a);
    case 'get_policy': return getPolicy(env, a);
    case 'get_record': { const r = await getRecord(env, a.id); if (!r) throw new UserError('record not found'); return r; }
    default: throw new UserError('unknown tool ' + name);
  }
}

export async function getChains() {
  return Promise.all(CHAIN_LIST.map(async c => {
    try {
      const [n, g] = await rpcBatch(c, [['eth_blockNumber', []], ['eth_gasPrice', []]]);
      return { key: c.key, id: c.id, name: c.name, native: c.native, block: n.result ? Number(hexToBig(n.result)) : null, gas_gwei: g.result ? +(Number(hexToBig(g.result)) / 1e9).toFixed(4) : null, trace: c.trace.length > 0, explorer: c.explorer, ok: !!n.result };
    } catch (e) { return { key: c.key, id: c.id, name: c.name, native: c.native, ok: false, error: e.message }; }
  }));
}

async function getTokens(a) {
  const chain = getChain(a.chain); const address = needAddress(a.address, 'address');
  const extra = (Array.isArray(a.tokens) ? a.tokens : []).slice(0, 20).map(t => needAddress(t, 'token'));
  const list = [...new Set([...chain.tokens.map(t => t[0].toLowerCase()), ...extra])];
  const data = '0x70a08231' + address.slice(2).padStart(64, '0');
  const res = await rpcBatch(chain, [['eth_getBalance', [address, 'latest']], ...list.map(t => ['eth_call', [{ to: t, data }, 'latest']])]);
  const tokens = [];
  for (let i = 0; i < list.length; i++) {
    const r = res[i + 1]; if (!r.result || r.result === '0x') continue;
    const raw = hexToBig(r.result.slice(0, 66));
    if (raw === 0n && !extra.includes(list[i])) continue;
    const m = await tokenMeta(chain, list[i]).catch(() => null);
    tokens.push({ token: list[i], symbol: m?.symbol || null, balance: m?.decimals != null ? fmtUnits(raw, m.decimals) : raw.toString(), raw: raw.toString() });
  }
  return { chain: chain.key, address, native: { symbol: chain.native, balance: res[0].result ? fmtUnits(hexToBig(res[0].result), 18) : null }, tokens, checked: list.length, note: chain.tokens.length ? 'Common tokens of this chain plus any you pass in tokens.' : 'Pass token addresses in tokens to read them on ' + chain.name + '.' };
}

async function getTx(a) {
  const chain = getChain(a.chain);
  if (!/^0x[0-9a-fA-F]{64}$/.test(a.hash || '')) throw new UserError('hash must be a 0x transaction hash');
  const [t, r] = await rpcBatch(chain, [['eth_getTransactionByHash', [a.hash]], ['eth_getTransactionReceipt', [a.hash]]]);
  if (!t.result) return { chain: chain.key, hash: a.hash, found: false };
  const tx = t.result; const rc = r.result;
  const ex = await explain(chain, { to: tx.to, value: hexToBig(tx.value), data: tx.input }).catch(() => null);
  return {
    chain: chain.key, hash: a.hash, found: true, block: tx.blockNumber ? Number(hexToBig(tx.blockNumber)) : null, from: tx.from, to: tx.to,
    value: fmtUnits(hexToBig(tx.value), 18) + ' ' + chain.native, status: rc ? (rc.status === '0x1' ? 'success' : 'failed') : 'pending',
    gas_used: rc ? Number(hexToBig(rc.gasUsed)) : null, logs: rc ? rc.logs.length : null, explanation: ex?.plain, decoded: ex?.decoded, explorer: chain.explorer + '/tx/' + a.hash,
  };
}
