export async function metaGet(env, k) {
  const r = await env.DB.prepare('SELECT v FROM meta WHERE k = ?').bind(k).first();
  return r ? r.v : null;
}
export async function metaSet(env, k, v) {
  await env.DB.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, String(v)).run();
}
// true at most once per `sec` seconds for key k
export async function throttle(env, k, sec) {
  const now = Math.floor(Date.now() / 1000);
  const r = await env.DB.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v WHERE CAST(meta.v AS INTEGER) <= ? RETURNING v').bind(k, String(now), now - sec).first();
  return !!r;
}
