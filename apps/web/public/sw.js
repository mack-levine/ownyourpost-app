/* global self, URL */
// Own Your Post service worker: shows "time to post" and failure alerts sent by /api/notify, and opens the post on tap.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  const d = event.data ? event.data.json() : {};
  event.waitUntil(self.registration.showNotification(d.title || 'Own Your Post', {
    body: d.body || '', tag: d.tag, data: { url: d.url || '/' },
    icon: '/icons/192', badge: '/icons/96',
    requireInteraction: true, // stays on screen until dismissed, so a reminder isn't missed while away from the desk
  }));
});

// Bring forward a tab that is already on that page; otherwise open a new one. Never steer another
// Own Your Post tab there: it may hold a half-written post.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data.url, self.location.origin);
  event.waitUntil((async () => {
    const tabs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const there = tabs.find((c) => {
      const at = new URL(c.url);
      return at.origin === url.origin && at.pathname === url.pathname;
    });
    if (there && 'focus' in there) return there.focus();
    return self.clients.openWindow(url.href);
  })());
});
