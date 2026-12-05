import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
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
function workerHarness(source, failInstall = false) {
  const scope = 'https://studio.example/music/';
  const storage = new Map();
  const listeners = new Map();
  let claimed = false;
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
          cache.set(request.url, `Cached ${request.url}`);
        }
      },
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
    caches,
    self: {
      registration: { scope },
      clients: { async claim() { claimed = true; } },
      addEventListener(name, callback) { listeners.set(name, callback); }
    },
    async fetch(request) {
      network.push(request.url);

      return `Network ${request.url}`;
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

  return { scope, storage, network, integrityRequests, dispatch, claimed: () => claimed };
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

    assert.equal(navigation, `Cached ${worker.scope}index.html`);
    assert.equal(audio, `Cached ${worker.scope}soundfonts/generaluser.sf2`);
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
