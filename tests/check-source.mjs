import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import typescript from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const sourceDirectory = join(root, 'src');

const requiredFiles = [
  'src/components/HumanizePanel.svelte','src/core/humanize-review.ts','src/core/humanize-worker.ts',
  'src/core/humanize-history.ts','src/core/humanize-performance.ts','src/audio/humanize-analysis.ts',
  'scripts/prepare-rc64-3.mjs','scripts/RC64.3.md','tests/rc643-player.py','tests/rc643-study.cjs','tests/humanize-performance.test.cjs','tests/humanize-review.test.cjs',
  'tests/humanize-sound.test.cjs','tests/humanize-browser.cjs','tests/humanize-launcher.cjs',
  'scripts/prepare-rc64-2.mjs','src/core/phrase-actions.ts','src/audio/gesture-voice.ts','src/ui/note-review.ts',
  'tests/adjust-phrase-browser.cjs','tests/audio-gestures.test.cjs','tests/phrase-actions.test.cjs',
  'tests/rc642-phrases.cjs','tests/rc642-live.cjs','tests/rc642-measure.py','tests/rc642-verify.mjs','tests/rc642-player.cjs','tests/rc642-player.py',
  'scripts/prepare-rc64-1.mjs','src/components/CompositionPanel.svelte','src/core/performance-controls.ts',
  'tests/composition-browser.cjs','tests/controller-reconstruction.test.cjs','tests/controller-fixture.cjs','tests/controller-benchmark.cjs',
  'scripts/prepare-rc64.mjs','src/components/Reevaluate.svelte','src/core/reconstruction-worker.ts',
  'src/core/reconstruct-score.ts','src/core/reconstruction.ts','src/core/balance-mix.ts','src/core/recommend-presets.ts',
  'src/audio/balance-analysis.ts','src/audio/recommend-analysis.ts','src/components/BalancePanel.svelte',
  'tests/reconstruction.test.cjs','tests/reconstruct-score.test.cjs','tests/balance-mix.test.cjs','tests/reconstruction-browser.cjs',
  'src/core/live-phrase.ts','tests/interpretation-browser.cjs','scripts/serve-local.mjs',
  'scripts/prepare-rc63-1.mjs','src/components/Interpretation.svelte','src/core/intelligence.ts',
  'src/core/phrase-performance.ts','src/core/phrase-decisions.ts','src/core/family-touch.ts',
  'src/core/instrument-profile.ts','src/audio/instrument-analysis.ts','src/audio/instrument-probes.ts',
  'src/audio/instrument-worker.ts','src/core/reference-guidance.ts','src/audio/reference-intelligence.ts',
  'tests/phrase-performance.test.cjs','tests/instrument-profile.test.cjs','tests/reference-intelligence.test.cjs','tests/intelligence.test.cjs',
  'scripts/prepare-rc63.mjs','tests/string-phrase-browser.cjs','scripts/pcm-recorder.js','src/audio/string-harmonics.ts','src/audio/string-checks.ts','src/core/turn-support.ts',
  'scripts/prepare-rc62.mjs','src/audio/string-readout.ts','src/audio/check-string-timing.ts','src/audio/string-support.ts',
  'src/core/string-timing.ts','src/audio/string-zone-worker.ts','tests/matched-clock.test.cjs','tests/string-timing.test.cjs','tests/string-timing-browser.cjs',
  'src/core/return-links.ts','tests/return-links-browser.cjs',
  'scripts/prepare-rc61.mjs','src/audio/string-choice.ts','src/audio/link-endings.ts','src/components/ActionIcon.svelte','tests/button-layout-browser.cjs','tests/preset-first.test.cjs','tests/playback-modes.test.cjs',
  'tests/soundfont-comparison-browser.cjs',
  'tests/quick-run-browser.cjs',
  'src/core/humanize.ts',
  'scripts/prepare-rc60.mjs','src/core/finish-links.ts','tests/finish-links-browser.cjs','src/components/PlaybackSound.svelte','src/components/PhraseDifference.svelte','tests/enhancement-visual-browser.cjs','src/audio/phrase-difference.ts','src/audio/piano-balance.ts','src/core/piano-trim.ts','tests/piano-balance.test.cjs','tests/playback-sound-browser.cjs',
  'scripts/prepare-rc59.mjs','src/audio/phrase-reuse.ts','src/audio/soundfont-comparison.ts','src/components/SoundfontComparison.svelte','tests/soundfont-comparison.test.cjs','src/core/ring-preview.ts','src/audio/match-phrase.ts','tests/open-browser.cjs',
  'src/core/slap-preview.ts','src/audio/slap-audition.ts','src/components/SlapPreview.svelte',
  'scripts/prepare-rc58.mjs','scripts/restore-study-banks.mjs','tests/ring-preview.test.cjs','scripts/prepare-rc57.mjs','tests/slap-preview.test.cjs','tests/slap-audition.test.cjs','tests/slap-browser.cjs',
  'src/audio/layer-cache.ts','src/audio/shared-probes.ts',
  'scripts/prepare-rc56.mjs','src/audio/layer-interaction.ts','tests/layer-interaction.test.cjs','tests/block-motion.test.cjs',
  'src/components/EnhancementPanel.svelte','tests/enhancement-browser.cjs','tests/enhancement.test.cjs',
  'src/core/enhancement.ts','src/audio/enhancement.ts','tests/enhancement-playback.test.cjs',
  'src/audio/body-motion.ts','src/audio/body-analysis.ts','src/audio/layer-session.ts','src/audio/stem.ts','src/audio/audition-phrase.ts',
  'src/audio/layer-analysis.ts','src/audio/phrase-comparison.ts','src/audio/layer-motion.ts','src/core/layer-recovery.ts',
  'tests/layer-analysis.test.cjs','tests/shape-queue.test.cjs','tests/shape-queue-browser.cjs','scripts/prepare-rc53.mjs',
  'scripts/prepare-rc55.mjs','src/audio/upper-balance.ts','src/audio/contact-guard.ts',
  'tests/contact-guard.test.cjs','tests/upper-balance.test.cjs','tests/gesture-routing-browser.cjs',
  'scripts/prepare-rc52.mjs','src/audio/body-fit.ts','src/core/kept-gesture.ts','src/core/gesture-tone.ts',
  'tests/body-fit.test.cjs','tests/gesture-tone.test.cjs','tests/reference-grid.test.cjs',
  'tests/reference-grid-browser.cjs','tests/auto-replay-browser.cjs',
  'src/ui/track-profiles.ts','tests/track-profiles.test.cjs','src/components/TrackProfile.svelte',
  'scripts/prepare-rc51.mjs','src/audio/song-context.ts','src/audio/strike-treble.ts','src/audio/treble-decay.ts',
  'tests/treble-decay.test.cjs','tests/song-context.test.cjs','tests/song-context-browser.cjs','src/components/SongReview.svelte',
  'scripts/prepare-rc50.mjs','src/audio/texture-fit.ts','src/audio/contact-leak.ts','tests/texture-fit.test.cjs','scripts/prepare-rc49.mjs','src/audio/contact-fit.ts','src/audio/sustain-fit.ts','src/audio/treble-fit.ts','src/audio/rise-fit.ts','src/audio/sample-rise.ts','tests/rise-fit.test.cjs','tests/sustain-fit.test.cjs','tests/treble-fit.test.cjs',
  'tests/deep-presets.test.cjs','tests/preset-deep-browser.cjs',
  'scripts/prepare-rc47.mjs','src/audio/preset-attack.ts',
  'scripts/prepare-rc46.mjs','src/audio/deep-presets.ts','src/audio/preset-phase.ts',
  'scripts/prepare-rc45.mjs','src/audio/preset-worker.ts','src/audio/preset-sampler.ts','src/audio/preset-profile.ts',
  'src/audio/preset-selection.ts','src/audio/preset-search.ts','src/storage/preset-cache.ts','src/components/PresetResults.svelte',
  'scripts/prepare-rc44.mjs','src/audio/upper-fit.ts','src/audio/joint-return.ts','src/audio/refinement.ts',
  'scripts/prepare-rc43.mjs','src/audio/partials-score.ts','src/audio/strike-branches.ts',
  'scripts/prepare-rc42.mjs','src/audio/contact-return.ts','src/audio/return-fit.ts','src/audio/partial-path.ts','src/audio/strike-search.ts','src/audio/motion-score.ts',
  'src/audio/bridge-voice.ts','src/audio/bridge-fit.ts','src/audio/harmonic-fit.ts',
  'tests/recovery.test.cjs','tests/rc42-roundtrip.test.cjs','tests/bridge-voice.test.cjs','tests/strike-search.test.cjs',
  'src/main.ts','src/audio/ring-analysis.ts','src/audio/ring-voice.ts','tests/ring-texture.test.cjs',
  'src/audio/evolution-fit.ts','src/audio/treble-voice.ts','src/audio/attack-motion.ts','src/audio/attack-shape.ts','src/audio/attack-fit.ts','src/audio/stage-trace.ts',
  'src/components/AttackMotion.svelte','src/components/StageTrace.svelte',
  'tests/attack-motion.test.cjs','tests/attack-shape.test.cjs','tests/attack-fit.test.cjs','tests/stage-trace.test.cjs',
  'scripts/prepare-rc40.mjs','src/audio/mode-fit.ts','scripts/peak-check.cjs',
  'tests/pulse-development.test.cjs','tests/upper-modes.test.cjs','tests/onset-trade.test.cjs','tests/evolution.test.cjs','tests/mode-control.test.cjs','tests/peak-motion.test.cjs','tests/strike-timing.test.cjs','tests/mode-fit.test.cjs',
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
