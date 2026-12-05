/*
 * Dryfire Arcade service worker. The build fills in __APP_NAME__ and
 * __CACHE_PREFIX__ for each edition (src/platform/web/editions.ts).
 *
 * - Notifications (Web Push) for invites, turns and chat.
 * - A copy of the app on the phone, so it opens and plays without a signal
 *   (games at home need no internet; only online play does). The app tells
 *   this worker which files make up its version (files.json); they are kept
 *   in one cache per version, and older versions are removed once the new one
 *   is complete. Opening the app always tries the server first, so updates
 *   arrive as before; the kept copy is only used when the server can't be
 *   reached. version.json is never answered from the copy.
 */
const APP_CACHE_PREFIX = 'dryfire-v2-app-';
const APP_NAME = 'Dryfire V2';
/** How long to wait for the server before opening the kept copy. */
const NETWORK_WAIT_MS = 5000;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

const scoped = (path) => new URL(path, self.registration.scope).href;

// The app's files for its version: keep them all, then drop older versions.
self.addEventListener('message', (e) => {
  const msg = e.data;
  if (!msg || msg.type !== 'keep-app' || typeof msg.version !== 'string' || !Array.isArray(msg.files)) return;
  const name = APP_CACHE_PREFIX + msg.version.replace(/[^\w.-]+/g, '_');
  e.waitUntil(
    (async () => {
      const cache = await caches.open(name);
      const have = new Set((await cache.keys()).map((r) => r.url));
      let missing = 0;
      for (const f of msg.files) {
        if (typeof f !== 'string') continue;
        const url = scoped(f);
        if (have.has(url)) continue;
        try {
          const r = await fetch(url, { cache: 'no-cache' });
          if (r.ok) await cache.put(url, r);
          else missing++;
        } catch (_) {
          missing++;
        }
      }
      // Complete: older copies can go. Incomplete: keep them, and try again next time.
      if (missing === 0) {
        for (const key of await caches.keys()) if (key.startsWith(APP_CACHE_PREFIX) && key !== name) await caches.delete(key);
      }
      e.source?.postMessage({ type: 'kept-app', version: msg.version, missing });
    })(),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Only the app's own files; the online service and anything else go straight through.
  if (url.origin !== self.location.origin || !url.href.startsWith(self.registration.scope)) return;
  if (url.pathname.endsWith('/version.json') || url.pathname.endsWith('/files.json') || url.pathname.endsWith('/sw.js')) return;
  if (req.mode === 'navigate') {
    e.respondWith(openApp(req));
    return;
  }
  e.respondWith(caches.match(req, { ignoreSearch: true, ignoreVary: true }).then((hit) => hit || fetch(req)));
});

/** The page: from the server when it answers in time, otherwise the kept copy. */
async function openApp(req) {
  const network = fetch(req);
  network.catch(() => undefined); // Answered from the copy instead: its failure is expected.
  const kept = () => caches.match(scoped('index.html'), { ignoreSearch: true, ignoreVary: true });
  try {
    return await Promise.race([
      network,
      new Promise((_, reject) => setTimeout(() => reject(new Error('slow')), NETWORK_WAIT_MS)),
    ]);
  } catch (_) {
    return (await kept()) || network;
  }
}

self.addEventListener('push', (e) => {
  let n = { title: APP_NAME, body: '', tag: 'dryfire' };
  try {
    n = { ...n, ...e.data.json() };
  } catch (_) {
    // Not a message from the app's service: show the plain title.
  }
  // Tell the open app (if any) so its event log can show when notifications ring.
  const told = self.clients
    .matchAll({ type: 'window', includeUncontrolled: true })
    .then((wins) => wins.forEach((w) => w.postMessage({ type: 'push', tag: n.tag })))
    .catch(() => undefined);
  e.waitUntil(
    told.then(() =>
      self.registration.showNotification(n.title, {
        body: n.body,
        tag: n.tag,
        renotify: n.tag.startsWith('turn-') || n.tag.startsWith('chat-'),
        icon: 'icon-192.png?v=brand',
        badge: 'icon-192.png?v=brand',
      }),
    ),
  );
});

// Tapping a notification opens the app (or brings it to the front).
// The app is told which notification was tapped, so a duel invite opens straight at the line (2026-12-05).
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const tag = e.notification.tag || '';
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      for (const w of wins)
        if ('focus' in w) {
          w.postMessage({ type: 'notice-tap', tag });
          return w.focus();
        }
      return self.clients.openWindow(tag ? `./?tap=${encodeURIComponent(tag)}` : './');
    }),
  );
});
