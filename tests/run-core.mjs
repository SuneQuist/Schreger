import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import typescript from 'typescript';

const require = createRequire(import.meta.url);
const compiler = require.resolve('typescript/bin/tsc');
const config = fileURLToPath(new URL('./tsconfig.json', import.meta.url));
const testFiles = ['humanize-performance.test.cjs','humanize-review.test.cjs','humanize-sound.test.cjs','phrase-actions.test.cjs','audio-gestures.test.cjs','controller-reconstruction.test.cjs','reconstruction.test.cjs','reconstruct-score.test.cjs','balance-mix.test.cjs','audio-readiness.test.cjs','adaptive-routing.test.cjs','intelligence.test.cjs','instrument-profile.test.cjs','phrase-performance.test.cjs','reference-intelligence.test.cjs','matched-clock.test.cjs','string-timing.test.cjs','playback-modes.test.cjs','preset-first.test.cjs','piano-balance.test.cjs','soundfont-comparison.test.cjs','ring-preview.test.cjs','slap-preview.test.cjs','slap-audition.test.cjs','block-motion.test.cjs','layer-interaction.test.cjs','shape-queue.test.cjs','layer-analysis.test.cjs','enhancement.test.cjs','enhancement-playback.test.cjs','contact-guard.test.cjs','upper-balance.test.cjs','body-fit.test.cjs','reference-grid.test.cjs','gesture-tone.test.cjs','track-profiles.test.cjs','treble-decay.test.cjs','song-context.test.cjs','texture-fit.test.cjs','rise-fit.test.cjs','sustain-fit.test.cjs','treble-fit.test.cjs','deep-presets.test.cjs','preset-sampler.test.mjs','preset-search.test.cjs','auto-performance.test.cjs','auto-playback.test.cjs','dsp-efficiency.test.cjs','core.test.cjs', 'import.test.cjs', 'catalog.test.cjs', 'viewport.test.cjs', 'arrangement.test.cjs', 'section-integration.test.cjs', 'duration.test.cjs', 'branding.test.cjs', 'file-drop.test.cjs', 'note-edit.test.cjs', 'velocity-loop.test.cjs', 'commands.test.cjs', 'navigation.test.cjs', 'module-init.test.mjs', 'harmony.test.cjs', 'touch.test.cjs', 'theory.test.cjs', 'gestures.test.cjs', 'soundboard.test.cjs', 'performance.test.cjs', 'performance-placement.test.cjs', 'source-navigation.test.cjs', 'composition-tools.test.cjs', 'editing-tools.test.cjs', 'close-gaps.test.cjs', 'playback-refresh.test.cjs', 'playback-performance.test.cjs', 'volume.test.cjs', 'master.test.cjs', 'realism.test.cjs', 'live-sound.test.cjs', 'sound-history.test.cjs', 'navigation-recording.test.cjs', 'refinement.test.cjs', 'reliability.test.cjs', 'automation.test.cjs', 'soundfont-formats.test.cjs', 'numbers.test.cjs', 'sound-search.test.cjs', 'notifications.test.cjs', 'transport-voice.test.cjs', 'audio-tracks.test.cjs', 'articulation-data.test.cjs', 'string-layout.test.cjs', 'bass-model.test.cjs', 'processing.test.cjs', 'physical.test.cjs', 'physical-integration.test.cjs', 'fret-contact.test.cjs', 'struck.test.cjs', 'families.test.cjs', 'modelling.test.cjs', 'musicians.test.cjs', 'space.test.cjs', 'studio-session.test.cjs','string-memory.test.cjs','reference.test.cjs','match-distance.test.cjs','match-reference.test.cjs','match-wave.test.cjs','match-effects.test.cjs','match-physical.test.cjs','match-depth.test.cjs','match-objectives.test.cjs','attack-motion.test.cjs','attack-shape.test.cjs','stage-trace.test.cjs','attack-fit.test.cjs','ring-texture.test.cjs','pulse-development.test.cjs','upper-modes.test.cjs','onset-trade.test.cjs','evolution.test.cjs','strike-search.test.cjs','recovery.test.cjs','rc42-roundtrip.test.cjs','events43.test.cjs','partials-score.test.cjs','branches43.test.cjs','upper-fit.test.cjs','joint-return.test.cjs','attack-refinement.test.cjs','bridge-voice.test.cjs','mode-control.test.cjs','peak-motion.test.cjs','strike-timing.test.cjs','mode-fit.test.cjs','string-detail.test.cjs','analogue.test.cjs','sample-contour.test.cjs','contour.test.cjs','fingerprint-analysis.test.cjs','excitation.test.cjs','fingerprint.test.cjs','match-spectrum.test.cjs','match-joint.test.cjs','match-ring.test.cjs','match-phase.test.cjs','fine-phase.test.cjs','note-detail.test.cjs','match-policy.test.cjs','match-voices.test.cjs','harmonic-motion.test.cjs','note-colour.test.cjs','bass-probe.test.cjs','modal-trace.test.cjs','contact-geometry.test.cjs','string-excitation.test.cjs','inspection-analysis.test.cjs','expression.test.cjs'].map(file =>
  fileURLToPath(new URL(`./${file}`, import.meta.url))
);

// TypeScript 6 supports bundler resolution with CommonJS emit.
// TypeScript 5 requires the older Node resolution mode for this combination.
const compilerMajor = Number(typescript.versionMajorMinor.split('.')[0]);
const moduleResolution = compilerMajor >= 6 ? 'bundler' : 'node';

const buildDirectory = mkdtempSync(join(tmpdir(), 'music-studio-tests-'));

try {
  const compileResult = spawnSync(process.execPath, [
    compiler,
    '--project', config,
    '--moduleResolution', moduleResolution,
    '--outDir', buildDirectory
  ], { stdio: 'inherit' });

  if (compileResult.error)
    throw compileResult.error;

  if (compileResult.status !== 0) {
    process.exitCode = compileResult.status ?? 1;
  } else {
    writeFileSync(
      join(buildDirectory, 'package.json'),
      JSON.stringify({ type: 'commonjs' })
    );

    const testResult = spawnSync(process.execPath, [
      '--test', ...(process.env.STUDIO_TEST_CONCURRENCY ? ['--test-concurrency=' + process.env.STUDIO_TEST_CONCURRENCY] : []), ...testFiles
    ], {
      stdio: 'inherit',
      env: {
        ...process.env,
        STUDIO_TEST_BUILD: buildDirectory
      }
    });

    if (testResult.error)
      throw testResult.error;

    process.exitCode = testResult.status ?? 1;
  }
} finally {
  rmSync(buildDirectory, { recursive: true, force: true });
}
