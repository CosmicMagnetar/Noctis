/* Noctis service worker: keeps the app shell for offline start and shows push notifications.
   It never caches /api/ (runs, drafts, answers): those always go to the network. */
'use strict';
const CACHE = 'kaizen-shell-v3';
const SHELL = ['/', '/app.css', '/app.js', '/phone.js', '/manifest.webmanifest', '/kai.json', '/icons/icon-192.png', '/icons/noctis.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  const key = url.pathname;
  if (!SHELL.includes(key)) return;
  // Network first, so an update shows at once; the cache only when offline.
  e.respondWith(fetch(req).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(key, copy)); }
    return r;
  }).catch(() => caches.match(key).then((r) => r || Response.error())));
});

// Only paths inside the app; anything else opens the inbox.
const safePath = (u) => (typeof u === 'string' && /^\/(?!\/)[\w\-./?=&]*$/.test(u) ? u : '/?tab=inbox');

self.addEventListener('push', (e) => {
  let n = {};
  try { n = e.data ? e.data.json() : {}; } catch { n = {}; }
  const title = String(n.title || 'Noctis').slice(0, 60);
  e.waitUntil(self.registration.showNotification(title, {
    body: String(n.body || '').slice(0, 160),
    tag: String(n.tag || 'kaizen').slice(0, 32),
    renotify: true,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    data: { url: safePath(n.url) },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = safePath(e.notification.data && e.notification.data.url);
  const tab = new URL(url, self.location.origin).searchParams.get('tab');
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const open = list.find((c) => new URL(c.url).origin === self.location.origin);
    if (open) { open.postMessage({ type: 'open', tab }); return open.focus(); }
    return self.clients.openWindow(url);
  }));
});
