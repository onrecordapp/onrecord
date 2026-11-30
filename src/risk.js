import { keccak256, encodeAbiParameters, toFunctionSelector, encodeFunctionData, parseAbi } from 'viem';
import { rpc, rpcBatch, hexToBig, toHex } from './rpc.js';
import { getCode, verification, badList, contractAge, tokenMeta } from './meta.js';
import { simulate } from './sim.js';
import { explain } from './explain.js';
import { SAFE, MULTICALL3 } from './chains.js';

const ORDER = { pass: 0, info: 0, warn: 1, block: 2 };
const IMPL_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const BEACON_SLOT = '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50';
const ADMIN_SLOT = '0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103';
const PRIV_SIGS = ['mint(address,uint256)', 'mint(uint256)', 'pause()', 'blacklist(address)', 'addBlacklist(address)', 'setBlacklist(address,bool)', 'addToBlacklist(address)', 'setFee(uint256)', 'setTaxFee(uint256)', 'setFees(uint256,uint256)', 'setMaxTxAmount(uint256)', 'setTradingEnabled(bool)', 'enableTrading()', 'excludeFromFee(address)', 'setSellFee(uint256)', 'setBuyFee(uint256)'];
const PRIV = PRIV_SIGS.map(s => [s, toFunctionSelector('function ' + s).slice(2)]);
const ERC20 = parseAbi(['function transfer(address,uint256) returns (bool)', 'function balanceOf(address) view returns (uint256)']);
const HOLDER = '0x2222222222222222222222222222222222222222';
const RECEIVER = '0x3333333333333333333333333333333333333333';
const TRUSTED = new Set([SAFE.factory, SAFE.singleton, SAFE.singletonL2, SAFE.fallbackHandler, MULTICALL3].map(a => a.toLowerCase()));

export const RULES = {
  check_incomplete: 'block', known_bad_address: 'block', approval_to_eoa: 'block', token_to_itself: 'block', transfer_blocked: 'block',
  allowance_exceeded: 'block', allowance_missing: 'block', module_not_enabled: 'block', agent_is_owner: 'block', policy_missing: 'block', policy_expired: 'block', policy_target_not_allowed: 'block', policy_tx_cap: 'block', policy_daily_cap: 'block',
  would_revert: 'warn', unlimited_approval: 'warn', approval_for_all: 'warn', unverified_contract: 'warn', upgradeable_proxy: 'warn', owner_privileges: 'warn',
  fresh_contract: 'warn', transfer_tax: 'warn', most_of_balance: 'warn', burn_recipient: 'warn', data_to_eoa: 'warn', verification_unknown: 'warn', age_unknown: 'warn',
};

export async function riskCheck(chain, tx, opts = {}) {
  const rules = []; const add = (id, message, extra) => rules.push({ id, level: RULES[id] || 'info', message, ...(extra || {}) });
  const layers = {};
  const to = tx.to ? tx.to.toLowerCase() : null;

  const [sim, ex, bad] = await Promise.all([
    simulate(chain, tx, opts).catch(e => ({ ok: false, incomplete: true, error: e.message })),
    explain(chain, tx).catch(e => ({ plain: 'Could not decode this transaction.', intent: { type: 'unknown' }, error: e.message })),
    badList().then(s => ({ s })).catch(e => ({ err: e.message })),
  ]);
  const intent = ex.intent || {};

  // layer: simulation (mandatory)
  layers.simulation = sim.ok ? 'done' : 'incomplete';
  if (!sim.ok) add('check_incomplete', 'Simulation could not run on this chain right now, so nothing is signed. ' + (sim.error || ''));
  else if (sim.reverted) add('would_revert', 'The transaction reverts in simulation: ' + (sim.revert_reason || 'no reason given') + '.');

  // layer: known-bad list (mandatory)
  const touched = [to, intent.recipient, intent.spender].filter(Boolean);
  if (bad.err) { layers.known_bad = 'incomplete'; add('check_incomplete', 'The known-bad address list could not be loaded.'); }
  else {
    layers.known_bad = 'done';
    for (const a of touched) if (bad.s.has(a)) add('known_bad_address', `${a} is on a public list of reported scam addresses.`, { address: a });
  }

  // layer: target code (mandatory)
  let toCode = null;
  if (to) {
    try { toCode = await getCode(chain, to); layers.code = 'done'; }
    catch (e) { layers.code = 'incomplete'; add('check_incomplete', 'Could not read the target address code.'); }
  }
  const toIsContract = toCode && toCode !== '0x';
  if (to && !toIsContract && tx.data && tx.data !== '0x' && toCode !== null) add('data_to_eoa', 'Call data is sent to an address with no contract code. Nothing will execute.');

  // layer: intent rules
  if (intent.type === 'approve' && intent.amount !== '0') {
    const sc = await getCode(chain, intent.spender).catch(() => null);
    if (sc === '0x') add('approval_to_eoa', 'Approves a plain wallet, not a contract. This is the usual pattern behind wallet drains.');
    else if (sc === null) add('check_incomplete', 'Could not read the spender code.');
    if (intent.unlimited) add('unlimited_approval', 'Approves an unlimited amount. Cap it to what the next step needs.');
  }
  if (intent.type === 'approval_for_all' && intent.approved) {
    const sc = await getCode(chain, intent.spender).catch(() => null);
    if (sc === '0x') add('approval_to_eoa', 'Gives a plain wallet control of a whole collection.');
    else add('approval_for_all', 'Gives the operator control of every item in this collection.');
  }
  if (intent.type === 'erc20_transfer' && intent.recipient === to) add('token_to_itself', 'Sends tokens to the token contract itself. They are usually lost for good.');
  if (intent.to_burn) add('burn_recipient', 'The recipient is a burn address.');
  if (intent.type === 'native_transfer' && intent.recipient === '0x0000000000000000000000000000000000000000') add('burn_recipient', 'Sends the native coin to the zero address.');

  // layer: balance share
  if (tx.from && sim.native_balance_wei && BigInt(tx.value || 0) > 0n) {
    const b = BigInt(sim.native_balance_wei);
    if (b > 0n && BigInt(tx.value) * 10n >= b * 9n) add('most_of_balance', 'This moves 90% or more of the native balance of the sender.');
  }

  // layer: contracts (target and token/spender if contract)
  const contracts = new Set();
  if (toIsContract && !TRUSTED.has(to)) contracts.add(to);
  if (intent.spender && !TRUSTED.has(intent.spender)) {
    const sc = await getCode(chain, intent.spender).catch(() => null);
    if (sc && sc !== '0x') contracts.add(intent.spender);
  }
  layers.contracts = [];
  for (const c of [...contracts].slice(0, 3)) layers.contracts.push(await contractLayer(chain, c, add));

  // layer: token transfer simulation (honeypot style) for tokens received or approved
  const tokens = new Set();
  if (intent.type === 'approve' && intent.token) tokens.add(intent.token);
  for (const n of sim.net || []) if (n.token && n.change && !n.change.startsWith('-')) tokens.add(n.token);
  const curated = new Set(chain.tokens.map(t => t[0].toLowerCase()));
  layers.transfer_sim = [];
  for (const t of [...tokens].filter(t => !curated.has(t)).slice(0, 2)) {
    const r = await transferSim(chain, t).catch(e => ({ token: t, status: 'skipped', reason: e.message }));
    layers.transfer_sim.push(r);
    if (r.status === 'blocked') add('transfer_blocked', `Token ${r.symbol || t} cannot be transferred in simulation: ${r.reason}. You could buy it and never move it.`, { token: t });
    if (r.status === 'taxed') add('transfer_tax', `Token ${r.symbol || t} keeps ${r.tax_pct}% of every transfer.`, { token: t });
  }

  // policy layer (agent Safe)
  if (opts.policyRules) for (const p of opts.policyRules) add(p.id, p.message);

  let verdict = 'pass';
  for (const r of rules) if (ORDER[r.level] > ORDER[verdict]) verdict = r.level;
  const reason = rules.filter(r => r.level === verdict && verdict !== 'pass').map(r => r.message)[0]
    || (sim.ok ? 'Simulated on the latest block, no rule triggered.' : '');
  return { verdict, reason, rules, explanation: ex.plain, intent, decoded: ex.decoded, simulation: sim, layers, fail_closed: true };
}

async function contractLayer(chain, addr, add) {
  const out = { address: addr };
  const [ver, slots, code] = await Promise.all([
    verification(chain, addr).catch(e => ({ complete: false, error: e.message })),
    rpcBatch(chain, [['eth_getStorageAt', [addr, IMPL_SLOT, 'latest']], ['eth_getStorageAt', [addr, BEACON_SLOT, 'latest']], ['eth_getStorageAt', [addr, ADMIN_SLOT, 'latest']], ['eth_call', [{ to: addr, data: '0x8da5cb5b' }, 'latest']]]).catch(() => null),
    getCode(chain, addr).catch(() => ''),
  ]);
  out.verified = !!ver.verified; out.verified_by = ver.source || null;
  if (!ver.complete) add('verification_unknown', `Could not check if ${short(addr)} is verified.`);
  else if (!ver.verified) add('unverified_contract', `${short(addr)} has no verified source on Sourcify${chain.explorerApi ? ' or the explorer' : ''}.`);
  if (slots) {
    const impl = slots[0].result && hexToBig(slots[0].result) !== 0n ? '0x' + slots[0].result.slice(-40) : null;
    const beacon = slots[1].result && hexToBig(slots[1].result) !== 0n ? '0x' + slots[1].result.slice(-40) : null;
    if (impl || beacon) { out.proxy = { implementation: impl, beacon }; add('upgradeable_proxy', `${short(addr)} is an upgradeable proxy. Its admin can change what the code does.`); }
    const owner = slots[3].result && slots[3].result.length === 66 && hexToBig(slots[3].result) !== 0n ? '0x' + slots[3].result.slice(-40) : null;
    out.owner = owner;
    const priv = PRIV.filter(([, s]) => code.includes('63' + s)).map(([n]) => n);
    if (owner && priv.length) { out.privileged = priv; add('owner_privileges', `${short(addr)} has an owner who can call ${priv.slice(0, 3).join(', ')}.`); }
  }
  if (code.startsWith('0x363d3d373d3d3d363d73')) out.minimal_proxy_of = '0x' + code.slice(22, 62);
  try {
    const age = await contractAge(chain, addr, 72);
    out.age = age;
    if (age.fresh) add('fresh_contract', `${short(addr)} was deployed less than 72 hours ago.`);
  } catch (e) { add('age_unknown', `Could not check the age of ${short(addr)}.`); }
  return out;
}

const short = a => a.slice(0, 6) + '…' + a.slice(-4);

// find the balance mapping slot, then simulate a transfer out of a holder
export async function transferSim(chain, token) {
  const meta = await tokenMeta(chain, token);
  if (!meta.is_erc20) return { token, status: 'skipped', reason: 'not an ERC-20' };
  const amount = 10n ** BigInt(Math.min(meta.decimals || 18, 30)) * 1000n;
  const amtHex = '0x' + amount.toString(16).padStart(64, '0');
  const keys = [];
  for (let s = 0; s < 12; s++) {
    keys.push(keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [HOLDER, BigInt(s)])));
    keys.push(keccak256(encodeAbiParameters([{ type: 'uint256' }, { type: 'address' }], [BigInt(s), HOLDER])));
  }
  const balData = encodeFunctionData({ abi: ERC20, functionName: 'balanceOf', args: [HOLDER] });
  const res = await rpcBatch(chain, keys.map(k => ['eth_call', [{ to: token, data: balData }, 'latest', { [token]: { stateDiff: { [k]: amtHex } } }]]));
  const idx = res.findIndex(r => r.result && r.result !== '0x' && hexToBig(r.result) === amount);
  if (idx < 0) return { token, symbol: meta.symbol, status: 'skipped', reason: 'balance slot not found' };
  const ov = { [token]: { stateDiff: { [keys[idx]]: amtHex } }, [HOLDER]: { balance: toHex(10n ** 20n) } };
  const send = amount / 2n;
  const call = { from: HOLDER, to: token, data: encodeFunctionData({ abi: ERC20, functionName: 'transfer', args: [RECEIVER, send] }) };
  try {
    const r = await rpc(chain, 'eth_call', [call, 'latest', ov]);
    if (r && r.length === 66 && hexToBig(r) === 0n) return { token, symbol: meta.symbol, status: 'blocked', reason: 'transfer returned false' };
  } catch (e) {
    if (e.rpc) return { token, symbol: meta.symbol, status: 'blocked', reason: (e.message || 'reverted').slice(0, 120) };
    throw e;
  }
  if (chain.trace.length) {
    try {
      const tr = await rpc(chain, 'debug_traceCall', [call, 'latest', { tracer: 'callTracer', tracerConfig: { withLog: true }, stateOverrides: ov }], { urls: chain.trace });
      let got = 0n;
      (function w(f) { for (const l of f.logs || []) { const t = l.topics || []; if (t[0] === '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef' && t.length === 3 && ('0x' + t[2].slice(26)).toLowerCase() === RECEIVER) got += hexToBig(l.data); } for (const c of f.calls || []) w(c); })(tr);
      if (got < send) {
        const pct = Number((send - got) * 10000n / send) / 100;
        if (pct >= 1) return { token, symbol: meta.symbol, status: 'taxed', tax_pct: pct };
      }
    } catch { }
  }
  return { token, symbol: meta.symbol, status: 'ok', slot: idx >> 1, layout: idx % 2 ? 'vyper' : 'solidity' };
}
