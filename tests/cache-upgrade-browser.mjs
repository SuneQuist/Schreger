// node tests/cache-upgrade-browser.mjs path/to/previous/dist [dist]
// Use two complete, immutable local dist folders served in turn on one origin.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { serveFile, testPolicy } from '../scripts/serve-local.mjs';

const previous = resolve(process.argv[2]);
const current = resolve(process.argv[3] || 'dist');
const version = async directory => (await readFile(join(directory,'index.html'),'utf8')).match(/name="schreger-build" content="([^"]+)"/)[1];
const oldId = await version(previous), newId = await version(current);
assert.notEqual(oldId, newId);
let directory = previous, mismatch = false;
const log = record => console.log(JSON.stringify(record));
const server = createServer((req, res) => {
  if (mismatch && req.url === '/audio/spessasynth_processor.min.js') {
    res.writeHead(200, {'Content-Type':'text/javascript','Cache-Control':'no-store'});
    return res.end('/* an incompatible processor */');
  }
  return serveFile(req, res, directory, testPolicy);
});
await new Promise((ok, fail) => server.on('error', fail).listen(0, '127.0.0.1', ok));
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({ headless:true, executablePath:process.env.CHROMIUM_PATH,
  args:['--autoplay-policy=user-gesture-required','--disable-dev-shm-usage'] });

async function status(page) {
  return page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    const ask = (worker, type) => new Promise((ok, fail) => {
      const pair = new MessageChannel();
      const timer = setTimeout(() => fail(Error('No response from ' + type)), 10000);
      pair.port1.onmessage = event => { clearTimeout(timer); ok(event.data); };
      worker.postMessage({type}, [pair.port2]);
    });
    return {
      document:document.querySelector('[name="schreger-build"]').content,
      worker:await ask(navigator.serviceWorker.controller, 'build-info'),
      waiting:reg.waiting ? await ask(reg.waiting, 'build-info') : null,
      offline:await ask(navigator.serviceWorker.controller, 'offline-status'),
      caches:await caches.keys()
    };
  });
}
async function load(page) {
  page.on('pageerror', e => log({pageError:e.message}));
  await page.goto(origin);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, {timeout:60000});
  return status(page);
}
async function activate(page) {
  return page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    const pair = new MessageChannel();
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => fail(Error('Activation request timed out')), 10000);
      pair.port1.onmessage = e => { clearTimeout(timer); ok(e.data); };
      reg.waiting.postMessage({type:'activate-update'}, [pair.port2]);
    });
  });
}
try {
  log({platform:process.platform, chromium:browser.version(), oldId, newId, policy:testPolicy});
  const context = await browser.newContext(), page = await context.newPage();
  const old = await load(page);
  log({step:'previous',...old});
  assert.equal(old.document, oldId);
  assert.equal(old.worker.version, oldId);
  assert.ok(old.offline.complete);
  directory = current;
  mismatch = true;
  const rejected = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => fail(Error('Invalid update did not settle')), 45000);
      reg.addEventListener('updatefound', () => {
        const worker = reg.installing;
        worker.addEventListener('statechange', () => {
          if (worker.state === 'redundant' || worker.state === 'installed') {
            clearTimeout(timer); ok(worker.state);
          }
        });
      }, {once:true});
      reg.update().catch(fail);
    });
  });
  const retained = await status(page);
  log({step:'bad processor rejected',rejected,...retained});
  assert.equal(rejected, 'redundant');
  assert.equal(retained.worker.version, oldId);
  assert.ok(retained.offline.complete);
  mismatch = false;
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update().then(() => null));
  await page.waitForFunction(async () => !!(await navigator.serviceWorker.getRegistration()).waiting, null, {timeout:60000});
  let waiting = await status(page);
  for (let retries = 0; retries < 60 && !waiting.waiting; retries++) {
    await page.waitForTimeout(500);
    waiting = await status(page);
  }
  log({step:'waiting',...waiting});
  assert.equal(waiting.worker.version, oldId);
  assert.equal(waiting.waiting.version, newId);
  const other = await context.newPage();
  await other.goto(origin);
  const refusal = await activate(page);
  log({step:'two windows',...refusal});
  assert.equal(refusal.accepted, false);
  await other.close();
  await page.waitForTimeout(300);
  const activation = await activate(page);
  assert.equal(activation.accepted, true);
  await page.waitForFunction(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    return !reg.waiting && reg.active?.state === 'activated' && reg.active === navigator.serviceWorker.controller;
  });
  await context.setOffline(true);
  await page.goto(origin + '/?from=shortcut');
  const updated = await status(page);
  log({step:'offline after upgrade',...updated});
  assert.equal(updated.worker.version, newId);
  assert.equal(updated.document, newId);
  assert.ok(updated.offline.complete && updated.worker.updated);
  assert.ok(!updated.caches.some(name=>name.endsWith(oldId)));
  await page.goto(origin + '/apple-audio-check.html');
  await page.locator('[data-test=synth2]').click();
  await page.waitForFunction(() => !document.querySelector('[data-test]').disabled);
  const checks = (await page.locator('#report').textContent()).trim().split('\n').map(JSON.parse);
  const violin = checks.find(r => r.step === 'result');
  log({step:'offline worklet and bank playback',checks});
  assert.ok(violin && violin.peak > 0 && !violin.fault && violin.clockSeconds > 0);
  await context.setOffline(false);
  const probe = 'audio/spessasynth_processor.min.js';
  const fetchAfterEviction = async () => page.evaluate(async ({probe,newId}) => {
    const cache = await caches.open((await caches.keys()).find(n => n.endsWith(newId)));
    const modules = JSON.parse(document.querySelector('[name="schreger-audio"]').content).modules;
    await cache.delete(probe);
    try {
      const bytes = await (await fetch(modules[probe])).arrayBuffer();
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(n=>n.toString(16).padStart(2,'0')).join('');
    } catch { return null; }
  },{probe,newId});
  mismatch = true;
  const rejectedRepair = await fetchAfterEviction();
  mismatch = false;
  const repaired = await fetchAfterEviction();
  log({step:'digest enforced during repair', rejectedRepair, repaired});
  assert.equal(rejectedRepair, null);
  assert.equal(repaired, createHash('sha256').update(await readFile(join(current,probe))).digest('hex'));
  assert.ok((await status(page)).offline.complete);
  await context.close();
  const fresh = await browser.newContext(), first = await load(await fresh.newPage());
  log({step:'fresh install', ...first});
  assert.equal(first.document, newId);
  assert.equal(first.worker.version, newId);
  assert.equal(first.worker.updated, false);
  assert.ok(first.offline.complete);
  await fresh.close();
  log({passed:true});
} finally { await browser.close(); server.close(); }
