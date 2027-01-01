/* global self */
/*
 * The page's worker for push messages: it shows what the server sent for this person, and a tap on
 * it opens the row's place. It keeps no pages and answers no requests.
 */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

const text = (v, most) => (typeof v === 'string' ? v.slice(0, most) : '');
/** Only a place inside these pages. */
const place = (v) => (typeof v === 'string' && /^\/(?!\/)/.test(v) ? v : '/');

self.addEventListener('push', (event) => {
  let said = {};
  try {
    said = event.data ? event.data.json() : {};
  } catch {
    // Not ours to read: the person is still told that something waits.
  }
  const tag = text(said.tag, 200);
  event.waitUntil(
    // Always shown: a browser takes the permission away from a page that gets messages in silence.
    self.registration.showNotification(text(said.title, 200) || 'Agentycs', {
      body: text(said.body, 300),
      icon: '/icon-192.png',
      data: { href: place(said.href) },
      ...(tag ? { tag } : {}),
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const href = place(event.notification.data && event.notification.data.href);
  event.waitUntil(
    (async () => {
      const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const page = open.find((c) => c.visibilityState === 'visible') || open[0];
      if (!page) return self.clients.openWindow(href);
      // The page that is open goes there itself, with what is written in it kept.
      page.postMessage({ type: 'agentycs:open', href });
      return page.focus();
    })(),
  );
});
