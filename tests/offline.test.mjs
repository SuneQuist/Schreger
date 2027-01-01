import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { buildOffline } from '../scripts/build-offline.mjs';

const fixturePaths = [
  'index.html',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'favicon.ico',
  'favicon-16x16.png',
  'favicon-32x32.png',
  'apple-touch-icon.png',
  'audio/spessasynth_processor.min.js',
  'audio/pcm-recorder.js',
  'soundfonts/generaluser.sf2',
  'assets/app-A123.js',
  'assets/music font.woff2',
  'branding.css',
  'fonts/JacquardaBastarda9-Regular.ttf',
  'fonts/Yarndings20Charted-Regular.ttf'
];

async function fixture(callback) {
  const directory = await mkdtemp(join(tmpdir(), 'studio-offline-'));

  try {
    for (const path of fixturePaths) {
      const target = join(directory, path);

      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, `Fixture ${path}`);
    }

    await callback(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

// Simulate the CacheStorage and worker lifecycle, with no network access.
function workerHarness(source, failInstall = false, jsMime = 'text/javascript') {
  const scope = 'https://studio.example/music/';
  const storage = new Map();
  const listeners = new Map();
  let claimed = false;
  let activationRequests = 0;
  let windows = [{ id: 'tab', url: scope }];
  const network = [];
  const integrityRequests = [];

  async function open(name) {
    if (!storage.has(name))
      storage.set(name, new Map());

    const cache = storage.get(name);

    return {
      async addAll(requests) {
        if (failInstall)
          throw Error('Download failed');

        for (const request of requests) {
          integrityRequests.push({ url: request.url, integrity: request.integrity });
          const mime = request.url.endsWith('.js') ? jsMime :
            request.url.endsWith('.html') ? 'text/html' : 'application/octet-stream';
          cache.set(request.url, new Response(`Cached ${request.url}`, {headers: {'content-type': mime}}));
        }
      },
      async put(request, response) { cache.set(typeof request === 'string' ? request : request.url, response); },
      async match(request) {
        return cache.get(typeof request === 'string' ? request : request.url);
      }
    };
  }

  const caches = {
    open,
    async keys() { return [...storage.keys()]; },
    async delete(name) { return storage.delete(name); }
  };

  vm.runInNewContext(source, {
    URL,
    Request,
    Response,
    caches,
    self: {
      registration: { scope },
      clients: {
        async claim() { claimed = true; },
        async matchAll(options) {
          assert.equal(options.type, 'window');
          assert.equal(options.includeUncontrolled, true);
          return windows;
        }
      },
      async skipWaiting() { activationRequests++; },
      addEventListener(name, callback) { listeners.set(name, callback); }
    },
    async fetch(request) {
      network.push(request);
      return new Response(`Network ${request.url}`, { headers: { 'content-type': 'text/javascript' } });
    }
  });

  function dispatch(type, data = {}) {
    let promise;

    listeners.get(type)({
      ...data,
      waitUntil(result) { promise = result; },
      respondWith(result) { promise = result; }
    });

    return promise;
  }

  return {
    scope, storage, network, integrityRequests, dispatch,
    claimed: () => claimed,
    activationRequests: () => activationRequests,
    setWindows: value => windows = value
  };
}

test('offline manifest includes application, audio and font assets and has stable content-based versions', async () => {
  await fixture(async directory => {
    const first = await buildOffline(directory);
    const second = await buildOffline(directory);

    assert.equal(first.version, second.version);
    assert.equal(first.files.length, fixturePaths.length);
    assert.ok(first.files.includes('./soundfonts/generaluser.sf2'));
    assert.ok(first.files.includes('./assets/music%20font.woff2'));
    assert.ok(first.files.includes('./branding.css'));
    assert.ok(first.files.includes('./favicon.ico'));
    assert.ok(first.files.includes('./apple-touch-icon.png'));
    assert.ok(first.files.includes('./fonts/JacquardaBastarda9-Regular.ttf'));
    assert.ok(first.files.includes('./fonts/Yarndings20Charted-Regular.ttf'));
    assert.ok(!first.files.includes('./sw.js'));

    await writeFile(join(directory, 'audio/pcm-recorder.js'), 'Changed');

    const third = await buildOffline(directory);

    assert.notEqual(third.version, first.version);
  });
});

test('offline build refuses to claim readiness without the default SoundFont', async () => {
  await fixture(async directory => {
    await rm(join(directory, 'soundfonts/generaluser.sf2'));

    await assert.rejects(() => buildOffline(directory), /generaluser\.sf2/);
  });
});

test('worker installation caches the complete scoped release, serves it without network and cleans only its old caches', async () => {
  await fixture(async directory => {
    const build = await buildOffline(directory);
    const source = await readFile(join(directory, 'sw.js'), 'utf8');
    const worker = workerHarness(source);
    const oldCache = `music-studio:${worker.scope}:old`;
    const unrelatedCache = 'music-studio:https://studio.example/other/:old';

    worker.storage.set(oldCache, new Map());
    worker.storage.set(unrelatedCache, new Map());

    await worker.dispatch('install');

    assert.ok(worker.storage.has(oldCache));
    assert.equal(worker.claimed(), false);

    await worker.dispatch('activate');

    assert.equal(worker.claimed(), true);
    assert.equal(worker.storage.has(oldCache), false);
    assert.equal(worker.storage.has(unrelatedCache), true);

    const navigation = await worker.dispatch('fetch', {
      request: { url: worker.scope, mode: 'navigate', method: 'GET' }
    });
    const audio = await worker.dispatch('fetch', {
      request: new Request(`${worker.scope}soundfonts/generaluser.sf2`)
    });

    assert.equal(await navigation.text(), `Cached ${worker.scope}index.html`);
    assert.equal(await audio.text(), `Cached ${worker.scope}soundfonts/generaluser.sf2`);
    assert.deepEqual(worker.network, []);
    assert.equal(worker.dispatch('fetch', { request: new Request('https://elsewhere.example/data') }), undefined);

    let status;

    await worker.dispatch('message', {
      data: { type: 'offline-status' },
      ports: [{ postMessage(value) { status = value; } }]
    });

    assert.equal(status.complete, true);
    assert.equal(status.version, build.version);

    worker.storage.get(`music-studio:${worker.scope}:${build.version}`).delete(`${worker.scope}soundfonts/generaluser.sf2`);

    await worker.dispatch('message', {
      data: { type: 'offline-status' },
      ports: [{ postMessage(value) { status = value; } }]
    });

    assert.equal(status.complete, false);
  });
});

test('failed worker installation discards the incomplete new cache, preserving the old one', async () => {
  await fixture(async directory => {
    const build = await buildOffline(directory);
    const source = await readFile(join(directory, 'sw.js'), 'utf8');
    const worker = workerHarness(source, true);
    const oldCache = `music-studio:${worker.scope}:old`;

    worker.storage.set(oldCache, new Map());

    await assert.rejects(worker.dispatch('install'), /Download failed/);

    assert.equal(worker.storage.has(`music-studio:${worker.scope}:${build.version}`), false);
    assert.equal(worker.storage.has(oldCache), true);
    assert.equal(worker.claimed(), false);
  });
});

test('install manifest references the included correctly sized PNG icons', async () => {
  const publicDirectory = new URL('../public/', import.meta.url);
  const manifest = JSON.parse(await readFile(new URL('manifest.webmanifest', publicDirectory), 'utf8'));

  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.scope, './');
  assert.equal(manifest.start_url, './');

  for (const icon of manifest.icons) {
    const image = await readFile(new URL(icon.src, publicDirectory));
    const [width, height] = icon.sizes.split('x').map(Number);

    assert.equal(image.readUInt32BE(16), width);
    assert.equal(image.readUInt32BE(20), height);
    assert.equal(icon.type, 'image/png');
  }
});


test('browser and Apple icons are present, referenced and correctly sized', async () => {
  const publicDirectory = new URL('../public/', import.meta.url);
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const sizes = [
    ['favicon-16x16.png', 16],
    ['favicon-32x32.png', 32],
    ['apple-touch-icon.png', 180]
  ];

  for (const [filename, size] of sizes) {
    const image = await readFile(new URL(filename, publicDirectory));

    assert.ok(html.includes(`%BASE_URL%${filename}`));
    assert.equal(image.readUInt32BE(16), size);
    assert.equal(image.readUInt32BE(20), size);
  }

  const ico = await readFile(new URL('favicon.ico', publicDirectory));

  assert.ok(html.includes('%BASE_URL%favicon.ico'));
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  assert.ok(ico.readUInt16LE(4) >= 2);
});

test('optional SF2/SF3 libraries never enlarge the mandatory offline precache', async () => {
  await fixture(async directory => {
    const before = await buildOffline(directory);
    await writeFile(join(directory, 'soundfonts/musescore-general.sf3'), 'Optional compressed bank');
    await writeFile(join(directory, 'soundfonts/optional.sf2'), 'Optional uncompressed bank');
    await writeFile(join(directory, 'soundfonts/credits.txt'), 'Credits');
    const after = await buildOffline(directory);
    assert.ok(!after.files.includes('./soundfonts/musescore-general.sf3'));
    assert.ok(!after.files.includes('./soundfonts/optional.sf2'));
    assert.ok(after.files.includes('./soundfonts/generaluser.sf2'));
    assert.ok(after.files.includes('./soundfonts/credits.txt'));
    assert.notEqual(after.version, before.version);
    const worker = workerHarness(await readFile(join(directory, 'sw.js'), 'utf8'));
    await worker.dispatch('install');
    // The optional bank is fetched normally only when explicitly requested.
    assert.equal(worker.dispatch('fetch', { request: new Request(`${worker.scope}soundfonts/musescore-general.sf3`) }), undefined);
  });
});


test('precache requests carry the content hash of the exact built file', async () => {
  await fixture(async directory => {
    const build = await buildOffline(directory);
    const worker = workerHarness(await readFile(join(directory, 'sw.js'), 'utf8'));
    await worker.dispatch('install');
    assert.equal(worker.integrityRequests.length, build.files.length);
    for (const { url, integrity } of worker.integrityRequests) {
      const path = decodeURIComponent(new URL(url).pathname.slice(new URL(worker.scope).pathname.length));
      const bytes = await readFile(join(directory, path));
      assert.equal(integrity, `sha256-${createHash('sha256').update(bytes).digest('base64')}`);
    }
  });
});


test('updates wait by default and activate only for the sole requesting studio window', async () => {
  await fixture(async directory => {
    const build = await buildOffline(directory);
    const worker = workerHarness(await readFile(join(directory, 'sw.js'), 'utf8'));
    const oldCache = `music-studio:${worker.scope}:old`;
    worker.storage.set(oldCache, new Map());

    await worker.dispatch('install');
    assert.equal(worker.activationRequests(), 0);
    assert.ok(worker.storage.has(oldCache));

    async function request(source = 'tab') {
      let reply;
      await worker.dispatch('message', {
        data: { type: 'activate-update' }, source: { id: source },
        ports: [{ postMessage(value) { reply = value; } }]
      });
      return reply;
    }

    worker.setWindows([{ id: 'tab', url: worker.scope }, { id: 'other', url: worker.scope + 'index.html' }]);
    assert.equal((await request()).accepted, false);
    assert.equal(worker.activationRequests(), 0);
    assert.ok(worker.storage.has(oldCache));

    worker.setWindows([{ id: 'tab', url: worker.scope }, { id: 'other', url: 'https://studio.example/another-app/' }]);
    assert.equal((await request('not-tab')).accepted, false);
    assert.equal(worker.activationRequests(), 0);
    assert.equal((await request()).accepted, true);
    assert.equal(worker.activationRequests(), 1);
    assert.ok(worker.storage.has(oldCache));

    await worker.dispatch('activate');
    assert.ok(!worker.storage.has(oldCache));
    assert.ok(worker.storage.has(`music-studio:${worker.scope}:${build.version}`));
  });
});

// Execute the actual browser helper after TypeScript transformation. A small
// deterministic browser harness exercises service-worker states and timers.
async function offlineClientHarness(options = {}) {
  const source = await readFile(new URL('../src/storage/offline.ts', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source.replaceAll('import.meta.env.BASE_URL', '"/music/"'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const exports = {};
  const window = new EventTarget();
  const document = new EventTarget();
  const serviceWorker = new EventTarget();
  const registration = new EventTarget();
  const oldWorker = new EventTarget();
  const nextWorker = new EventTarget();
  let now = 100000;
  let checks = 0;
  let registrations = 0;
  let registrationOptions;
  let registrationUrl;
  let failed = false;
  let messageCount = 0;
  let pendingReply;
  let lastMessage;
  const saved = new Map(options.previousBuild ? [['music-studio:last-opened-build:/music/', options.previousBuild]] : []);
  const timers = new Map();
  const intervals = new Map();
  let timerId = 0;

  Object.assign(window, {
    isSecureContext: true,
    localStorage: {
      getItem: key => saved.get(key) ?? null,
      setItem: (key, value) => saved.set(key, value)
    },
    setTimeout(callback) { timers.set(++timerId, callback); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    setInterval(callback) { intervals.set(++timerId, callback); return timerId; },
    clearInterval(id) { intervals.delete(id); }
  });
  document.hidden = false;
  document.querySelector = () => options.loadedBuild ? { content: options.loadedBuild } : null;
  const navigator = { serviceWorker, onLine: true };
  registration.active = oldWorker;
  registration.installing = null;
  registration.waiting = null;
  registration.update = async () => { checks++; };
  serviceWorker.controller = oldWorker;
  serviceWorker.register = async (url, options) => {
    registrations++;
    registrationUrl = url;
    registrationOptions = options;
    if (failed)
      throw Error('Registration failed');
    return registration;
  };
  oldWorker.postMessage = (data, ports) => {
    if (data.type === 'build-info' && options.info)
      ports[0].postMessage(options.info);
  };
  nextWorker.postMessage = (data, ports) => {
    messageCount++;
    lastMessage = data;
    pendingReply = ports[0];
  };

  class Channel {
    constructor() {
      this.port1 = { onmessage: null, close() { this.closed = true; } };
      const port = this.port1;
      this.port2 = { postMessage(data) { if (!port.closed) port.onmessage?.({ data }); }, close() {} };
    }
  }

  vm.runInNewContext(compiled, {
    exports, navigator, window, document, MessageChannel: Channel,
    Date: { now: () => now }
  });

  return {
    ...exports, window, document, navigator, registration, serviceWorker, oldWorker, nextWorker,
    checks: () => checks, registrations: () => registrations,
    registrationOptions: () => registrationOptions, registrationUrl: () => registrationUrl,
    messageCount: () => messageCount, lastMessage: () => lastMessage,
    setFailed: value => failed = value,
    advance: milliseconds => now += milliseconds,
    expireTimers() { for (const callback of [...timers.values()]) callback(); },
    reply: data => pendingReply.postMessage(data),
    flush: () => new Promise(resolve => setImmediate(resolve)),
    timerCount: () => timers.size,
    intervalCount: () => intervals.size,
    saved,
    poll() { for (const callback of [...intervals.values()]) callback(); }
  };
}

test('client detects a waiting update, checks on focus and reconnect, and cleans up its listeners', async () => {
  const client = await offlineClientHarness();
  const reports = [];
  const stop = client.watchOfflineUpdates(report => reports.push(report));
  await client.flush();
  assert.equal(client.registrations(), 1);
  assert.equal(client.registrationUrl(), '/music/sw.js');
  assert.equal(client.registrationOptions().updateViaCache, 'none');
  assert.equal(client.checks(), 1);
  assert.equal(reports.at(-1).ready, false);

  client.window.dispatchEvent(new Event('focus'));
  await client.flush();
  assert.equal(client.checks(), 1, 'focus checks are throttled');
  client.advance(31000);
  client.window.dispatchEvent(new Event('focus'));
  await client.flush();
  assert.equal(client.checks(), 2);

  client.registration.installing = client.nextWorker;
  client.registration.dispatchEvent(new Event('updatefound'));
  client.registration.installing = null;
  client.registration.waiting = client.nextWorker;
  client.nextWorker.dispatchEvent(new Event('statechange'));
  assert.equal(reports.at(-1).ready, true);
  assert.equal(client.messageCount(), 0, 'detection must not request activation');

  client.registration.waiting = null;
  client.navigator.onLine = false;
  client.advance(31000);
  client.window.dispatchEvent(new Event('focus'));
  await client.flush();
  assert.equal(client.checks(), 2);
  client.navigator.onLine = true;
  client.window.dispatchEvent(new Event('online'));
  await client.flush();
  assert.equal(client.checks(), 3);

  stop();
  const count = reports.length;
  client.advance(31000);
  client.window.dispatchEvent(new Event('focus'));
  client.registration.dispatchEvent(new Event('updatefound'));
  client.serviceWorker.dispatchEvent(new Event('controllerchange'));
  client.nextWorker.dispatchEvent(new Event('statechange'));
  assert.equal(client.intervalCount(), 0);
  assert.equal(reports.length, count);
});

test('first installation does not prompt a reload, while an externally activated update does', async () => {
  const client = await offlineClientHarness();
  client.serviceWorker.controller = null;
  client.registration.active = null;
  client.registration.installing = client.oldWorker;
  const reports = [];
  const stop = client.watchOfflineUpdates(report => reports.push(report));
  await client.flush();
  client.registration.installing = null;
  client.registration.active = client.oldWorker;
  client.serviceWorker.controller = client.oldWorker;
  client.serviceWorker.dispatchEvent(new Event('controllerchange'));
  assert.equal(reports.at(-1).reloadRequired, false);
  client.registration.active = client.nextWorker;
  client.serviceWorker.controller = client.nextWorker;
  client.serviceWorker.dispatchEvent(new Event('controllerchange'));
  assert.equal(reports.at(-1).reloadRequired, true);
  assert.equal(client.messageCount(), 0);
  stop();
});

test('offline startup and failed registration recover on reconnect', async () => {
  const client = await offlineClientHarness();
  client.navigator.onLine = false;
  client.setFailed(true);
  const reports = [];
  const stop = client.watchOfflineUpdates(report => reports.push(report));
  await client.flush();
  assert.equal(client.registrations(), 1);
  assert.equal(client.checks(), 0);
  client.setFailed(false);
  client.navigator.onLine = true;
  client.window.dispatchEvent(new Event('online'));
  await client.flush();
  assert.equal(client.registrations(), 2);
  assert.equal(client.checks(), 1);
  assert.equal(reports.at(-1).ready, false);
  stop();
});

test('explicit activation waits for controllerchange, handles refusal, and times out safely', async () => {
  const client = await offlineClientHarness();
  await assert.rejects(client.activateOfflineUpdate(client.registration), /No update/);
  client.registration.waiting = client.nextWorker;
  let completed = false;
  const applying = client.activateOfflineUpdate(client.registration).then(() => completed = true);
  assert.equal(client.lastMessage().type, 'activate-update');
  client.reply({ accepted: true });
  await client.flush();
  assert.equal(completed, false, 'acknowledgment is not a new controller');
  client.serviceWorker.controller = client.nextWorker;
  client.serviceWorker.dispatchEvent(new Event('controllerchange'));
  await applying;
  assert.equal(completed, true);
  assert.equal(client.timerCount(), 0);

  client.serviceWorker.controller = client.oldWorker;
  const refused = client.activateOfflineUpdate(client.registration);
  client.reply({ accepted: false, reason: 'Close other windows.' });
  await assert.rejects(refused, /Close other windows/);
  assert.equal(client.timerCount(), 0);

  const slow = client.activateOfflineUpdate(client.registration);
  client.expireTimers();
  await assert.rejects(slow, /taking longer/);
  assert.equal(client.timerCount(), 0);
});

test('application update is explicit, saves before activation, and is blocked during unsafe operations', async () => {
  const app = await readFile(new URL('../src/App.svelte', import.meta.url), 'utf8');
  const action = app.slice(app.indexOf('  async function applyUpdate()'), app.indexOf('  function closeMenus('));
  assert.match(action, /!loaded \|\| busy \|\| recoveryBusy \|\| catalogLoading/);
  assert.match(action, /performanceOpen \|\| document\.querySelector/);
  assert.ok(action.indexOf('saveLocal(project)') < action.indexOf('activateOfflineUpdate(update.registration)'));
  assert.match(action, /Could not save before updating:[^]*?return;/);
  assert.ok(action.indexOf('await activateOfflineUpdate') < action.indexOf('window.location.reload()'));
  assert.match(app, /watchOfflineUpdates\(update => offlineUpdate = update\)/);
  assert.ok(app.includes('Schreger has been updated.'));
  assert.ok(app.includes('offlineUpdate?.updated && !updatedNoticeDismissed'));
  assert.match(app, /transportLocked = \$derived\([^\n]*applyingUpdate/);
  assert.ok(!app.includes('class="panic-control"'));
});


test('stamped document identifies its exact offline build without changing on repeated builds', async () => {
  await fixture(async directory => {
    const original = '<html><head><title>Schreger</title></head><body></body></html>';
    await writeFile(join(directory, 'index.html'), original);
    const first = await buildOffline(directory);
    const html = await readFile(join(directory, 'index.html'), 'utf8');
    assert.ok(html.includes(`<meta name="schreger-build" content="${first.version}">`));
    assert.equal((await buildOffline(directory)).version, first.version);
    assert.equal(await readFile(join(directory, 'index.html'), 'utf8'), html);
    await writeFile(join(directory, 'assets/app-A123.js'), 'new javascript');
    const next = await buildOffline(directory);
    assert.notEqual(next.version, first.version);
    const nextHTML = await readFile(join(directory, 'index.html'), 'utf8');
    assert.equal(nextHTML.match(/name="schreger-build"/g).length, 1);
    assert.ok(nextHTML.includes(next.version));
  });
});

test('worker remembers a prior complete cached installation for the migration notice', async () => {
  await fixture(async directory => {
    const build = await buildOffline(directory);
    const worker = workerHarness(await readFile(join(directory, 'sw.js'), 'utf8'));
    worker.storage.set(`music-studio:${worker.scope}:old`, new Map([[`${worker.scope}index.html`, 'old app']]));
    await worker.dispatch('install');
    await worker.dispatch('activate');
    let info;
    await worker.dispatch('message', { data: { type: 'build-info' }, ports: [{ postMessage: value => info = value }] });
    assert.equal(info.version, build.version);
    assert.equal(info.updated, true);
    assert.ok(!worker.storage.has(`music-studio:${worker.scope}:old`));
  });
});

test('an update waiting after the statechange event is discovered by local polling', async () => {
  const client = await offlineClientHarness();
  const reports = [];
  const stop = client.watchOfflineUpdates(report => reports.push(report));
  await client.flush();
  client.registration.installing = client.nextWorker;
  client.registration.dispatchEvent(new Event('updatefound'));
  client.registration.installing = null;
  client.nextWorker.dispatchEvent(new Event('statechange'));
  assert.equal(reports.at(-1).ready, false);
  client.registration.waiting = client.nextWorker;
  client.poll();
  assert.equal(reports.at(-1).ready, true);
  assert.equal(client.messageCount(), 0);
  stop();
});

test('first installation is quiet, existing builds announce changes once, and RC6 upgrades are detected', async () => {
  for (const [options, expected] of [
    [{ loadedBuild: 'new', info: { version: 'new', updated: false } }, false],
    [{ loadedBuild: 'new', previousBuild: 'old', info: { version: 'new', updated: false } }, true],
    [{ loadedBuild: 'new', info: { version: 'new', updated: true } }, true],
    [{ loadedBuild: 'new', previousBuild: 'new', info: { version: 'new', updated: true } }, false]
  ]) {
    const client = await offlineClientHarness(options);
    const reports = [];
    const stop = client.watchOfflineUpdates(report => reports.push(report));
    await client.flush();
    assert.equal(reports.at(-1).updated, expected);
    assert.equal(client.saved.get('music-studio:last-opened-build:/music/'), 'new');
    const count = reports.length;
    client.poll();
    assert.equal(reports.length, count);
    stop();
  }
});

test('a controlling worker from a different build prompts reload, not a success notice', async () => {
  const client = await offlineClientHarness({ loadedBuild: 'old', previousBuild: 'old', info: { version: 'new', updated: true } });
  const reports = [];
  const stop = client.watchOfflineUpdates(report => reports.push(report));
  await client.flush();
  assert.equal(reports.at(-1).reloadRequired, true);
  assert.equal(reports.at(-1).updated, false);
  assert.equal(client.saved.get('music-studio:last-opened-build:/music/'), 'old');
  stop();
});

test('worklet URLs, bank integrity and both entry modules are pinned to this build', async () => {
  await fixture(async directory => {
    await writeFile(join(directory, 'index.html'), '<head><script type="module" src="/sub/assets/app-A123.js"></script></head>');
    await writeFile(join(directory, 'apple-audio-check.html'), '<head><script type="module" src="./apple-audio-check.js"></script></head>');
    await assert.rejects(buildOffline(directory), /Missing audio diagnostics/);
    await writeFile(join(directory, 'apple-audio-check.js'), 'test');
    await writeFile(join(directory, 'apple-probe-processor.js'), 'probe');
    const first = await buildOffline(directory);
    const html = await readFile(join(directory, 'index.html'), 'utf8');
    const diagnostic = await readFile(join(directory, 'apple-audio-check.html'), 'utf8');
    const manifest = text => JSON.parse(text.match(/name="schreger-audio" content='([^']+)'/)[1]);
    const audio = manifest(html);
    assert.deepEqual(manifest(diagnostic), audio);
    assert.match(html, /integrity="sha256-/);
    assert.match(diagnostic, /integrity="sha256-/);
    assert.equal(audio.bank, 'sha256-' + createHash('sha256').update('Fixture soundfonts/generaluser.sf2').digest('base64'));
    assert.equal(Object.keys(audio.modules).length, 3);
    for (const [original, pinned] of Object.entries(audio.modules)) {
      const expected = await readFile(join(directory, original));
      assert.ok(pinned.includes(createHash('sha256').update(expected).digest('hex')));
      assert.deepEqual(await readFile(join(directory, pinned)), expected);
      assert.ok(!first.files.includes('./' + pinned), 'only one offline copy');
    }
    assert.deepEqual(await buildOffline(directory), first);
    await writeFile(join(directory, 'audio/pcm-recorder.js'), 'new recorder');
    await buildOffline(directory);
    const changed = manifest(await readFile(join(directory, 'index.html'), 'utf8'));
    assert.notEqual(changed.modules['audio/pcm-recorder.js'], audio.modules['audio/pcm-recorder.js']);
  });
});

test('scoped, pinned worklet and query navigation stay offline. Cache repairs demand the original digest', async () => {
  await fixture(async directory => {
    const build = await buildOffline(directory);
    const worker = workerHarness(await readFile(join(directory, 'sw.js'), 'utf8'));
    await worker.dispatch('install');
    const html = await readFile(join(directory, 'index.html'), 'utf8');
    const { modules } = JSON.parse(html.match(/name="schreger-audio" content='([^']+)'/)[1]);
    const path = 'audio/spessasynth_processor.min.js';
    const request = new Request(worker.scope + modules[path]);
    const result = await worker.dispatch('fetch', { request });
    assert.equal(await result.text(), 'Cached ' + worker.scope + path);
    const launch = await worker.dispatch('fetch', { request: { url: worker.scope + '?launch=1', mode: 'navigate', method: 'GET' } });
    assert.equal(await launch.text(), 'Cached ' + worker.scope + 'index.html');
    assert.equal(worker.network.length, 0);
    const cache = worker.storage.get(`music-studio:${worker.scope}:${build.version}`);
    cache.delete(worker.scope + path);
    const repaired = await worker.dispatch('fetch', {request});
    assert.equal(await repaired.text(), 'Network ' + worker.scope + path);
    const [download] = worker.network;
    assert.equal(download.integrity, worker.integrityRequests.find(r => r.url === download.url).integrity);
    assert.equal(download.redirect, 'error');
    assert.equal(download.cache, 'reload');
    assert.ok(cache.has(worker.scope + path));
  });
});

test('worker discards a byte-correct module with an invalid JavaScript MIME type', async () => {
  await fixture(async directory => {
    const build = await buildOffline(directory);
    const worker = workerHarness(await readFile(join(directory, 'sw.js'), 'utf8'), false, 'application/octet-stream');
    const old = `music-studio:${worker.scope}:before`;
    worker.storage.set(old, new Map());
    await assert.rejects(worker.dispatch('install'), /Wrong content type/);
    assert.ok(worker.storage.has(old));
    assert.ok(!worker.storage.has(`music-studio:${worker.scope}:${build.version}`));
  });
});
