import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import typescript from 'typescript';
import { DOMParser } from '@xmldom/xmldom';

const require = createRequire(import.meta.url);
const compiler = require.resolve('typescript/bin/tsc');
const config = fileURLToPath(new URL('./tsconfig.json', import.meta.url));

function prepareNativeImports(directory) {
  // Vite resolves extensionless imports. Native Node ESM needs an explicit
  // extension, so adjust only the temporary compiled test files.
  const files = readdirSync(directory, { recursive: true });

  for (const file of files) {
    if (!file.endsWith('.js'))
      continue;

    const path = join(directory, file);
    let source = readFileSync(path, 'utf8');
    const imports = typescript.preProcessFile(source, true, true).importedFiles;

    for (const entry of imports.reverse()) {
      if (!entry.fileName.startsWith('.') || extname(entry.fileName))
        continue;

      const start = entry.pos + 1;
      const end = start + entry.fileName.length;

      assert.equal(source.slice(start, end), entry.fileName);
      source = source.slice(0, end) + '.js' + source.slice(end);
    }

    writeFileSync(path, source);
  }
}

test('native ES modules initialize in either order and load the MusicXML demo', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'schreger-esm-'));

  try {
    const compile = spawnSync(process.execPath, [
      compiler,
      '--project', config,
      '--module', 'ES2022',
      '--moduleResolution', 'bundler',
      '--outDir', directory
    ], { encoding: 'utf8' });

    assert.equal(compile.status, 0, compile.error?.message ?? compile.stdout + compile.stderr);

    writeFileSync(join(directory, 'package.json'), '{"type":"module"}');
    prepareNativeImports(directory);

    // Run each cold import in a separate process. A successful previous import
    // must not hide a module initialization error in the opposite order.
    for (const first of ['project', 'composition']) {
      const second = first === 'project' ? 'composition' : 'project';
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
        import assert from 'node:assert/strict';
        await import('./core/${first}.js');
        await import('./core/${second}.js');
        const { PPQ } = await import('./core/project.js');
        const { MIN_COPY_TICKS } = await import('./core/composition.js');
        assert.equal(PPQ, 960);
        assert.equal(MIN_COPY_TICKS, 120);
      `], { cwd: directory, encoding: 'utf8' });

      assert.equal(result.status, 0, result.error?.message ?? result.stdout + result.stderr);
    }

    globalThis.DOMParser = DOMParser;

    const projectUrl = pathToFileURL(join(directory, 'core/project.js')).href;
    const { demoProject } = await import(projectUrl);
    const xml = readFileSync(new URL('./fixtures/import-demo.musicxml', import.meta.url), 'utf8');
    const demo = await demoProject(xml, []);

    assert.deepEqual(demo.tracks.map(track => track.instrument.program), [40, 42]);
    assert.deepEqual(demo.tracks.map(track => track.notes.length), [5, 3]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
