import { json, canonical, sha256hex } from './util.js';
import { callTool, TOOLS, about, getChains, VERSION } from './tools.js';
import { loadSign, submitted, newNonce, tierCheck, checkAndRecord, brief, txOut } from './actions.js';
import { feed, getRecord, recordBody, digests, digestFor, stats, HOUR } from './db.js';
import { CHAIN_LIST, SAFE, UserError, getChain } from './chains.js';
import { openapi } from './openapi.js';
import { DEMOS } from './demos.js';

const demoCache = new Map();

export async function handleApi(req, env, url, origin) {
  const p = url.pathname.replace(/^\/api\/v1/, '').replace(/^\/api/, '') || '/';
  const q = Object.fromEntries(url.searchParams);
  const body = req.method === 'POST' ? await req.json().catch(() => { throw new UserError('body must be JSON'); }) : null;
  const G = req.method === 'GET', P = req.method === 'POST';
  let m;

  if (G && p === '/health') { const c = await getChains(); return json({ ok: c.every(x => x.ok), version: VERSION, chains: c, time: Math.floor(Date.now() / 1000) }); }
  if (G && p === '/config') return json(config(origin));
  if (G && p === '/about') return json(about(origin));
  if (G && p === '/openapi.json') return json(openapi(origin));
  if (G && p === '/tools') return json({ tools: TOOLS });
  if (G && p === '/chains') return json({ chains: await getChains() });
  if (G && p === '/balance') return json(await callTool(env, origin, 'get_balance', q, 'api'));
  if (G && p === '/tokens') return json(await callTool(env, origin, 'get_tokens', { ...q, tokens: q.tokens ? q.tokens.split(',') : [] }, 'api'));
  if (G && p === '/tx') return json(await callTool(env, origin, 'get_tx', q, 'api'));
  if (G && p === '/safe') return json(await callTool(env, origin, 'get_safe', q, 'api'));
  if (G && p === '/policy') return json(await callTool(env, origin, 'get_policy', q, 'api'));
  if (P && p === '/policy') return json(await callTool(env, origin, 'set_policy', body, 'api'));
  if (P && p === '/simulate') return json(await callTool(env, origin, 'simulate_tx', body, 'api'));
  if (P && p === '/explain') return json(await callTool(env, origin, 'explain_tx', body, 'api'));
  if (P && (p === '/risk_check' || p === '/risk')) return json(await callTool(env, origin, 'risk_check', body, 'api'));
  if (P && p === '/prepare') return json(await callTool(env, origin, 'prepare_tx', body, 'api'));
  if (P && p === '/agent_wallet_plan') return json(await callTool(env, origin, 'agent_wallet_plan', body, 'api'));
  if (P && p === '/nonce') return json(await newNonce(env));
  if (P && p === '/tier') return json(await tierCheck(env, body));
  if (G && p === '/records') return json({ records: await feed(env, q) });
  if (G && p === '/stats') return json(await stats(env));
  if (G && p === '/digests') return json({ digests: await digests(env, Number(q.limit) || 48), rule: 'root = sha256(record hashes of the hour, ordered by time then id, joined by newline); digest = sha256(prev + ":" + hour + ":" + count + ":" + root)' });
  if (G && (m = p.match(/^\/digests\/(\d+)$/))) return json(await digestFor(env, Number(m[1])));
  if (G && (m = p.match(/^\/records\/([A-Za-z0-9_]+)$/))) { const r = await getRecord(env, m[1]); return r ? json(r) : json({ error: 'record not found' }, 404); }
  if (P && (m = p.match(/^\/records\/([A-Za-z0-9_]+)\/submitted$/))) return json(await submitted(env, m[1], body?.tx_hash));
  if (G && (m = p.match(/^\/verify\/([A-Za-z0-9_x]+)$/))) return json(await verify(env, m[1]));
  if (G && (m = p.match(/^\/sign\/(.+)$/))) return json(await loadSign(env, decodeURIComponent(m[1])));
  if (G && (m = p.match(/^\/demo\/(\d+)$/))) return json(await demo(env, Number(m[1])));
  if (G && p === '/demo') return json({ demos: DEMOS.map((d, i) => ({ i, label: d.label, chain: d.chain })) });
  return json({ error: 'not found', see: origin + '/api/v1/openapi.json' }, 404);
}

export function config(origin) {
  return {
    version: VERSION,
    chains: CHAIN_LIST.map(c => ({ key: c.key, id: c.id, name: c.name, native: c.native, explorer: c.explorer, trace: c.trace.length > 0 })),
    features: { mcp: true, rest: true, simulate: true, explain: true, risk_check: true, signing_links: true, agent_safe: true, gateway_policies: true, public_record: true, hourly_digest: true, holder_tier: false, onchain_anchor: false, swaps: false, private_sends: false, copy_trading: false },
    limits: { requests_per_minute: 60, signing_link_minutes: 30, policy_max_days: 365 },
    safe: SAFE, mcp: origin + '/mcp',
  };
}

async function verify(env, k) {
  const r = await getRecord(env, k);
  if (!r) return { found: false };
  const body = recordBody(r);
  const recomputed = await sha256hex(canonical(body));
  const d = await digestFor(env, r.hour);
  return { found: true, record: r, body, canonical: canonical(body), recomputed_hash: recomputed, hash_ok: recomputed === r.hash, hour: r.hour, hour_start: r.hour * HOUR, digest: d.digest, hour_hashes: d.hashes, included: d.hashes.includes(r.hash), final: d.final };
}

async function demo(env, i) {
  const d = DEMOS[i];
  if (!d) throw new UserError('no such demo');
  const hit = demoCache.get(i);
  if (hit && hit.exp > Date.now()) return { ...hit.v, cached: true };
  const chain = getChain(d.chain);
  const tx = { ...d.tx, value: BigInt(d.tx.value || 0) };
  const r = await checkAndRecord(env, chain, tx, { kind: 'risk_check', source: 'demo' });
  const v = { label: d.label, chain: chain.key, verdict: r.verdict, reason: r.reason, explanation: r.explanation, rules: r.rules, simulation: brief(r.simulation), record: r.record, tx: txOut(chain, tx), at: Math.floor(Date.now() / 1000) };
  demoCache.set(i, { v, exp: Date.now() + 120000 });
  return v;
}
