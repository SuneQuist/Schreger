import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import typescript from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const sourceDirectory = join(root, 'src');

const requiredFiles = [
  'src/main.ts','src/audio/ring-analysis.ts','src/audio/ring-voice.ts','tests/ring-texture.test.cjs',
  'src/audio/attack-motion.ts','src/audio/attack-shape.ts','src/audio/attack-fit.ts','src/audio/stage-trace.ts',
  'src/components/AttackMotion.svelte','src/components/StageTrace.svelte',
  'tests/attack-motion.test.cjs','tests/attack-shape.test.cjs','tests/attack-fit.test.cjs','tests/stage-trace.test.cjs',
  'scripts/prepare-rc40.mjs','src/audio/mode-fit.ts','scripts/peak-check.cjs',
  'tests/mode-control.test.cjs','tests/peak-motion.test.cjs','tests/strike-timing.test.cjs','tests/mode-fit.test.cjs',
  'scripts/prepare-rc39.mjs','scripts/g2-replay.cjs','scripts/validate-g2.cjs','tests/experiment-f.py',
  'src/App.svelte',
  'src/styles/index.css',
  'src/styles/theme.css',
  'src/styles/base.css',
  'src/styles/controls.css',
  'src/styles/layout.css',
  'src/styles/arrangement.css',
  'src/styles/instrument.css',
  'src/styles/score.css',
  'src/styles/dialogs.css',
  'src/styles/mobile.css',
  'src/ui/adaptive-layout.ts',
  'src/ui/playback-refresh.ts',
  'tests/playback-refresh.test.cjs',
  'tests/playback-performance.test.cjs',
  'src/ui/pitch-viewport.ts',
  'src/audio/scheduler.ts',
  'tests/close-gaps.test.cjs',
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
  'src/components/About.svelte',
  'tests/soundfont-formats.test.cjs',
  'public/licenses/MuseScore_General_LICENSE.txt',
  'public/licenses/MuseScore_General_Sample_Sources.csv',
  'public/licenses/Roboto_LICENSE.txt',
  'public/licenses/JacquardaBastarda9_OFL.txt',
  'public/licenses/Yarndings20Charted_OFL.txt',
  'public/licenses/SCC_Taiko_Drums_original_README.txt',
  'src/core/catalog.ts',
  'src/storage/catalog.ts',
  'src/ui/timeline-viewport.ts',
  'src/ui/workspace-views.ts',
  'tests/refinement.test.cjs',
  'tests/reliability.test.cjs',
  'tests/automation.test.cjs',
  'src/core/automation.ts',
  'src/components/AutomationPanel.svelte',
  'src/audio/abort.ts',
  'src/components/ZoomControls.svelte',
  'src/components/TimelinePosition.svelte',
  'tests/viewport.test.cjs',
  'tests/arrangement.test.cjs',
  'tests/section-integration.test.cjs',
  'src/components/ArrangementEditor.svelte',
  'src/core/arrangement.ts',
  'src/core/arrangement-render.ts',
  'src/components/SectionPlacementDialog.svelte',
  'tests/volume.test.cjs',
  'src/audio/live-sound.ts',
  'tests/live-sound.test.cjs',
  'src/ui/sound-history.ts',
  'tests/sound-history.test.cjs',
  'src/core/track-order.ts',
  'src/core/source-navigation.ts',
  'tests/source-navigation.test.cjs',
  'tests/editing-tools.test.cjs',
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
  'src/ui/numbers.ts',
  'src/ui/sound-search.ts',
  'src/audio/match-distance.ts',
  'src/audio/match-reference.ts',
  'src/audio/match-policy.ts', 'src/audio/rc37-phase.ts', 'src/audio/rc37-meter.ts', 'src/audio/rc37-joint.ts', 'src/components/PhaseTable.svelte', 'tests/match-policy.test.cjs', 'tests/match-voices.test.cjs','tests/deep-set-browser.cjs', 'src/audio/match-spectrum.ts', 'tests/match-spectrum.test.cjs','tests/match-joint.test.cjs','tests/match-ring.test.cjs','tests/match-phase.test.cjs',
  'src/components/HarmonicComparison.svelte','src/components/MatchSet.svelte','src/components/MatchReport.svelte',
  'src/components/MatchLocks.svelte',
  'src/core/contour.ts', 'src/audio/contour-voice.ts', 'src/audio/sample-contour.ts', 'src/audio/match-objectives.ts',
  'src/audio/harmonic-motion.ts', 'src/audio/drum-clarity.ts', 'tests/harmonic-motion.test.cjs',
  'src/components/DrumMic.svelte', 'tests/drum-mic-browser.cjs',
  'tests/drum-clarity-ui-browser.cjs', 'tests/transport-end-browser.cjs',
  'src/core/fingerprint.ts', 'src/audio/excitation.ts', 'src/audio/match-character.ts', 'src/audio/resonance-voice.ts', 'src/audio/fingerprint-analysis.ts',
  'src/components/ExcitationPanel.svelte', 'src/components/FingerprintPanel.svelte', 'src/ui/fingerprint-presets.ts',
  'tests/excitation.test.cjs', 'tests/fingerprint-analysis.test.cjs', 'tests/fingerprint.test.cjs',
  'tests/fingerprint-ui-browser.cjs', 'tests/excitation-ui-browser.cjs', 'tests/fingerprint-browser.cjs',
  'src/components/ContourPanel.svelte', 'tests/contour.test.cjs', 'tests/contour-browser.cjs', 'tests/contour-ui-browser.cjs',
  'tests/sample-contour.test.cjs', 'tests/match-objectives.test.cjs', 'tests/string-detail.test.cjs', 'tests/analogue.test.cjs',
  'src/audio/match-fields.ts', 'src/audio/match-wave.ts', 'src/audio/match-physical.ts', 'src/audio/match-effects.ts',
  'tests/match-depth.test.cjs', 'tests/match-physical.test.cjs', 'tests/match-effects.test.cjs', 'tests/match-wave.test.cjs',
  'src/core/note-colour.ts',
  'tests/match-distance.test.cjs',
  'tests/match-reference.test.cjs',
  'tests/note-colour.test.cjs',
  'tests/reference-match-browser.cjs',
  'tests/note-colour-browser.cjs',
  'src/ui/reveal-setting.ts',
  'src/components/SoundSearch.svelte',
  'tests/sound-search.test.cjs',
  'tests/sound-search-browser.cjs',
  'tests/numbers.test.cjs',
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
  'src/components/ContextMenu.svelte',
  'src/ui/context-menu.ts',
  'src/components/SoundKnob.svelte',
  'src/components/SoundAnalyzer.svelte',
  'src/audio/monitor.ts',
  'src/audio/track-monitor.ts',
  'src/ui/knob.ts',
  'public/textures/soundboard-wood.svg',
  'LICENSE',
  'public/licenses/Schreger_AGPL-3.0.txt',
  'public/privacy.txt',
  'scripts/build-release.mjs',
  'scripts/approve-wood-texture.mjs',
  'release-assets.json',
  'tests/release.test.mjs',
  'tests/soundboard.test.cjs',
  'src/core/performance.ts',
  'src/audio/performance.ts',
  'src/editors/InstrumentSurface.svelte',
  'src/editors/PerformanceEditor.svelte',
  'tests/performance.test.cjs',
  'tests/composition-tools.test.cjs',
  'src/components/TimelineOverview.svelte',
  'src/ui/midi-input.ts',
  'tests/navigation-recording.test.cjs'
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

// The global stylesheet entry point is part of the production import graph.
const styleDirectory = join(sourceDirectory, 'styles');
const styleEntry = readFileSync(join(styleDirectory, 'index.css'), 'utf8');
const styleImports = [...styleEntry.matchAll(/@import\s+["']\.\/([^"']+\.css)["']\s*;/g)].map(match => match[1]);
const styleFiles = readdirSync(styleDirectory).filter(file => file.endsWith('.css') && file !== 'index.css');

assert.deepEqual([...styleImports].sort(), [...styleFiles].sort(), 'Every shared stylesheet must be imported exactly once.');
assert.equal(styleImports[0], 'theme.css');
assert.equal(styleImports.at(-1), 'mobile.css');

assert.equal(missing.length, 0, `Missing project files:\n${missing.join('\n')}`);

console.log(`Source integrity passed: ${importCount} relative imports and ${requiredFiles.length} required files.`);
