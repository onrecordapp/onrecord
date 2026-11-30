// Telegram Bot API helpers. The token comes from a Worker secret and is never logged.
export const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const short = a => a ? a.slice(0, 6) + '…' + a.slice(-4) : '';
export const link = (url, text) => `<a href="${esc(url)}">${esc(text)}</a>`;

export async function tgCall(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
  });
  let j = null; try { j = await r.json(); } catch { }
  return { status: r.status, ok: !!(j && j.ok), description: j && j.description, result: j && j.result };
}

// a sender that talks to Telegram, or collects replies when testing
export function makeSender(env, collect) {
  return {
    typing: chatId => collect ? Promise.resolve() : tgCall(env, 'sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => { }),
    send: async (chatId, text) => {
      if (collect) { collect.push({ chat_id: chatId, text }); return { ok: true }; }
      return tgCall(env, 'sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
    },
  };
}
