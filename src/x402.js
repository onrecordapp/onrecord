import { rpc, rpcBatch, hexToBig, isAddress } from './rpc.js';
import { getChain } from './chains.js';
import { json, parseUnits, fmtUnits } from './util.js';

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

export function x402Config(env) {
  if (!env.X402_PAY_TO || !isAddress(env.X402_PAY_TO)) return null;
  const chain = getChain(env.X402_CHAIN || 'elysium');
  const price = parseUnits(env.X402_PRICE_NATIVE || '0.0001', 18);
  const token = env.TOKEN_ADDRESS && isAddress(env.TOKEN_ADDRESS) && env.X402_PRICE_TOKEN ? {
    address: env.TOKEN_ADDRESS.toLowerCase(), chain: getChain(env.TOKEN_CHAIN || env.X402_CHAIN || 'elysium'),
    decimals: Number(env.TOKEN_DECIMALS || 18), price: parseUnits(env.X402_PRICE_TOKEN, Number(env.TOKEN_DECIMALS || 18)),
    discount_bps: Number(env.X402_TOKEN_DISCOUNT_BPS || 0),
  } : null;
  const exact = env.X402_FACILITATOR_URL && env.X402_EXACT_ASSET && env.X402_EXACT_NETWORK ? {
    url: env.X402_FACILITATOR_URL.replace(/\/$/, ''), asset: env.X402_EXACT_ASSET, network: env.X402_EXACT_NETWORK,
    amount: env.X402_EXACT_AMOUNT || '10000', name: env.X402_EXACT_NAME || 'USD Coin', version: env.X402_EXACT_VERSION || '2',
  } : null;
  return { payTo: env.X402_PAY_TO.toLowerCase(), chain, price, token, exact, maxAge: Number(env.X402_MAX_AGE || 86400) };
}

export function requirements(c, resource, description) {
  const accepts = [{
    scheme: 'onchain-tx', network: c.chain.key, chainId: c.chain.id, asset: 'native', maxAmountRequired: c.price.toString(),
    payTo: c.payTo, resource, description, mimeType: 'application/json', maxTimeoutSeconds: c.maxAge,
    extra: { symbol: c.chain.native, decimals: 18, price: fmtUnits(c.price, 18) + ' ' + c.chain.native, calls_per_payment: 'floor(value / price)', how: 'Send the amount to payTo, then repeat the request with header X-PAYMENT = base64(JSON {"x402Version":1,"scheme":"onchain-tx","network":"' + c.chain.key + '","payload":{"txHash":"0x…"}}). One transaction buys floor(value / price) calls.' },
  }];
  if (c.token) accepts.push({
    scheme: 'onchain-tx', network: c.token.chain.key, chainId: c.token.chain.id, asset: c.token.address, maxAmountRequired: c.token.price.toString(),
    payTo: c.payTo, resource, description: description + ' (paid in the project token)', mimeType: 'application/json', maxTimeoutSeconds: c.maxAge,
    extra: { decimals: c.token.decimals, price: fmtUnits(c.token.price, c.token.decimals), discount_bps: c.token.discount_bps, calls_per_payment: 'floor(amount / price)' },
  });
  if (c.exact) accepts.push({
    scheme: 'exact', network: c.exact.network, asset: c.exact.asset, maxAmountRequired: c.exact.amount, payTo: c.payTo, resource, description,
    mimeType: 'application/json', maxTimeoutSeconds: 300, extra: { name: c.exact.name, version: c.exact.version },
  });
  return accepts;
}

export function paymentRequired(c, resource, description, error) {
  return json({ x402Version: 1, error: error || 'payment required', accepts: requirements(c, resource, description) }, 402);
}

function decodeHeader(h) {
  try { return JSON.parse(atob(h.trim())); } catch { }
  try { return JSON.parse(h); } catch { }
  return null;
}

async function verifyTx(c, p) {
  const txHash = String(p?.payload?.txHash || '').toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(txHash)) return { ok: false, error: 'payload.txHash must be a 32-byte hex hash' };
  const chain = c.token && p.network === c.token.chain.key ? c.token.chain : c.chain;
  if (p.network && p.network !== chain.key) return { ok: false, error: 'wrong network: pay on ' + chain.key };
  const [tx, rc] = await rpcBatch(chain, [['eth_getTransactionByHash', [txHash]], ['eth_getTransactionReceipt', [txHash]]]);
  if (!tx.result || !rc.result) return { ok: false, error: 'transaction not found or not mined yet' };
  const isToken = !!c.token && chain.key === c.token.chain.key && ((tx.result.to || '').toLowerCase() === c.token.address || (p.asset || '').toLowerCase() === c.token.address);
  if (rc.result.status !== '0x1') return { ok: false, error: 'transaction failed' };
  const blk = await rpc(chain, 'eth_getBlockByNumber', [rc.result.blockNumber, false]);
  const age = Date.now() / 1000 - Number(hexToBig(blk.timestamp));
  if (age > c.maxAge) return { ok: false, error: 'payment is older than ' + c.maxAge + ' seconds' };
  const payer = (tx.result.from || '').toLowerCase();
  if (!isToken) {
    if ((tx.result.to || '').toLowerCase() !== c.payTo) return { ok: false, error: 'transaction does not pay payTo' };
    const value = hexToBig(tx.result.value);
    const credits = Number(value / c.price);
    if (credits < 1) return { ok: false, error: 'amount below the price per call' };
    return { ok: true, txHash, chain: chain.key, asset: 'native', amount: value.toString(), credits, payer };
  }
  const want = '0x' + c.payTo.slice(2).padStart(64, '0');
  let amount = 0n;
  for (const l of rc.result.logs || []) if ((l.address || '').toLowerCase() === c.token.address && l.topics?.[0] === TRANSFER && (l.topics[2] || '').toLowerCase() === want) amount += hexToBig(l.data);
  const credits = Number(amount / c.token.price);
  if (credits < 1) return { ok: false, error: 'token amount to payTo below the price per call' };
  return { ok: true, txHash, chain: chain.key, asset: c.token.address, amount: amount.toString(), credits, payer };
}

async function viaFacilitator(c, p, resource, description) {
  const req = requirements(c, resource, description).find(a => a.scheme === 'exact');
  const body = JSON.stringify({ x402Version: 1, paymentPayload: p, paymentRequirements: req });
  const h = { 'content-type': 'application/json' };
  const v = await (await fetch(c.exact.url + '/verify', { method: 'POST', headers: h, body, signal: AbortSignal.timeout(10000) })).json();
  if (!v.isValid) return { ok: false, error: 'facilitator rejected payment: ' + (v.invalidReason || 'invalid') };
  const s = await (await fetch(c.exact.url + '/settle', { method: 'POST', headers: h, body, signal: AbortSignal.timeout(30000) })).json();
  if (!s.success) return { ok: false, error: 'settlement failed: ' + (s.errorReason || 'unknown') };
  return { ok: true, txHash: (s.transaction || s.txHash || '').toLowerCase() || 'facilitator:' + Date.now(), chain: c.exact.network, asset: c.exact.asset, amount: c.exact.amount, credits: 1, payer: (s.payer || v.payer || '').toLowerCase() };
}

// verifies an X-PAYMENT header and spends one call. Returns {ok, remaining, ...} or {ok:false, error}
export async function spend(env, c, header, resource, description) {
  const p = decodeHeader(header || '');
  if (!p || p.x402Version !== 1) return { ok: false, error: 'X-PAYMENT must be base64 JSON with x402Version 1' };
  if (p.scheme === 'onchain-tx') {
    const key = String(p?.payload?.txHash || '').toLowerCase();
    const row = /^0x[0-9a-f]{64}$/.test(key) ? await env.DB.prepare('SELECT * FROM payments WHERE tx = ?').bind(key).first() : null;
    if (row) {
      const u = await env.DB.prepare('UPDATE payments SET used = used + 1 WHERE tx = ? AND used < credits RETURNING credits - used AS remaining').bind(key).first();
      if (!u) return { ok: false, error: 'this payment has no calls left' };
      return { ok: true, txHash: key, remaining: u.remaining, payer: row.payer };
    }
    const v = await verifyTx(c, p);
    if (!v.ok) return v;
    const ins = await env.DB.prepare('INSERT OR IGNORE INTO payments (tx, chain, payer, asset, amount, credits, used, created) VALUES (?,?,?,?,?,?,1,?) RETURNING credits - used AS remaining').bind(v.txHash, v.chain, v.payer, v.asset, v.amount, v.credits, Math.floor(Date.now() / 1000)).first();
    if (!ins) return spend(env, c, header, resource, description);
    return { ok: true, txHash: v.txHash, remaining: ins.remaining, payer: v.payer };
  }
  if (p.scheme === 'exact' && c.exact) {
    const v = await viaFacilitator(c, p, resource, description);
    if (!v.ok) return v;
    await env.DB.prepare('INSERT OR IGNORE INTO payments (tx, chain, payer, asset, amount, credits, used, created) VALUES (?,?,?,?,?,1,1,?)').bind(v.txHash, v.chain, v.payer, v.asset, v.amount, Math.floor(Date.now() / 1000)).run();
    return { ok: true, txHash: v.txHash, remaining: 0, payer: v.payer };
  }
  return { ok: false, error: 'unsupported payment scheme' };
}

export function paymentResponseHeader(s) {
  return btoa(JSON.stringify({ success: true, transaction: s.txHash, payer: s.payer, remaining: s.remaining }));
}
