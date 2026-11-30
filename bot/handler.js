// Routes one Telegram update. `sender` sends replies (or collects them in tests).
import { rateLimit } from '../src/db.js';
import { runCheck, parseInput } from './check.js';
import { addWatch, removeWatch, listWatches } from './watch.js';
import { limitsFor, holderEnabled } from './config.js';
import { CHAINS } from '../src/chains.js';
import { esc } from './tg.js';

const HELP = [
  '<b>ONRECORD</b> checks what you are about to sign.',
  '',
  '<b>Check</b>',
  'Send an address, a token or contract, or a transaction hash (an explorer link works too). Add a chain name if you know it:',
  '<code>/check 0x… elysium</code>',
  'The bot simulates it on the latest block, runs the risk checks and answers PASS, WARN or BLOCK with the reason. Every check leaves a public record.',
  '',
  '<b>Agent wallet alerts</b>',
  '<code>/watch 0xSafe…</code> sends a message when an agent spends from the Safe allowance, uses up its limit, or when an agent or a limit is added, changed or removed.',
  '<code>/unwatch 0xSafe…</code> stops it. /list shows your Safes.',
  '',
  'Chains: Elysium, Robinhood Chain, HyperEVM, Ethereum, Base, Arbitrum.',
  'The bot never asks for keys or seed phrases and never signs. A pass is a hint, not a guarantee.',
].join('\n');

const START = 'Send an address, a contract or a transaction hash and get PASS, WARN or BLOCK with the reason.\n\nAgent wallet alerts: <code>/watch 0xSafe…</code>\n\n/help for details.';

export function parseCommand(text, botName) {
  const m = /^\/([a-zA-Z_]+)(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]*))?$/.exec((text || '').trim());
  if (!m) return null;
  if (m[2] && botName && m[2].toLowerCase() !== botName.toLowerCase()) return { cmd: null, other: true };
  return { cmd: m[1].toLowerCase(), arg: (m[3] || '').trim() };
}

export async function handleUpdate(env, update, sender, origin) {
  const msg = update.message || update.edited_message || update.channel_post;
  if (!msg || typeof msg.text !== 'string' || !msg.chat) return { skipped: 'no text message' };
  const chatId = msg.chat.id;
  const isPrivate = msg.chat.type === 'private';
  const text = msg.text.slice(0, 2000);
  const c = parseCommand(text, env.TG_BOT_NAME);
  if (c && c.other) return { skipped: 'command for another bot' };
  const lim = await limitsFor(env, chatId);

  let cmd = c ? c.cmd : null, arg = c ? c.arg : text;
  if (!c) {
    // in groups only answer commands; in private chats a bare address or hash is a check
    if (!isPrivate) return { skipped: 'group text' };
    const p = parseInput(text);
    if (!p.hash && !p.address) { await sender.send(chatId, START); return { cmd: 'fallback' }; }
    cmd = 'check';
  }

  switch (cmd) {
    case 'start': await sender.send(chatId, START); return { cmd };
    case 'help': await sender.send(chatId, HELP); return { cmd };
    case 'check': {
      const rl = await rateLimit(env, 'tg:' + chatId, lim.checks_per_min);
      if (!rl.ok) { await sender.send(chatId, `Up to ${lim.checks_per_min} checks a minute. Try again in a minute.`); return { cmd, limited: true }; }
      await sender.typing(chatId);
      let out;
      try { out = await runCheck(env, arg, origin); }
      catch (e) { out = { text: 'The check could not finish right now, so there is no verdict. Try again in a minute.' }; }
      await sender.send(chatId, out.text);
      return { cmd, verdict: out.verdict || null };
    }
    case 'watch': {
      const p = parseInput(arg);
      if (!p.address) { await sender.send(chatId, 'Send the Safe address: <code>/watch 0xSafe… elysium</code>'); return { cmd }; }
      await sender.typing(chatId);
      let out;
      try { out = await addWatch(env, chatId, p.address, p.chain, lim.watches); }
      catch (e) { out = { text: 'Could not read the Safe right now. Try again in a minute.' }; }
      await sender.send(chatId, out.text);
      return { cmd };
    }
    case 'unwatch': {
      const p = parseInput(arg);
      if (!p.address) { await sender.send(chatId, 'Send the Safe address: <code>/unwatch 0xSafe…</code>'); return { cmd }; }
      await sender.send(chatId, await removeWatch(env, chatId, p.address, p.chain));
      return { cmd };
    }
    case 'list': {
      const ws = await listWatches(env, chatId);
      await sender.send(chatId, ws.length ? '<b>Watched Safes</b>\n' + ws.map(w => `<code>${esc(w.safe)}</code> · ${esc(CHAINS[w.chain] ? CHAINS[w.chain].name : w.chain)}`).join('\n') + `\n\n${ws.length} of ${lim.watches}.` : 'No Safes watched. Add one with <code>/watch 0xSafe…</code>');
      return { cmd };
    }
    case 'holder': {
      await sender.send(chatId, holderEnabled(env) ? 'Holder limits for the bot open soon.' : 'Holder limits open after the token is live.');
      return { cmd };
    }
    default:
      if (isPrivate) await sender.send(chatId, 'Unknown command. /help');
      return { cmd: 'unknown' };
  }
}
