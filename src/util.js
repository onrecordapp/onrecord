import { UserError } from './chains.js';

export function json(obj, status = 200, extra = {}) {
  return new Response(JSON.stringify(obj, null, 0), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS, ...extra },
  });
}
export const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type, accept, mcp-protocol-version, mcp-session-id, x-onrecord-tier, x-payment',
  'access-control-expose-headers': 'mcp-protocol-version, x-ratelimit-remaining, x-payment-response',
};

export function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  return '{' + Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
}

export async function sha256hex(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}

export async function hmac(secret, msg) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg));
  return b64u(new Uint8Array(sig));
}
export function b64u(bytes) {
  let s = ''; for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function randId(n = 12) {
  const a = crypto.getRandomValues(new Uint8Array(n));
  const abc = '0123456789abcdefghijkmnpqrstuvwxyz';
  return [...a].map(x => abc[x % abc.length]).join('');
}
export function safeEq(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

// untrusted strings from chain (token names etc.) are trimmed and stripped
export function clean(s, max = 40) {
  if (typeof s !== 'string') return s;
  return s.replace(/[\u0000-\u001f\u007f<>`]/g, '').slice(0, max);
}

export function fmtUnits(raw, decimals = 18, maxFrac = 6) {
  const neg = raw < 0n; let v = neg ? -raw : raw;
  const base = 10n ** BigInt(decimals);
  const int = v / base; let frac = (v % base).toString().padStart(decimals, '0').slice(0, maxFrac).replace(/0+$/, '');
  const intS = int.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (neg ? '-' : '') + intS + (frac ? '.' + frac : '');
}
export function parseUnits(s, decimals = 18) {
  if (typeof s === 'number') s = String(s);
  if (typeof s !== 'string' || !/^\d+(\.\d+)?$/.test(s.trim())) throw new UserError('amount must be a decimal number like "0.25"');
  const [i, f = ''] = s.trim().split('.');
  if (f.length > decimals) throw new UserError('too many decimals for this asset (max ' + decimals + ')');
  return BigInt(i) * 10n ** BigInt(decimals) + BigInt((f + '0'.repeat(decimals)).slice(0, decimals) || '0');
}
export const MAX_UINT = (1n << 256n) - 1n;
