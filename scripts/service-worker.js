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
const updateMarker = new URL('./.schreger-updated', scope).href;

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

    // Record a real previous cached installation before removing it. This
    // lets the first RC7 page announce an upgrade from a pre-RC7 worker too.
    // The marker is internal cache metadata, not part of the public precache.
    try {
      for (const name of outdated) {
        const previous = await caches.open(name);
        if (await previous.match(indexUrl)) {
          const cache = await caches.open(cacheName);
          await cache.put(updateMarker, new Response(VERSION));
          break;
        }
      }
    } catch { /* Notification metadata must never prevent activation. */ }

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
  const port = event.ports[0];

  if (!port)
    return;

  if (event.data?.type === 'activate-update') {
    event.waitUntil((async () => {
      try {
        const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        const studioWindows = windows.filter(client => client.url.startsWith(scope));

        // The requesting tab has saved its composition. Do not replace the
        // controller underneath another tab or an installed PWA window.
        if (studioWindows.length !== 1 || studioWindows[0].id !== event.source?.id) {
          port.postMessage({ accepted: false, reason: 'Close other Schreger tabs and installed app windows, then try again.' });
          return;
        }

        await self.skipWaiting();
        port.postMessage({ accepted: true });
      } catch {
        port.postMessage({ accepted: false, reason: 'Could not activate the update. Close all Schreger windows and reopen.' });
      }
    })());

    return;
  }

  if (event.data?.type === 'build-info') {
    event.waitUntil((async () => {
      let updated = false;
      try {
        const cache = await caches.open(cacheName);
        updated = Boolean(await cache.match(updateMarker));
      } catch { /* The build ID remains available even if metadata is evicted. */ }
      port.postMessage({ version: VERSION, updated });
    })());
    return;
  }

  if (event.data?.type !== 'offline-status')
    return;

  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    const present = await Promise.all([...assetUrls].map(url => cache.match(url)));
    const complete = present.every(Boolean);

    port.postMessage({ complete, version: VERSION });
  })());
});
