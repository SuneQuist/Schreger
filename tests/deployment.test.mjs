import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:http';
import { prepareDiagnostics, diagnosticFiles } from '../scripts/prepare-diagnostics.mjs';
import { serveFile, testPolicy } from '../scripts/serve-local.mjs';

test('source overlay creates each check once and preserves custom files', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'diagnostics-'));
  try {
    const url = pathToFileURL(directory + sep);
    await prepareDiagnostics(url);
    for (const file of diagnosticFiles)
      assert.deepEqual(await readFile(join(directory, file)), await readFile(new URL('../scripts/diagnostics/' + file, import.meta.url)));
    await writeFile(join(directory, diagnosticFiles[0]), 'customized page');
    await prepareDiagnostics(url);
    assert.equal(await readFile(join(directory, diagnosticFiles[0]), 'utf8'), 'customized page');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('diagnostic page and worklet are served as real same-origin files under a script-src self policy', async () => {
  const server = createServer((req, res) => serveFile(req, res, new URL('../scripts/diagnostics/', import.meta.url), testPolicy));
  try {
    await new Promise((resolve, reject) => server.on('error', reject).listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}/`;
    for (const path of diagnosticFiles) {
      const response = await fetch(base + path, { method: 'HEAD' });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type').split(';')[0], path.endsWith('.html') ? 'text/html' : 'text/javascript');
      assert.equal(response.headers.get('cache-control'), 'no-cache');
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(response.headers.get('content-security-policy'), testPolicy);
    }
    assert.equal((await fetch(base + 'missing-module.js')).status, 404);
  } finally { server.close(); }
});
