import { buildCalendarEvents } from './calendarExport';

// Phone side of the push reminders (server: worker/index.js). The server gets only
// this device's push subscription and the times to ring; what each notification says
// is saved here in the Cache API, where the service worker (public/push-sw.js) reads it.

const VAPID_PUBLIC_KEY = import.meta.env.VITE_VAPID_PUBLIC_KEY || '';
const CACHE = 'payday-reminders';
const CACHE_KEY = '/__reminders';
// Per device, so deliberately not part of the data that gets backed up and restored.
const ON_KEY = 'payday_push_on';
const SENT_KEY = 'payday_push_sent';
const HOUR = 9;
// How long past texts are kept, for a notification that arrives a while after its time.
const KEEP_MS = 12 * 3600 * 1000;

export const pushConfigured = !!VAPID_PUBLIC_KEY;

export function isPushSupported() {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

export function isPushOn() {
  return isPushSupported() && Notification.permission === 'granted' && localStorage.getItem(ON_KEY) === '1';
}

// Same events as the calendar export, turned into 9:00 reminders: { times, byTime },
// where `times` are the future ones to send to the server and `byTime` the texts.
export function buildReminderPlan(data, now = new Date()) {
  const byTime = {};
  buildCalendarEvents(data, now).forEach((ev) => {
    ev.alarms.forEach((alarm) => {
      const dayBefore = alarm.startsWith('-');
      const at = new Date(`${ev.date}T00:00:00`);
      if (dayBefore) at.setDate(at.getDate() - 1);
      at.setHours(HOUR);
      if (at.getTime() <= now.getTime() - KEEP_MS) return;
      (byTime[at.getTime()] ||= []).push(`${dayBefore ? 'Mañana' : 'Hoy'} · ${ev.summary}`);
    });
  });
  const times = Object.keys(byTime)
    .map(Number)
    .filter((t) => t > now.getTime())
    .sort((a, b) => a - b);
  return { times, byTime };
}

async function post(path, body) {
  const res = await fetch(`/api/push/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`push ${path}: ${res.status}`);
}

async function currentSubscription() {
  // `ready` never settles without a registered worker (e.g. the dev server).
  if (!(await navigator.serviceWorker.getRegistration())) return { reg: null, sub: null };
  const reg = await navigator.serviceWorker.ready;
  return { reg, sub: await reg.pushManager.getSubscription() };
}

// Saves the texts on the phone and, only if the times changed, tells the server.
export async function syncPush(data, { force = false } = {}) {
  if (!isPushOn()) return;
  const { sub } = await currentSubscription();
  if (!sub) return;

  const { times, byTime } = buildReminderPlan(data);
  const cache = await caches.open(CACHE);
  await cache.put(CACHE_KEY, new Response(JSON.stringify(byTime), { headers: { 'Content-Type': 'application/json' } }));

  const signature = JSON.stringify([sub.endpoint, times]);
  if (!force && localStorage.getItem(SENT_KEY) === signature) return;
  await post('subscribe', { subscription: sub.toJSON(), times });
  localStorage.setItem(SENT_KEY, signature);
}

function keyBytes(base64url) {
  const base64 = (base64url + '='.repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

// Must be called from a tap: iOS only shows the permission prompt then.
// Returns 'on' or 'denied'; throws if the device or the server can't do it.
export async function enablePush(data) {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return 'denied';
  const { reg, sub } = await currentSubscription();
  if (!reg) throw new Error('no service worker');
  if (!sub) await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC_KEY) });
  localStorage.setItem(ON_KEY, '1');
  try {
    await syncPush(data, { force: true });
  } catch (err) {
    localStorage.removeItem(ON_KEY);
    throw err;
  }
  return 'on';
}

export async function disablePush() {
  localStorage.removeItem(ON_KEY);
  localStorage.removeItem(SENT_KEY);
  await caches.delete(CACHE);
  const { sub } = await currentSubscription();
  if (!sub) return;
  // Unsubscribing on the phone is what actually stops them; the server copy is then
  // dropped on its next failed send even if this request doesn't get through.
  await post('unsubscribe', { subscription: sub.toJSON() }).catch(() => {});
  await sub.unsubscribe();
}

export async function sendTestPush() {
  const { sub } = await currentSubscription();
  if (!sub) throw new Error('no subscription');
  await post('test', { subscription: sub.toJSON() });
}
