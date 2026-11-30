// Telegram bot tests.
//   node test/bot.mjs                 unit tests (in-memory D1, live public RPC for checks)
//   node test/bot.mjs <base>          also sends simulated updates to <base>/__tg/hook
//                                     (needs TG_SECRET and TG_TEST_KEY in env; replies come back in the response, nothing goes to Telegram)
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { encodeEventTopics, encodeAbiParameters } from 'viem';
import { parseInput } from '../bot/check.js';
import { parseCommand, handleUpdate } from '../bot/handler.js';
import { describe, AM_EVENTS, MODULE_TOPICS, poll } from '../bot/watch.js';
import { makeSender } from '../bot/tg.js';
import { CHAINS, SAFE } from '../src/chains.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) pass++; else fail++; console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : ' ' + extra)); };

// minimal D1 over node:sqlite
function d1() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => { const r = db.prepare(sql).run(...args); return { meta: { changes: r.changes } }; },
  });
  return { prepare: sql => stmt(sql), raw: db };
}

const SAFE_ADDR = '0x1234567890abcdef1234567890abcdef12345678';
const AGENT = '0x00000000000000000000000000000000000000aa';
const TO = '0x00000000000000000000000000000000000000bb';
const ZERO = '0x0000000000000000000000000000000000000000';
const TXH = '0x' + 'ab'.repeat(32);

// ---- parsing
{
  const p1 = parseInput('0x5555555555555555555555555555555555555555 hyperevm');
  ok('parse address + chain', p1.address === '0x5555555555555555555555555555555555555555' && p1.chain === 'hyperevm');
  const p2 = parseInput('https://basescan.org/tx/' + TXH);
  ok('parse explorer tx link -> base', p2.hash === TXH && p2.chain === 'base');
  const p3 = parseInput('check ' + TXH + ' on montra');
  ok('parse alias montra -> elysium', p3.chain === 'elysium');
  ok('parse nothing', !parseInput('hello').address && !parseInput('hello').hash);
  ok('parse 0x41 hex is not an address', !parseInput('0x' + 'a'.repeat(41)).address);
  ok('cmd plain', JSON.stringify(parseCommand('/check 0xabc')) === JSON.stringify({ cmd: 'check', arg: '0xabc' }));
  ok('cmd with bot name', parseCommand('/watch@onrecordapp_bot 0x1', 'onrecordapp_bot').cmd === 'watch');
  ok('cmd for another bot ignored', parseCommand('/watch@other_bot 0x1', 'onrecordapp_bot').other === true);
}

// ---- event descriptions
{
  const chain = CHAINS.elysium;
  const mk = (name, args) => {
    const ev = AM_EVENTS.find(e => e.name === name);
    const topics = encodeEventTopics({ abi: [ev], eventName: name, args: { safe: args.safe } });
    const rest = ev.inputs.filter(i => !i.indexed);
    return { address: SAFE.allowanceModule, topics, data: encodeAbiParameters(rest, rest.map(i => args[i.name])), transactionHash: TXH, blockNumber: '0x1', logIndex: '0x0' };
  };
  const full = { allowanceInfo: async () => ({ delegates: [{ allowances: [{ left: '0', limit: '0.1', left_raw: '0' }] }] }) };
  const some = { allowanceInfo: async () => ({ delegates: [{ allowances: [{ left: '0.04', limit: '0.1', left_raw: '40000000000000000' }] }] }) };
  let d = await describe(chain, mk('ExecuteAllowanceTransfer', { safe: SAFE_ADDR, delegate: AGENT, token: ZERO, to: TO, value: 6n * 10n ** 16n, nonce: 1 }), some);
  ok('spend message', d && d.safe === SAFE_ADDR && /Agent spend/.test(d.text) && /0\.06 HYPE/.test(d.text) && /Left now: 0\.04 of 0\.1 HYPE/.test(d.text), d && d.text);
  d = await describe(chain, mk('ExecuteAllowanceTransfer', { safe: SAFE_ADDR, delegate: AGENT, token: ZERO, to: TO, value: 4n * 10n ** 16n, nonce: 2 }), full);
  ok('limit used up message', /Agent limit used up/.test(d.text) && /rejected by the module/.test(d.text), d.text);
  d = await describe(chain, mk('SetAllowance', { safe: SAFE_ADDR, delegate: AGENT, token: ZERO, allowanceAmount: 10n ** 17n, resetTime: 1440 }));
  ok('set allowance message', /Agent limit set/.test(d.text) && /0\.1 HYPE, every 24 h/.test(d.text), d.text);
  d = await describe(chain, mk('DeleteAllowance', { safe: SAFE_ADDR, delegate: AGENT, token: ZERO }));
  ok('delete allowance message', /Agent limit removed/.test(d.text));
  d = await describe(chain, mk('RemoveDelegate', { safe: SAFE_ADDR, delegate: AGENT }));
  ok('remove delegate message', /Agent removed/.test(d.text));
  d = await describe(chain, mk('AddDelegate', { safe: SAFE_ADDR, delegate: AGENT }));
  ok('add delegate message', /Agent added/.test(d.text));
  d = await describe(chain, mk('ResetAllowance', { safe: SAFE_ADDR, delegate: AGENT, token: ZERO }));
  ok('reset allowance message', /Agent limit reset/.test(d.text));
  const modOff = { kind: 'module', address: SAFE_ADDR, topics: [MODULE_TOPICS.disabled, '0x' + SAFE.allowanceModule.slice(2).toLowerCase().padStart(64, '0')], data: '0x', transactionHash: TXH, blockNumber: '0x1', logIndex: '0x0' };
  d = await describe(chain, modOff);
  ok('module disabled (1.4.1 indexed)', /turned off/.test(d.text));
  const modOn130 = { kind: 'module', address: SAFE_ADDR, topics: [MODULE_TOPICS.enabled], data: '0x' + SAFE.allowanceModule.slice(2).toLowerCase().padStart(64, '0'), transactionHash: TXH, blockNumber: '0x1', logIndex: '0x0' };
  d = await describe(chain, modOn130);
  ok('module enabled (1.3.0 not indexed)', /turned on/.test(d.text));
  const otherMod = { ...modOn130, data: '0x' + 'cd'.repeat(32) };
  ok('other module ignored', (await describe(chain, otherMod)) === null);
  ok('no html injection in messages', !/<script/.test(d.text));
}

// ---- handler with in-memory D1
{
  const DB = d1();
  const env = { DB, TG_BOT_NAME: 'onrecordapp_bot', SITE_LIVE: '0' };
  const upd = (text, chat = { id: 42, type: 'private' }) => ({ update_id: 1, message: { message_id: 1, chat, text } });
  const run = async (text, chat) => { const out = []; const r = await handleUpdate(env, upd(text, chat), makeSender(env, out), 'https://example.test'); return { r, out }; };

  let x = await run('/start');
  ok('/start replies', x.out.length === 1 && /PASS, WARN or BLOCK/.test(x.out[0].text));
  x = await run('/help');
  ok('/help lists watch and chains', /\/watch/.test(x.out[0].text) && /Elysium, Robinhood Chain, HyperEVM, Ethereum, Base, Arbitrum/.test(x.out[0].text));
  x = await run('hello');
  ok('plain text -> start hint', /\/help/.test(x.out[0].text));
  x = await run('hello', { id: -100, type: 'supergroup' });
  ok('group plain text ignored', x.out.length === 0);
  x = await run('/check');
  ok('/check without arg explains', /Send an address/.test(x.out[0].text));
  x = await run('/nope');
  ok('unknown command', /Unknown command/.test(x.out[0].text));

  // live checks on public RPCs
  x = await run('0x5555555555555555555555555555555555555555 hyperevm');
  ok('check known token on HyperEVM (pass/warn, not block)', ['pass', 'warn'].includes(x.r.verdict) && /HyperEVM/.test(x.out[0].text) && /Token WHYPE/.test(x.out[0].text), x.out[0] && x.out[0].text);
  x = await run('0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73 robinhood');
  ok('check WETH on Robinhood Chain', ['pass', 'warn'].includes(x.r.verdict) && /Robinhood Chain/.test(x.out[0].text) && /WETH/.test(x.out[0].text), x.out[0] && x.out[0].text);
  x = await run('/check 0x000000000000000000000000000000000000dEaD');
  ok('check wallet address -> answered with explorer link', /Wallet/.test(x.out[0].text) && /Explorer/.test(x.out[0].text) && x.r.verdict, x.out[0] && x.out[0].text);
  const rec = DB.raw.prepare("SELECT COUNT(*) n FROM records WHERE source = 'telegram'").get().n;
  ok('checks leave public records (source telegram)', rec >= 2, String(rec));
  ok('record shown as id while site hidden', /Public record: <code>r_/.test(x.out[0].text));
  x = await run('/check ' + '0x' + '12'.repeat(32) + ' base');
  ok('unknown tx hash -> not found', /not found/i.test(x.out[0].text), x.out[0].text);

  // watch flow against a real Safe on Elysium, if one is configured for the test
  x = await run('/watch 0x5555555555555555555555555555555555555555 hyperevm');
  ok('/watch a non-Safe is refused', /No Safe/.test(x.out[0].text), x.out[0].text);
  if (process.env.TEST_SAFE) {
    const [safe, chain] = process.env.TEST_SAFE.split(':');
    x = await run(`/watch ${safe} ${chain || ''}`);
    ok('/watch a real Safe', /Watching on/.test(x.out[0].text), x.out[0].text);
    x = await run('/list');
    ok('/list shows it', x.out[0].text.includes(safe.toLowerCase()));
    const sent = [];
    const rep = await poll(env, makeSender(env, sent));
    ok('poll runs without error', rep.every(r => !r.error), JSON.stringify(rep));
    if (process.env.TEST_REPLAY_BLOCK) {
      // replay a block with a real module event: cursor just before it, then one poll tick
      env.DB.raw.prepare('UPDATE meta SET v = ? WHERE k = ?').run(String(Number(process.env.TEST_REPLAY_BLOCK) - 1), 'tgw:cur:' + chain);
      const got = [];
      const rep2 = await poll(env, makeSender(env, got), { noSkip: true });
      ok('poll replays a real on-chain event into a message', got.length >= 1 && String(got[0].chat_id) === '42' && /Safe/.test(got[0].text), JSON.stringify(rep2));
      if (got[0]) console.log('---\n' + got[0].text);
    }
    x = await run(`/unwatch ${safe}`);
    ok('/unwatch removes it', /Stopped watching/.test(x.out[0].text));
    x = await run('/list');
    ok('/list empty', /No Safes watched/.test(x.out[0].text));
  }
  // rate limit
  env.DB.raw.exec("INSERT INTO rl (k,n,exp) VALUES ('tg:7:" + Math.floor(Date.now() / 60000) + "', 6, 9999999999)");
  const o = []; await handleUpdate(env, upd('/check 0x5555555555555555555555555555555555555555', { id: 7, type: 'private' }), makeSender(env, o));
  ok('per-chat rate limit', /checks a minute/.test(o[0].text));
}

// ---- deployed endpoint
const base = process.argv[2];
if (base) {
  const hook = base.replace(/\/$/, '') + '/__tg/hook';
  const post = (body, headers = {}) => fetch(hook, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const auth = { 'x-telegram-bot-api-secret-token': process.env.TG_SECRET, 'x-onrecord-test': process.env.TG_TEST_KEY };
  const u = (text, id = 9001) => ({ update_id: Date.now(), message: { message_id: 1, chat: { id, type: 'private' }, date: 0, text } });
  ok('prod: no secret -> 403', (await post(u('/start'))).status === 403);
  ok('prod: wrong secret -> 403', (await post(u('/start'), { 'x-telegram-bot-api-secret-token': 'x'.repeat(40) })).status === 403);
  ok('prod: GET -> 404', (await fetch(hook)).status === 404);
  ok('prod: other path -> not the bot', (await fetch(base.replace(/\/$/, '') + '/__tg/other', { method: 'POST' })).status === 404);
  const j = async t => (await post(u(t), auth)).json();
  let r = await j('/start'); ok('prod: /start', /PASS, WARN or BLOCK/.test(r.replies[0]?.text || ''), JSON.stringify(r));
  r = await j('/help'); ok('prod: /help', /\/watch/.test(r.replies[0]?.text || ''));
  r = await j('/check 0x5555555555555555555555555555555555555555 hyperevm'); ok('prod: check token', ['pass', 'warn'].includes(r.result.verdict), JSON.stringify(r).slice(0, 400));
  console.log('---\n' + (r.replies[0]?.text || ''));
  if (process.env.TEST_TX) { r = await j('/check ' + process.env.TEST_TX); ok('prod: check tx', !!r.result.verdict, JSON.stringify(r).slice(0, 400)); console.log('---\n' + (r.replies[0]?.text || '')); }
  if (process.env.TEST_ADDR) { r = await j('/check ' + process.env.TEST_ADDR); ok('prod: check address', !!r.result.verdict, JSON.stringify(r).slice(0, 400)); console.log('---\n' + (r.replies[0]?.text || '')); }
  r = await j('/watch 0x5555555555555555555555555555555555555555 hyperevm'); ok('prod: /watch non-Safe refused', /No Safe/.test(r.replies[0]?.text || ''));
  if (process.env.TEST_SAFE) {
    const [safe, chain] = process.env.TEST_SAFE.split(':');
    r = await j(`/watch ${safe} ${chain || ''}`); ok('prod: /watch real Safe', /Watching on/.test(r.replies[0]?.text || ''), JSON.stringify(r).slice(0, 400)); console.log('---\n' + (r.replies[0]?.text || ''));
    r = await j('/list'); ok('prod: /list', (r.replies[0]?.text || '').includes(safe.toLowerCase()));
    r = await j(`/unwatch ${safe}`); ok('prod: /unwatch', /Stopped watching/.test(r.replies[0]?.text || ''));
  }
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
