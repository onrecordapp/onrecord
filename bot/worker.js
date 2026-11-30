// Telegram bot Worker: webhook (POST /__tg/hook with the secret token header) and a cron trigger for /watch.
import { handleUpdate } from './handler.js';
import { poll } from './watch.js';
import { makeSender } from './tg.js';
import { safeEq } from '../src/util.js';

const HOOK = '/__tg/hook';
const notFound = () => new Response('Not found', { status: 404, headers: { 'x-robots-tag': 'noindex, nofollow' } });

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname !== HOOK || req.method !== 'POST') return notFound();
    const sec = req.headers.get('x-telegram-bot-api-secret-token') || '';
    if (!env.TG_SECRET || !safeEq(sec, env.TG_SECRET)) return new Response('forbidden', { status: 403 });
    let update; try { update = await req.json(); } catch { return new Response('bad request', { status: 400 }); }
    const origin = env.PUBLIC_ORIGIN || 'https://' + url.hostname;
    // test mode: same checks, replies come back in the response instead of going to Telegram
    const test = req.headers.get('x-onrecord-test') || '';
    if (env.TG_TEST_KEY && test && safeEq(test, env.TG_TEST_KEY)) {
      const replies = [];
      const r = await handleUpdate(env, update, makeSender(env, replies), origin).catch(e => ({ error: String(e.message || e) }));
      return Response.json({ result: r, replies });
    }
    ctx.waitUntil(handleUpdate(env, update, makeSender(env), origin).catch(e => console.log('update error', String(e && e.message || e).slice(0, 200))));
    return new Response('ok');
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(poll(env, makeSender(env)).then(r => console.log('poll', JSON.stringify(r))).catch(e => console.log('poll error', String(e && e.message || e).slice(0, 200))));
  },
};
