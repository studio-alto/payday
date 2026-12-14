// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import worker, { runDue, isValidSubscription, CATCH_UP_MS } from './index';

vi.mock('@pushforge/builder', () => ({
  buildPushHTTPRequest: vi.fn(async ({ subscription, message }) => ({
    endpoint: subscription.endpoint,
    headers: {},
    body: JSON.stringify(message.payload),
  })),
}));

function fakeKV() {
  const store = new Map();
  return {
    store,
    get: async (k) => store.get(k)?.value ?? null,
    put: async (k, value, opts) => void store.set(k, { value, metadata: opts?.metadata }),
    delete: async (k) => void store.delete(k),
    list: async () => ({ keys: [...store].map(([name, e]) => ({ name, metadata: e.metadata })), list_complete: true }),
  };
}

const sub = { endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: 'p', auth: 'a' }, extra: 'ignored' };
const NOW = Date.UTC(2026, 11, 14, 14, 0);
const HOUR = 3600 * 1000;

let env;
const call = (path, body, headers = {}) =>
  worker.fetch(new Request(`https://paydaypwa.com${path}`, { method: 'POST', body: JSON.stringify(body), headers }), env);
const stored = () => [...env.PAYDAY_PUSH.store.values()].map((e) => JSON.parse(e.value));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  env = { PAYDAY_PUSH: fakeKV(), VAPID_PRIVATE_KEY: '{}', ASSETS: { fetch: async () => new Response('app') } };
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 201 })));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('isValidSubscription', () => {
  it('only accepts real push services over https', () => {
    expect(isValidSubscription(sub)).toBe(true);
    expect(isValidSubscription({ ...sub, endpoint: 'https://fcm.googleapis.com/fcm/send/x' })).toBe(true);
    expect(isValidSubscription({ ...sub, endpoint: 'https://evil.example.com/x' })).toBe(false);
    expect(isValidSubscription({ ...sub, endpoint: 'http://web.push.apple.com/abc' })).toBe(false);
    expect(isValidSubscription({ endpoint: sub.endpoint })).toBe(false);
  });
});

describe('api', () => {
  it('stores only the subscription and future times', async () => {
    const res = await call('/api/push/subscribe', { subscription: sub, times: [NOW + HOUR, NOW - HOUR, 'x', NOW + HOUR], name: 'Arriendo' });
    expect(await res.json()).toEqual({ ok: true, count: 1 });
    expect(stored()).toEqual([{ subscription: { endpoint: sub.endpoint, keys: sub.keys }, times: [NOW + HOUR] }]);
  });

  it('deletes the entry on unsubscribe or when nothing is left to send', async () => {
    await call('/api/push/subscribe', { subscription: sub, times: [NOW + HOUR] });
    await call('/api/push/unsubscribe', { subscription: sub });
    expect(env.PAYDAY_PUSH.store.size).toBe(0);
    await call('/api/push/subscribe', { subscription: sub, times: [NOW + HOUR] });
    await call('/api/push/subscribe', { subscription: sub, times: [] });
    expect(env.PAYDAY_PUSH.store.size).toBe(0);
  });

  it('rejects other origins and bad subscriptions, and says when it is not set up', async () => {
    expect((await call('/api/push/test', { subscription: sub }, { Origin: 'https://evil.example.com' })).status).toBe(403);
    expect((await call('/api/push/test', { subscription: {} })).status).toBe(400);
    delete env.VAPID_PRIVATE_KEY;
    expect((await call('/api/push/test', { subscription: sub })).status).toBe(503);
  });

  it('serves the app for everything that is not the api', async () => {
    const res = await worker.fetch(new Request('https://paydaypwa.com/'), env);
    expect(await res.text()).toBe('app');
  });
});

describe('runDue', () => {
  const subscribe = (times) => call('/api/push/subscribe', { subscription: sub, times });

  it('sends a due reminder once and keeps the later ones', async () => {
    await subscribe([NOW + HOUR, NOW + 30 * HOUR]);
    await runDue(env, NOW + HOUR + 60000);
    await runDue(env, NOW + HOUR + 120000);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1].body).toBe(JSON.stringify({ at: NOW + HOUR }));
    expect(stored()[0].times).toEqual([NOW + 30 * HOUR]);
  });

  it('does nothing before the time', async () => {
    await subscribe([NOW + HOUR]);
    await runDue(env, NOW);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('drops reminders that are too old to send', async () => {
    await subscribe([NOW + HOUR]);
    await runDue(env, NOW + HOUR + CATCH_UP_MS + 1);
    expect(fetch).not.toHaveBeenCalled();
    expect(env.PAYDAY_PUSH.store.size).toBe(0);
  });

  it('forgets a subscription the push service says is gone, and retries when it is busy', async () => {
    await subscribe([NOW + HOUR, NOW + 30 * HOUR]);
    fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await runDue(env, NOW + HOUR);
    expect(stored()[0].times).toHaveLength(2);
    fetch.mockResolvedValueOnce(new Response(null, { status: 410 }));
    await runDue(env, NOW + HOUR);
    expect(env.PAYDAY_PUSH.store.size).toBe(0);
  });
});
