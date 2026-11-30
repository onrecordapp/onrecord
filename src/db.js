import { canonical, sha256hex, randId } from './util.js';

export const HOUR = 3600;

export async function payloadHash(chain, tx) {
  return sha256hex(canonical({ chain: chain.key, from: tx.from ? tx.from.toLowerCase() : null, to: tx.to ? tx.to.toLowerCase() : null, value: String(BigInt(tx.value || 0)), data: (tx.data || '0x').toLowerCase() }));
}

// the record hash is reproducible from the public fields (see /verify)
export function recordBody(r) {
  return { v: 1, id: r.id, ts: r.ts, chain: r.chain, kind: r.kind, target: r.target || null, verdict: r.verdict, rules: [...r.rules].sort(), payload_hash: r.payload_hash };
}

export async function addRecord(env, { chain, kind, tx, verdict, rules, summary, source }) {
  const ts = Math.floor(Date.now() / 1000);
  const r = { id: 'r_' + randId(14), ts, chain: chain.key, kind, target: tx.to ? tx.to.toLowerCase() : null, verdict, rules: [...new Set(rules)], payload_hash: await payloadHash(chain, tx) };
  r.hash = await sha256hex(canonical(recordBody(r)));
  await env.DB.prepare('INSERT INTO records (id,ts,hour,chain,kind,target,verdict,rules,summary,payload_hash,hash,source) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(r.id, r.ts, Math.floor(ts / HOUR), r.chain, kind, r.target, verdict, JSON.stringify(r.rules.sort()), (summary || '').slice(0, 300), r.payload_hash, r.hash, source || 'api').run();
  finalizeHours(env).catch(() => { });
  return r;
}

export function rowToRecord(x) {
  if (!x) return null;
  return { id: x.id, ts: x.ts, hour: x.hour, chain: x.chain, kind: x.kind, target: x.target, verdict: x.verdict, rules: JSON.parse(x.rules), summary: x.summary, payload_hash: x.payload_hash, hash: x.hash, source: x.source, tx_hash: x.tx_hash || null, tx_status: x.tx_status || null };
}

export async function getRecord(env, idOrHash) {
  const k = String(idOrHash || '').trim().toLowerCase();
  const x = await env.DB.prepare('SELECT * FROM records WHERE id = ? OR hash = ? LIMIT 1').bind(k, k.replace(/^0x/, '')).first();
  return rowToRecord(x);
}

export async function feed(env, { verdict, chain, source, limit = 50, before }) {
  const w = []; const b = [];
  if (verdict && verdict !== 'all') { w.push('verdict = ?'); b.push(verdict); }
  if (chain && chain !== 'all') { w.push('chain = ?'); b.push(chain); }
  if (source === 'live') w.push("source != 'demo'");
  else if (source && source !== 'all') { w.push('source = ?'); b.push(source); }
  if (before) { w.push('ts < ?'); b.push(Number(before)); }
  const sql = 'SELECT * FROM records' + (w.length ? ' WHERE ' + w.join(' AND ') : '') + ' ORDER BY ts DESC, id DESC LIMIT ?';
  b.push(Math.max(1, Math.min(100, Number(limit) || 50)));
  const { results } = await env.DB.prepare(sql).bind(...b).all();
  return results.map(rowToRecord);
}

export async function stats(env) {
  const { results } = await env.DB.prepare("SELECT verdict, source, chain, COUNT(*) n FROM records GROUP BY verdict, source, chain").all();
  const out = { total: 0, by_verdict: { pass: 0, warn: 0, block: 0 }, by_chain: {}, by_source: {}, with_tx: 0 };
  for (const r of results) { out.total += r.n; out.by_verdict[r.verdict] = (out.by_verdict[r.verdict] || 0) + r.n; out.by_chain[r.chain] = (out.by_chain[r.chain] || 0) + r.n; out.by_source[r.source] = (out.by_source[r.source] || 0) + r.n; }
  const t = await env.DB.prepare('SELECT COUNT(*) n FROM records WHERE tx_hash IS NOT NULL').first();
  out.with_tx = t?.n || 0;
  const first = await env.DB.prepare('SELECT MIN(ts) t FROM records').first();
  out.since = first?.t || null;
  return out;
}

// hourly digest: root = sha256(hashes of that hour in (ts,id) order joined by "\n"),
// digest = sha256(prev + ":" + hour + ":" + count + ":" + root), chained over non-empty hours
export async function finalizeHours(env) {
  const cur = Math.floor(Date.now() / 1000 / HOUR);
  const last = await env.DB.prepare('SELECT hour, digest FROM digests ORDER BY hour DESC LIMIT 1').first();
  const { results } = await env.DB.prepare('SELECT DISTINCT hour FROM records WHERE hour < ? AND hour > ? ORDER BY hour LIMIT 48').bind(cur, last ? last.hour : -1).all();
  let prev = last ? last.digest : '0'.repeat(64);
  for (const { hour } of results) {
    const { results: rows } = await env.DB.prepare('SELECT hash FROM records WHERE hour = ? ORDER BY ts, id').bind(hour).all();
    const root = await sha256hex(rows.map(r => r.hash).join('\n'));
    const digest = await sha256hex(`${prev}:${hour}:${rows.length}:${root}`);
    await env.DB.prepare('INSERT OR IGNORE INTO digests (hour,count,root,prev,digest,created) VALUES (?,?,?,?,?,?)').bind(hour, rows.length, root, prev, digest, Math.floor(Date.now() / 1000)).run();
    prev = digest;
  }
}

export async function digests(env, limit = 48) {
  await finalizeHours(env).catch(() => { });
  const { results } = await env.DB.prepare('SELECT * FROM digests ORDER BY hour DESC LIMIT ?').bind(Math.min(500, limit)).all();
  return results.map(d => ({ ...d, hour_start: d.hour * HOUR }));
}

export async function digestFor(env, hour) {
  await finalizeHours(env).catch(() => { });
  const d = await env.DB.prepare('SELECT * FROM digests WHERE hour = ?').bind(hour).first();
  const { results } = await env.DB.prepare('SELECT hash FROM records WHERE hour = ? ORDER BY ts, id').bind(hour).all();
  return { digest: d ? { ...d, hour_start: d.hour * HOUR } : null, hashes: results.map(r => r.hash), final: !!d };
}

export async function rateLimit(env, key, limit) {
  const min = Math.floor(Date.now() / 60000);
  const k = key + ':' + min;
  const r = await env.DB.prepare('INSERT INTO rl (k,n,exp) VALUES (?,1,?) ON CONFLICT(k) DO UPDATE SET n = n + 1 RETURNING n').bind(k, (min + 2) * 60).first();
  if (Math.random() < 0.01) env.DB.prepare('DELETE FROM rl WHERE exp < ?').bind(Math.floor(Date.now() / 1000)).run().catch(() => { });
  const n = r?.n || 1;
  return { ok: n <= limit, remaining: Math.max(0, limit - n) };
}
