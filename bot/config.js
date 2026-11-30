// Limits per Telegram chat. Holder perks are a hook for after the token launch:
// set TOKEN_ADDRESS and TIER_MIN (same settings as the site) and fill tg_holder for a chat
// once its wallet signature is checked; until then every chat gets the free limits.
export const FREE = { checks_per_min: 6, watches: 5 };
export const HOLDER = { checks_per_min: 30, watches: 25 };

export function holderEnabled(env) {
  return !!(env.TOKEN_ADDRESS && /^0x[0-9a-fA-F]{40}$/.test(env.TOKEN_ADDRESS) && Number(env.TIER_MIN) > 0);
}

export async function limitsFor(env, chatId) {
  if (!holderEnabled(env)) return { ...FREE, tier: 'free' };
  const r = await env.DB.prepare('SELECT until FROM tg_holder WHERE chat_id = ?').bind(String(chatId)).first().catch(() => null);
  return r && r.until > Date.now() / 1000 ? { ...HOLDER, tier: 'holder' } : { ...FREE, tier: 'free' };
}
