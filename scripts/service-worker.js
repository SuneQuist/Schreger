// Build-time placeholders are replaced by build-offline.mjs. This file is
// deliberately not served directly from public/ in the Vite dev server.
const VERSION = /* BUILD_VERSION */ null;
const ASSETS = /* BUILD_ASSETS */ null;
const INTEGRITY = /* BUILD_INTEGRITY */ null;

const scope = self.registration.scope;
const prefix = `music-studio:${scope}:`;
const cacheName = prefix + VERSION;
const indexUrl = new URL('./index.html', scope).href;
const rootUrl = new URL('./', scope).href;

const assetUrls = new Set(ASSETS.map(asset => new URL(asset, scope).href));

self.addEventListener('install', event => {
  // Install atomically: a failed download must never advertise a complete
  // offline build. Keep the old worker active until its clients close.
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);

    try {
      // Match each response to the exact build, not just its URL or HTTP status.
      // A stale deployment or an HTML fallback must fail the installation.
      const requests = ASSETS.map(asset => new Request(new URL(asset, scope), {
        cache: 'reload', integrity: INTEGRITY[asset]
      }));

      await cache.addAll(requests);
    } catch (error) {
      await caches.delete(cacheName);
      throw error;
    }
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    const outdated = names.filter(name => name.startsWith(prefix) && name !== cacheName);

    await Promise.all(outdated.map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;

  if (request.method !== 'GET')
    return;

  const url = new URL(request.url);
  const isAppNavigation = request.mode === 'navigate' &&
    (url.href === rootUrl || url.href === indexUrl);

  if (!isAppNavigation && !assetUrls.has(url.href))
    return;

  // Serving the index and its assets from the same version avoids mismatches
  // between the active application and its audio worklets after an update.
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    const response = await cache.match(isAppNavigation ? indexUrl : request);

    return response ?? fetch(request);
  })());
});

self.addEventListener('message', event => {
  if (event.data?.type !== 'offline-status' || !event.ports[0])
    return;

  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    const present = await Promise.all([...assetUrls].map(url => cache.match(url)));
    const complete = present.every(Boolean);

    event.ports[0].postMessage({ complete, version: VERSION });
  })());
});
