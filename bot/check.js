// /check: an address, a contract or a transaction hash, on one chain or found on any supported chain.
import { CHAINS, CHAIN_LIST } from '../src/chains.js';
import { rpcBatch, hexToBig } from '../src/rpc.js';
import { riskCheck, transferSim, RULES } from '../src/risk.js';
import { tokenMeta, getCode } from '../src/meta.js';
import { addRecord } from '../src/db.js';
import { fmtUnits } from '../src/util.js';
import { esc, short, link } from './tg.js';

const ORDER = { pass: 0, info: 0, warn: 1, block: 2 };
const PREFER = ['elysium', 'robinhood', 'hyperevm', 'base', 'arbitrum', 'ethereum'];
const HOSTS = Object.fromEntries(CHAIN_LIST.map(c => [new URL(c.explorer).hostname, c.key]));
const WORDS = { elysium: 'elysium', montra: 'elysium', '99901': 'elysium', hyperevm: 'hyperevm', hyperliquid: 'hyperevm', hype: 'hyperevm', '999': 'hyperevm', ethereum: 'ethereum', eth: 'ethereum', mainnet: 'ethereum', '1': 'ethereum', base: 'base', '8453': 'base', arbitrum: 'arbitrum', arb: 'arbitrum', '42161': 'arbitrum', robinhood: 'robinhood', rh: 'robinhood', hood: 'robinhood', '4663': 'robinhood' };

// pull a tx hash or address and an optional chain out of free text or an explorer link
export function parseInput(text) {
  const t = String(text || '');
  const hash = (t.match(/0x[0-9a-fA-F]{64}/) || [])[0] || null;
  const address = hash ? null : ((t.match(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/) || [])[0] || null);
  let chain = null;
  for (const m of t.matchAll(/https?:\/\/([^/\s]+)/g)) if (HOSTS[m[1].toLowerCase()]) chain = HOSTS[m[1].toLowerCase()];
  if (!chain) {
    const rest = t.replace(/0x[0-9a-fA-F]+/g, ' ').replace(/https?:\/\/\S+/g, ' ').toLowerCase();
    for (const w of rest.split(/[^a-z0-9]+/)) if (w && WORDS[w]) { chain = WORDS[w]; break; }
  }
  return { hash, address: address ? address.toLowerCase() : null, chain };
}

function verdictOf(rules) {
  let v = 'pass';
  for (const r of rules) if (ORDER[r.level] > ORDER[v]) v = r.level;
  return v;
}

async function findTx(hash, chainKey) {
  const list = chainKey ? [CHAINS[chainKey]] : PREFER.map(k => CHAINS[k]);
  const res = await Promise.all(list.map(c => rpcBatch(c, [['eth_getTransactionByHash', [hash]], ['eth_getTransactionReceipt', [hash]]]).then(r => ({ c, r })).catch(() => ({ c, r: null }))));
  for (const k of PREFER) { const x = res.find(y => y.c.key === k && y.r && y.r[0].result); if (x) return { chain: x.c, tx: x.r[0].result, rc: x.r[1].result }; }
  return { chain: null, failed: res.filter(x => !x.r).map(x => x.c.name) };
}

async function findAddress(address, chainKey) {
  if (chainKey) return { chain: CHAINS[chainKey], also: [] };
  const res = await Promise.all(PREFER.map(k => getCode(CHAINS[k], address).then(code => ({ k, code })).catch(() => ({ k, code: null }))));
  const withCode = res.filter(x => x.code && x.code !== '0x').map(x => x.k);
  if (withCode.length) return { chain: CHAINS[withCode[0]], also: withCode.slice(1) };
  return { chain: CHAINS.elysium, also: [], eoaEverywhere: true };
}

export async function runCheck(env, text, origin) {
  const p = parseInput(text);
  if (!p.hash && !p.address) return { text: 'Send an address, a contract or a transaction hash, for example:\n<code>/check 0x… elysium</code>\nChain is optional: Elysium, Robinhood, HyperEVM, Ethereum, Base or Arbitrum.' };
  return p.hash ? checkTx(env, p, origin) : checkAddress(env, p, origin);
}

function render({ verdict, title, chain, lines, rules, explorer, record, origin, live }) {
  const head = { pass: 'PASS', warn: 'WARN', block: 'BLOCK' }[verdict];
  const out = [`<b>${head}</b> · ${esc(chain.name)}`, esc(title)];
  for (const l of lines) if (l) out.push(l);
  const firing = rules.filter(r => r.level !== 'info');
  if (firing.length) {
    out.push('');
    out.push(verdict === 'pass' ? 'Notes:' : 'Why:');
    for (const r of firing.slice(0, 6)) out.push(`- ${esc(r.message)}`);
  } else out.push('', 'No rule triggered on the latest block.');
  out.push('', link(explorer, 'Explorer'));
  if (record) out.push(live && origin ? link(origin + '/record/' + record.id, 'Public record ' + record.id) : `Public record: <code>${esc(record.id)}</code>`);
  out.push('<i>A pass is a hint, not a guarantee. Nothing was signed or sent.</i>');
  return out.join('\n');
}

async function record(env, chain, kind, tx, verdict, rules, summary) {
  try { return await addRecord(env, { chain, kind, tx, verdict, rules: rules.map(r => r.id), summary, source: 'telegram' }); } catch { return null; }
}

async function checkAddress(env, p, origin) {
  const found = await findAddress(p.address, p.chain);
  const chain = found.chain;
  const tx = { to: p.address, value: 0n, data: '0x' };
  const r = await riskCheck(chain, tx);
  // a call with no data says nothing about an address, so its revert is not a finding
  const rules = r.rules.filter(x => x.id !== 'would_revert');
  const code = await getCode(chain, p.address).catch(() => null);
  const isContract = code && code !== '0x';
  const lines = [];
  let title;
  if (isContract) {
    const m = await tokenMeta(chain, p.address).catch(() => null);
    if (m && m.is_erc20) {
      title = `Token ${m.symbol || ''}${m.name ? ' (' + m.name + ')' : ''} ${p.address}`.replace(/\s+/g, ' ');
      const curated = chain.tokens.some(t => t[0].toLowerCase() === p.address);
      if (!curated) {
        const s = await transferSim(chain, p.address).catch(e => ({ status: 'skipped', reason: e.message }));
        if (s.status === 'blocked') rules.push({ id: 'transfer_blocked', level: RULES.transfer_blocked, message: `Holders cannot transfer this token in simulation: ${s.reason}. You could buy it and never move it.` });
        else if (s.status === 'taxed') rules.push({ id: 'transfer_tax', level: RULES.transfer_tax, message: `The token keeps ${s.tax_pct}% of every transfer.` });
        else if (s.status === 'ok') lines.push('Transfer test: a holder can move it in simulation.');
        else lines.push('Transfer test: skipped (' + esc(s.reason || 'not available') + ').');
      } else lines.push('A well-known token on this chain.');
    } else {
      title = `Contract ${p.address}`;
    }
    const c = (r.layers.contracts || [])[0];
    if (c) {
      lines.push(`Source: ${c.verified ? 'verified' + (c.verified_by ? ' (' + esc(c.verified_by) + ')' : '') : 'not verified'}.`);
      if (c.proxy) lines.push('Upgradeable proxy.');
      if (c.owner) lines.push(`Owner: <code>${esc(c.owner)}</code>`);
    }
  } else {
    title = `Wallet ${p.address}`;
    const b = await rpcBatch(chain, [['eth_getBalance', [p.address, 'latest']], ['eth_getTransactionCount', [p.address, 'latest']]]).catch(() => null);
    if (b && b[0].result) lines.push(`Plain wallet, no contract code. Balance ${fmtUnits(hexToBig(b[0].result), 18)} ${chain.native}, ${Number(hexToBig(b[1].result || '0x0'))} sent transactions.`);
    if (found.eoaEverywhere && !p.chain) lines.push('No contract at this address on any supported chain, shown for Elysium.');
  }
  if (found.also.length) lines.push(`Also has code on: ${found.also.map(k => CHAINS[k].name).join(', ')}. Add the chain name to check there.`);
  const verdict = verdictOf(rules);
  const rec = await record(env, chain, 'address_check', tx, verdict, rules, title);
  return { verdict, text: render({ verdict, title, chain, lines, rules, explorer: chain.explorer + '/address/' + p.address, record: rec, origin, live: env.SITE_LIVE === '1' }) };
}

async function checkTx(env, p, origin) {
  const f = await findTx(p.hash, p.chain);
  if (!f.chain) return { text: `Transaction not found${p.chain ? ' on ' + esc(CHAINS[p.chain].name) : ' on any supported chain'}.${f.failed && f.failed.length ? ' Could not reach: ' + esc(f.failed.join(', ')) + '.' : ''}` };
  const { chain, tx, rc } = f;
  const call = { from: tx.from, to: tx.to, value: hexToBig(tx.value), data: tx.input };
  const r = await riskCheck(chain, call);
  const rules = r.rules.filter(x => !(x.id === 'would_revert'));
  const status = rc ? (rc.status === '0x1' ? 'succeeded' : 'failed') : 'pending';
  const lines = [
    `Status: ${status}${tx.blockNumber ? ' in block ' + Number(hexToBig(tx.blockNumber)) : ''}.`,
    `From <code>${esc(short(tx.from))}</code> to ${tx.to ? '<code>' + esc(short(tx.to)) + '</code>' : 'a new contract'}, value ${fmtUnits(hexToBig(tx.value), 18)} ${chain.native}.`,
    r.explanation ? 'What it does: ' + esc(r.explanation) : '',
    r.simulation && r.simulation.ok && r.simulation.reverted ? 'Run again on the latest block it would revert' + (r.simulation.revert_reason ? ': ' + esc(r.simulation.revert_reason) : '') + '.' : '',
  ];
  const verdict = verdictOf(rules);
  const rec = await record(env, chain, 'tx_check', call, verdict, rules, r.explanation);
  return { verdict, text: render({ verdict, title: 'Transaction ' + short(p.hash), chain, lines, rules, explorer: chain.explorer + '/tx/' + p.hash, record: rec, origin, live: env.SITE_LIVE === '1' }) };
}
