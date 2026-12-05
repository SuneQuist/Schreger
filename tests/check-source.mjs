import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import typescript from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const sourceDirectory = join(root, 'src');

const requiredFiles = [
  'src/main.ts',
  'src/App.svelte',
  'src/app.css',
  'tests/run-core.mjs',
  'tests/core.test.cjs',
  'tests/tsconfig.json',
  'public/audio/pcm-recorder.js',
  'public/manifest.webmanifest',
  'public/icons/icon-192.png',
  'public/icons/icon-512.png',
  'public/favicon.ico',
  'public/favicon-16x16.png',
  'public/favicon-32x32.png',
  'public/apple-touch-icon.png',
  'scripts/prepare-audio.mjs',
  'scripts/build-offline.mjs',
  'scripts/service-worker.js',
  'tests/offline.test.mjs',
  'tests/import.test.cjs',
  'tests/catalog.test.cjs',
  'tests/recognition-setup.test.mjs',
  'scripts/prepare-omr.mjs',
  'src/components/ScoreImport.svelte',
  'src/core/import/musicxml.ts',
  'src/core/import/repeats.ts',
  'src/core/import/midi.ts',
  'src/core/import/mxl.ts',
  'src/core/import/placement.ts',
  'src/import/recognition.ts',
  'examples/import-demo.musicxml',
  'tests/fixtures/import-demo.musicxml',
  'src/core/project.ts',
  'tests/module-init.test.mjs',
  'src/components/InstrumentPicker.svelte',
  'src/core/catalog.ts',
  'src/storage/catalog.ts',
  'src/ui/timeline-viewport.ts',
  'src/components/ZoomControls.svelte',
  'src/components/TimelinePosition.svelte',
  'tests/viewport.test.cjs',
  'tests/arrangement.test.cjs',
  'src/components/ArrangementEditor.svelte',
  'src/core/arrangement.ts',
  'src/core/notation/page.ts',
  'src/core/duration.ts',
  'tests/duration.test.cjs',
  'src/ui/branding.ts',
  'public/branding.css',
  'tests/branding.test.cjs',
  'src/import/score-file.ts',
  'src/ui/file-drop.ts',
  'tests/file-drop.test.cjs',
  'src/core/note-geometry.ts',
  'tests/note-edit.test.cjs',
  'src/ui/commands.ts',
  'src/components/CommandReference.svelte',
  'tests/commands.test.cjs',
  'src/ui/transport-keys.ts',
  'src/audio/gain.ts',
  'tests/navigation.test.cjs',
  'src/core/harmony.ts',
  'src/components/HarmonyPanel.svelte',
  'tests/harmony.test.cjs',
  'tests/touch.test.cjs',
  'tests/compact-layout.html',
  'tests/mobile-pan.html',
  'tests/grid-labels.html',
  'src/components/TheoryReference.svelte',
  'src/components/MobileSettings.svelte',
  'src/components/NoteActions.svelte',
  'src/ui/theory.ts',
  'src/ui/touch-gestures.ts',
  'tests/theory.test.cjs',
  'tests/gestures.test.cjs',
  'src/components/Soundboard.svelte',
  'src/components/SoundKnob.svelte',
  'src/components/SoundAnalyzer.svelte',
  'src/audio/monitor.ts',
  'src/audio/track-monitor.ts',
  'src/ui/knob.ts',
  'public/textures/soundboard-wood.webp',
  'tests/soundboard.test.cjs',
  'src/core/performance.ts',
  'src/audio/performance.ts',
  'src/editors/InstrumentSurface.svelte',
  'src/editors/PerformanceEditor.svelte',
  'tests/performance.test.cjs'
];

function collectSourceFiles(directory) {
  const files = [];

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);

    if (entry.isDirectory()) {
      files.push(...collectSourceFiles(path));
    } else if (path.endsWith('.ts') || path.endsWith('.svelte')) {
      files.push(path);
    }
  }

  return files;
}

function scriptContent(path) {
  const text = readFileSync(path, 'utf8');

  if (!path.endsWith('.svelte'))
    return text;

  return [...text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)]
    .map(match => match[1])
    .join('\n');
}

function localModuleExists(importer, specifier) {
  const target = resolve(dirname(importer), specifier.split('?')[0]);
  const candidates = [
    target,
    `${target}.ts`,
    `${target}.js`,
    `${target}.svelte`,
    join(target, 'index.ts'),
    join(target, 'index.js')
  ];

  return candidates.some(path => existsSync(path) && statSync(path).isFile());
}

const missing = requiredFiles.filter(path => !existsSync(join(root, path)));
let importCount = 0;

for (const file of collectSourceFiles(sourceDirectory)) {
  const content = scriptContent(file);
  const imports = typescript.preProcessFile(content, true, true).importedFiles;

  for (const imported of imports) {
    const specifier = imported.fileName;

    if (!specifier.startsWith('.'))
      continue;

    importCount++;

    if (!localModuleExists(file, specifier))
      missing.push(`${relative(root, file)} -> ${specifier}`);
  }
}

assert.equal(missing.length, 0, `Missing project files:\n${missing.join('\n')}`);

console.log(`Source integrity passed: ${importCount} relative imports and ${requiredFiles.length} required files.`);
