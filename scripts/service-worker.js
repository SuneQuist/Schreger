// Build-time placeholders are replaced by build-offline.mjs. This file is
// deliberately not served directly from public/ in the Vite dev server.
const MODULES = /* MODULE_PATHS */ null;
const VERSION = /* BUILD_VERSION */ null;
const ASSETS = /* BUILD_ASSETS */ null;
const INTEGRITY = /* BUILD_INTEGRITY */ null;

const scope = self.registration.scope;
const prefix = `music-studio:${scope}:`;
const cacheName = prefix + VERSION;
const indexUrl = new URL('./index.html', scope).href;
const rootUrl = new URL('./', scope).href;
const updateMarker = new URL('./.schreger-updated', scope).href;

const assetUrls = new Map(ASSETS.map(asset => [new URL(asset, scope).href, INTEGRITY[asset]]));
const moduleAliases = new Map(Object.entries(MODULES).map(([original, pinned]) =>
  [new URL(pinned, scope).href, new URL(original, scope).href]));

function checkMime(url, response) {
  const mime = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  if ((/\.m?js$/.test(url) && !/^(?:text|application)\/(?:java|ecma)script$/.test(mime)) ||
      (url.endsWith('.html') && mime !== 'text/html') ||
      (url.endsWith('.sf2') && mime === 'text/html'))
    throw Error('Wrong content type for ' + url);
}

self.addEventListener('install', event => {
  // Install atomically: a failed download must never advertise a complete
  // offline build. Keep the old worker active until its clients close.
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);

    try {
      // Match each response to the exact build, not just its URL or HTTP status.
      // A stale deployment or an HTML fallback must fail the installation.
      const requests = ASSETS.map(asset => new Request(new URL(asset, scope), {
        cache: 'reload', redirect: 'error', integrity: INTEGRITY[asset]
      }));

      await cache.addAll(requests);
      // Correct bytes with application/octet-stream still fail module loading.
      // Reject a bad deployment before removing a working installation.
      for (const url of assetUrls.keys()) {
        if (!/\.(?:m?js|html|sf2)$/.test(url)) continue;
        const response = await cache.match(url);
        if (!response) throw Error('Incomplete offline installation');
        checkMime(url, response);
      }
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
  // A launch with a query (e.g. an installed app shortcut) must not
  // accidentally fetch a new HTML shell underneath an old controller.
  if (request.mode === 'navigate') url.search = '';
  const key = request.mode === 'navigate' && url.href === rootUrl
    ? indexUrl : (moduleAliases.get(url.href) || url.href);
  if (!assetUrls.has(key)) return;

  // If storage was partially evicted, never fall back to unverified bytes
  // from a newer release. A failed repair leaves other cached assets intact.
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    const response = await cache.match(key);
    if (response) return response;
    const repaired = await fetch(new Request(key, {
      integrity: assetUrls.get(key), cache: 'reload', redirect: 'error'
    }));
    if (!repaired.ok) throw Error('Unavailable offline asset');
    checkMime(key, repaired);
    const copy = repaired.clone();
    try { await cache.put(key, copy); } catch { /* Storage quota exhausted. */ }
    return repaired;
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
    const present = await Promise.all([...assetUrls.keys()].map(url => cache.match(url)));
    const complete = present.every(Boolean);

    port.postMessage({ complete, version: VERSION });
  })());
});
