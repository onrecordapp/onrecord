// /watch: alerts for a Safe that uses the canonical AllowanceModule. A cron trigger reads new module
// and Safe logs every minute (one eth_getLogs per chain and kind) and messages every chat watching that Safe.
import { parseAbi, decodeEventLog, toEventSelector } from 'viem';
import { CHAINS, SAFE } from '../src/chains.js';
import { rpc, hexToBig } from '../src/rpc.js';
import { safeState, allowanceInfo } from '../src/allowance.js';
import { tokenMeta } from '../src/meta.js';
import { metaGet, metaSet } from '../src/kv.js';
import { fmtUnits } from '../src/util.js';
import { esc, short, link } from './tg.js';

const ZERO = '0x0000000000000000000000000000000000000000';
export const AM_EVENTS = parseAbi([
  'event AddDelegate(address indexed safe, address delegate)',
  'event RemoveDelegate(address indexed safe, address delegate)',
  'event ExecuteAllowanceTransfer(address indexed safe, address delegate, address token, address to, uint96 value, uint16 nonce)',
  'event SetAllowance(address indexed safe, address delegate, address token, uint96 allowanceAmount, uint16 resetTime)',
  'event ResetAllowance(address indexed safe, address delegate, address token)',
  'event DeleteAllowance(address indexed safe, address delegate, address token)',
]);
export const AM_TOPICS = AM_EVENTS.map(e => toEventSelector(e));
// Safe 1.4.1 indexes the module, Safe 1.3.0 does not: both topics are the same, decode by hand
export const MODULE_TOPICS = { enabled: toEventSelector('event EnabledModule(address module)'), disabled: toEventSelector('event DisabledModule(address module)') };

const PREFER = ['elysium', 'robinhood', 'hyperevm', 'base', 'arbitrum', 'ethereum'];
const RANGE = { elysium: 600, hyperevm: 600, base: 300, arbitrum: 2400, robinhood: 6000, ethereum: 50 };
const MAX_LAG = 20; // ranges; further behind than this, skip ahead and say so in the log
const pad = a => '0x' + a.slice(2).toLowerCase().padStart(64, '0');

export async function listWatches(env, chatId) {
  const { results } = await env.DB.prepare('SELECT chain, safe FROM tg_watch WHERE chat_id = ? ORDER BY created').bind(String(chatId)).all();
  return results || [];
}

export async function addWatch(env, chatId, safe, chainKey, limit) {
  const chains = chainKey ? [CHAINS[chainKey]] : PREFER.map(k => CHAINS[k]);
  const states = await Promise.all(chains.map(c => safeState(c, safe).then(s => ({ c, s })).catch(() => ({ c, s: null }))));
  const safes = states.filter(x => x.s && x.s.is_safe);
  if (!safes.length) {
    const unreachable = states.filter(x => !x.s).map(x => x.c.name);
    return { text: `No Safe at <code>${esc(safe)}</code> on ${chainKey ? esc(CHAINS[chainKey].name) : 'any supported chain'}.${unreachable.length ? ' Could not reach: ' + esc(unreachable.join(', ')) + '.' : ''} Watch works for a Safe smart account.` };
  }
  const have = await listWatches(env, chatId);
  const lines = [];
  let added = 0;
  for (const { c, s } of safes) {
    if (have.some(w => w.chain === c.key && w.safe === safe)) { lines.push(`Already watching on ${esc(c.name)}.`); continue; }
    if (have.length + added >= limit) { lines.push(`Limit of ${limit} watched Safes reached. Remove one with /unwatch.`); break; }
    const others = await env.DB.prepare('SELECT COUNT(*) n FROM tg_watch WHERE chain = ?').bind(c.key).first();
    if (!(await metaGet(env, 'tgw:cur:' + c.key)) || !(others && others.n)) await metaSet(env, 'tgw:cur:' + c.key, String(Number(hexToBig(await rpc(c, 'eth_blockNumber', [])))));
    await env.DB.prepare('INSERT OR IGNORE INTO tg_watch (chat_id, chain, safe, created) VALUES (?, ?, ?, ?)').bind(String(chatId), c.key, safe, Math.floor(Date.now() / 1000)).run();
    added++;
    lines.push(`Watching on ${esc(c.name)}. ${s.module_enabled ? await summary(c, safe) : 'The AllowanceModule is not on yet, so no agent can spend from it. You will get a message when it is turned on.'}`);
  }
  return { text: [`<b>Safe</b> <code>${esc(safe)}</code>`, ...lines, '', 'You get a message for agent spends, a used-up limit, and when an agent or a limit is added, changed or removed. Checked about once a minute.'].join('\n') };
}

async function summary(chain, safe) {
  try {
    let a = await allowanceInfo(chain, safe);
    if (!a.delegates || !a.delegates.length) a = await allowanceInfo(chain, safe); // one retry: a failed read also looks empty
    if (!a.delegates || !a.delegates.length) return 'No agent found on the module right now.';
    const parts = [];
    for (const d of a.delegates.slice(0, 5)) for (const r of d.allowances.filter(x => x.limit !== '0').slice(0, 3)) parts.push(`agent ${short(d.agent)}: ${r.left} of ${r.limit} ${r.symbol} left`);
    return parts.length ? 'Now: ' + esc(parts.join('; ')) + '.' : 'Agents have no allowance set.';
  } catch { return ''; }
}

export async function removeWatch(env, chatId, safe, chainKey) {
  const q = chainKey ? env.DB.prepare('DELETE FROM tg_watch WHERE chat_id = ? AND safe = ? AND chain = ?').bind(String(chatId), safe, chainKey)
    : env.DB.prepare('DELETE FROM tg_watch WHERE chat_id = ? AND safe = ?').bind(String(chatId), safe);
  const r = await q.run();
  return r.meta && r.meta.changes ? `Stopped watching <code>${esc(safe)}</code>.` : 'That Safe is not on your list. See /list.';
}

async function tokenLabel(chain, token) {
  if (!token || token.toLowerCase() === ZERO) return { symbol: chain.native, decimals: 18 };
  const m = await tokenMeta(chain, token).catch(() => null);
  return { symbol: (m && m.symbol) || short(token), decimals: m && m.decimals != null ? Number(m.decimals) : 18 };
}

const period = min => Number(min) === 0 ? 'one-time' : Number(min) % 60 === 0 ? `every ${Number(min) / 60} h` : `every ${Number(min)} min`;

// one log -> message text (or null to skip)
export async function describe(chain, log, deps = {}) {
  const info = deps.allowanceInfo || allowanceInfo;
  const txl = link(chain.explorer + '/tx/' + log.transactionHash, 'Transaction');
  if (log.kind === 'module') {
    const safe = log.address.toLowerCase();
    const mod = log.topics.length > 1 ? '0x' + log.topics[1].slice(26) : '0x' + (log.data || '').slice(26, 66);
    if (mod.toLowerCase() !== SAFE.allowanceModule.toLowerCase()) return null;
    const on = log.topics[0] === MODULE_TOPICS.enabled;
    return { safe, text: `<b>${on ? 'Agent limits turned on' : 'Agent limits turned off'}</b> · ${esc(chain.name)}\nSafe <code>${esc(safe)}</code>\n${on ? 'The AllowanceModule is now enabled on this Safe.' : 'The AllowanceModule was disabled. No agent can spend from this Safe now.'}\n${txl}` };
  }
  let ev; try { ev = decodeEventLog({ abi: AM_EVENTS, data: log.data, topics: log.topics }); } catch { return null; }
  const a = ev.args; const safe = a.safe.toLowerCase();
  const head = (t) => `<b>${t}</b> · ${esc(chain.name)}\nSafe <code>${esc(safe)}</code>`;
  switch (ev.eventName) {
    case 'ExecuteAllowanceTransfer': {
      const t = await tokenLabel(chain, a.token);
      let left = null, limit = null, used = false, low = false;
      try {
        const st = await info(chain, safe, a.delegate, a.token.toLowerCase() === ZERO ? 'native' : a.token);
        const row = st.delegates && st.delegates[0] && st.delegates[0].allowances[0];
        if (row) { left = row.left; limit = row.limit; used = row.left_raw === '0'; const n = v => Number(String(v).replace(/,/g, '')); low = !used && n(row.left) <= n(row.limit) * 0.1; }
      } catch { }
      const title = used ? 'Agent limit used up' : low ? 'Agent spend, limit almost used' : 'Agent spend';
      return { safe, text: `${head(title)}\nAgent <code>${esc(short(a.delegate))}</code> sent ${esc(fmtUnits(a.value, t.decimals))} ${esc(t.symbol)} to <code>${esc(short(a.to))}</code>.${left !== null ? `\nLeft now: ${esc(left)} of ${esc(limit)} ${esc(t.symbol)}.` : ''}${used ? '\nFurther spends are rejected by the module until the allowance resets or the owner raises it.' : ''}\n${txl}` };
    }
    case 'SetAllowance': {
      const t = await tokenLabel(chain, a.token);
      return { safe, text: `${head('Agent limit set')}\nAgent <code>${esc(short(a.delegate))}</code> can spend ${esc(fmtUnits(a.allowanceAmount, t.decimals))} ${esc(t.symbol)}, ${period(a.resetTime)}.\n${txl}` };
    }
    case 'DeleteAllowance': {
      const t = await tokenLabel(chain, a.token);
      return { safe, text: `${head('Agent limit removed')}\nAgent <code>${esc(short(a.delegate))}</code> can no longer spend ${esc(t.symbol)} from this Safe.\n${txl}` };
    }
    case 'ResetAllowance': {
      const t = await tokenLabel(chain, a.token);
      return { safe, text: `${head('Agent limit reset')}\nThe spent amount of agent <code>${esc(short(a.delegate))}</code> for ${esc(t.symbol)} was reset to zero by the owner.\n${txl}` };
    }
    case 'AddDelegate': return { safe, text: `${head('Agent added')}\nAgent <code>${esc(a.delegate)}</code> was added to the AllowanceModule.\n${txl}` };
    case 'RemoveDelegate': return { safe, text: `${head('Agent removed')}\nAgent <code>${esc(short(a.delegate))}</code> was removed. It cannot spend from this Safe any more.\n${txl}` };
  }
  return null;
}

async function getLogs(chain, filter) {
  return rpc(chain, 'eth_getLogs', [filter]);
}

// called by the cron trigger
export async function poll(env, sender, deps = {}) {
  const report = [];
  const { results } = await env.DB.prepare('SELECT chat_id, chain, safe FROM tg_watch').all();
  const byChain = {};
  for (const w of results || []) (byChain[w.chain] ||= []).push(w);
  for (const [key, ws] of Object.entries(byChain)) {
    const chain = CHAINS[key]; if (!chain) continue;
    const r = { chain: key, watches: ws.length };
    try {
      const latest = Number(hexToBig(await rpc(chain, 'eth_blockNumber', [])));
      let from = Number(await metaGet(env, 'tgw:cur:' + key) || latest) + 1;
      const range = RANGE[key] || 500;
      if (from > latest) { r.idle = true; report.push(r); continue; }
      if (!deps.noSkip && latest - from > range * MAX_LAG) { r.skipped = latest - range - from; from = latest - range; }
      const to = Math.min(latest, from + range - 1);
      const safes = [...new Set(ws.map(w => w.safe))];
      const logs = [];
      for (let i = 0; i < safes.length; i += 100) {
        const part = safes.slice(i, i + 100);
        const [am, mod] = await Promise.all([
          getLogs(chain, { address: SAFE.allowanceModule, fromBlock: '0x' + from.toString(16), toBlock: '0x' + to.toString(16), topics: [AM_TOPICS, part.map(pad)] }),
          getLogs(chain, { address: part, fromBlock: '0x' + from.toString(16), toBlock: '0x' + to.toString(16), topics: [[MODULE_TOPICS.enabled, MODULE_TOPICS.disabled]] }),
        ]);
        logs.push(...am, ...mod.map(l => ({ ...l, kind: 'module' })));
      }
      logs.sort((x, y) => Number(hexToBig(x.blockNumber) - hexToBig(y.blockNumber)) || Number(hexToBig(x.logIndex) - hexToBig(y.logIndex)));
      // at most MAX_EVENTS per tick, cut at a block boundary so nothing in a block is skipped
      const MAX_EVENTS = 25;
      let batch = logs, cursor = to;
      if (logs.length > MAX_EVENTS) {
        const cut = Number(hexToBig(logs[MAX_EVENTS].blockNumber));
        batch = logs.filter(l => Number(hexToBig(l.blockNumber)) < cut);
        if (batch.length) cursor = cut - 1;
        else { batch = logs.filter(l => Number(hexToBig(l.blockNumber)) === cut); cursor = cut; }
      }
      let sent = 0;
      for (const l of batch) {
        const d = await describe(chain, l, deps).catch(() => null);
        if (!d) continue;
        for (const w of ws.filter(w => w.safe === d.safe)) {
          const s = await sender.send(w.chat_id, d.text);
          if (s && (s.status === 403 || /chat not found|bot was blocked|user is deactivated/i.test(s.description || ''))) await env.DB.prepare('DELETE FROM tg_watch WHERE chat_id = ?').bind(String(w.chat_id)).run();
          sent++;
        }
      }
      await metaSet(env, 'tgw:cur:' + key, String(cursor));
      Object.assign(r, { from, to: cursor, logs: logs.length, sent });
    } catch (e) { r.error = String(e.message || e).slice(0, 120); }
    report.push(r);
  }
  return report;
}
