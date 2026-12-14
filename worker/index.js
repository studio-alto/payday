import { buildPushHTTPRequest } from '@pushforge/builder';

// Push reminders for Payday. All this server knows about a person is what it takes to
// ring their phone: the browser's push subscription and the times to ring. No names,
// no amounts — the text of each notification is put together on the phone
// (public/push-sw.js) from data that never leaves it.

const ADMIN_CONTACT = 'mailto:hola.studioalto@gmail.com';
const MAX_TIMES = 200;
const MAX_BODY = 20000;
// A reminder that couldn't go out on time is still worth sending for a few hours.
export const CATCH_UP_MS = 6 * 3600 * 1000;
// Free plan: 50 subrequests per run, and each send costs three (read, push, write).
const BATCH = 15;
// Only real browser push services, so these routes can't be used to make the Worker
// call arbitrary URLs.
const PUSH_HOSTS = [/(^|\.)push\.apple\.com$/, /^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/];

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export function isValidSubscription(sub) {
  if (!sub || typeof sub.endpoint !== 'string' || !sub.keys?.p256dh || !sub.keys?.auth) return false;
  try {
    const url = new URL(sub.endpoint);
    return url.protocol === 'https:' && PUSH_HOSTS.some((host) => host.test(url.hostname));
  } catch {
    return false;
  }
}

// KV keys are capped at 512 bytes and endpoints can be long, so the key is a hash.
async function keyFor(endpoint) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function send(env, subscription, payload) {
  return buildPushHTTPRequest({
    privateJWK: JSON.parse(env.VAPID_PRIVATE_KEY),
    subscription,
    message: { payload, adminContact: ADMIN_CONTACT, options: { ttl: CATCH_UP_MS / 1000, urgency: 'high' } },
  }).then(({ endpoint, headers, body }) => fetch(endpoint, { method: 'POST', headers, body }));
}

// The next time goes in the key's metadata, so the cron can tell who is due from the
// listing alone and only reads those.
async function save(env, key, subscription, times) {
  if (times.length === 0) return env.PAYDAY_PUSH.delete(key);
  return env.PAYDAY_PUSH.put(key, JSON.stringify({ subscription, times }), { metadata: { next: times[0] } });
}

async function handleApi(request, env, path) {
  if (request.method !== 'POST') return json({ ok: false, error: 'method' }, 405);
  const origin = request.headers.get('Origin');
  if (origin && origin !== new URL(request.url).origin) return json({ ok: false, error: 'origin' }, 403);
  if (!env.PAYDAY_PUSH || !env.VAPID_PRIVATE_KEY) return json({ ok: false, error: 'not configured' }, 503);

  const text = await request.text();
  if (text.length > MAX_BODY) return json({ ok: false, error: 'too large' }, 413);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ ok: false, error: 'invalid JSON' }, 400);
  }
  const { subscription } = body || {};
  if (!isValidSubscription(subscription)) return json({ ok: false, error: 'subscription' }, 400);
  const key = await keyFor(subscription.endpoint);
  // Keep only what's needed to send; anything else the browser included is dropped.
  const stored = { endpoint: subscription.endpoint, keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth } };

  if (path === '/api/push/subscribe') {
    const now = Date.now();
    const times = [...new Set((Array.isArray(body.times) ? body.times : []).filter((t) => Number.isFinite(t) && t > now))]
      .sort((a, b) => a - b)
      .slice(0, MAX_TIMES);
    await save(env, key, stored, times);
    return json({ ok: true, count: times.length });
  }
  if (path === '/api/push/unsubscribe') {
    await env.PAYDAY_PUSH.delete(key);
    return json({ ok: true });
  }
  if (path === '/api/push/test') {
    const res = await send(env, stored, { test: true });
    return json({ ok: res.ok, status: res.status }, res.ok ? 200 : 502);
  }
  return json({ ok: false, error: 'not found' }, 404);
}

async function deliver(env, key, now) {
  const raw = await env.PAYDAY_PUSH.get(key);
  if (!raw) return;
  const { subscription, times } = JSON.parse(raw);
  // Several missed times collapse into one notification: the latest still worth it.
  const latest = times.filter((t) => t <= now && t > now - CATCH_UP_MS).at(-1);
  if (latest) {
    const res = await send(env, subscription, { at: latest });
    if (res.status === 404 || res.status === 410) return env.PAYDAY_PUSH.delete(key);
    // Push service busy or down: leave it as is and retry on the next run.
    if (res.status === 429 || res.status >= 500) return;
  }
  await save(env, key, subscription, times.filter((t) => t > now));
}

export async function runDue(env, now = Date.now()) {
  const due = [];
  let cursor;
  do {
    const page = await env.PAYDAY_PUSH.list({ cursor });
    due.push(...page.keys.filter((k) => k.metadata?.next <= now));
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);

  due.sort((a, b) => a.metadata.next - b.metadata.next);
  for (const { name } of due.slice(0, BATCH)) {
    try {
      await deliver(env, name, now);
    } catch (err) {
      // One bad entry shouldn't stop everyone else's reminders.
      console.error('push failed', err);
    }
  }
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith('/api/')) return handleApi(request, env, pathname);
    return env.ASSETS.fetch(request);
  },

  async scheduled(controller, env) {
    if (env.PAYDAY_PUSH && env.VAPID_PRIVATE_KEY) await runDue(env);
  },
};
