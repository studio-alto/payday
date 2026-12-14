// Imported by the generated service worker (vite.config.js → workbox.importScripts).
// The server only says "it's time" ({ at }); the text is looked up here, in what the
// app saved on this phone (src/lib/push.js), so names and amounts never travel.
self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      let data = {};
      try {
        data = event.data ? event.data.json() : {};
      } catch {
        data = {};
      }

      let body = 'Así te llegarán tus recordatorios.';
      if (!data.test) {
        const saved = await (await caches.open('payday-reminders')).match('/__reminders');
        const lines = (saved ? await saved.json() : {})[data.at] || [];
        body = lines.slice(0, 3).join('\n') || 'Tienes algo pendiente. Abre Payday para verlo.';
        if (lines.length > 3) body += `\ny ${lines.length - 3} más`;
      }

      // Every push must show a notification, or the browser revokes the permission.
      await self.registration.showNotification('Payday', {
        body,
        icon: '/icon-192.png',
        badge: '/icon-192.png',
        tag: data.test ? 'payday-test' : `payday-${data.at}`,
      });
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => (windows[0] ? windows[0].focus() : self.clients.openWindow('/'))),
  );
});
