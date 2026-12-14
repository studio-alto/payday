// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const code = readFileSync(new URL('../public/push-sw.js', import.meta.url), 'utf8');

// Runs the service worker file against a fake `self`, delivers one push and returns
// the notification it showed.
async function deliver(data, saved) {
  const handlers = {};
  const self = {
    addEventListener: (type, fn) => (handlers[type] = fn),
    registration: { showNotification: vi.fn() },
  };
  const caches = { open: async () => ({ match: async () => (saved ? new Response(JSON.stringify(saved)) : undefined) }) };
  new Function('self', 'caches', code)(self, caches);
  let done;
  handlers.push({ data: { json: () => data }, waitUntil: (p) => (done = p) });
  await done;
  return self.registration.showNotification.mock.calls[0];
}

describe('push-sw', () => {
  it('writes the text from what is saved on the phone', async () => {
    const [title, options] = await deliver({ at: 5 }, { 5: ['Hoy · Vence: Internet · $85.000'] });
    expect(title).toBe('Payday');
    expect(options.body).toBe('Hoy · Vence: Internet · $85.000');
  });

  it('shortens a long list', async () => {
    const [, options] = await deliver({ at: 5 }, { 5: ['a', 'b', 'c', 'd', 'e'] });
    expect(options.body).toBe('a\nb\nc\ny 2 más');
  });

  it('still shows something when nothing is saved, and for the test push', async () => {
    expect((await deliver({ at: 5 }))[1].body).toBe('Tienes algo pendiente. Abre Payday para verlo.');
    expect((await deliver({ test: true }))[1].body).toBe('Así te llegarán tus recordatorios.');
  });
});
