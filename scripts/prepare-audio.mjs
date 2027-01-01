import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { prepareDiagnostics } from './prepare-diagnostics.mjs';

await prepareDiagnostics();

const source = fileURLToPath(new URL('../src/audio/instrument-processor.ts', import.meta.url));
const destination = fileURLToPath(new URL('../public/audio/spessasynth_processor.min.js', import.meta.url));
const soundFont = fileURLToPath(new URL('../public/soundfonts/generaluser.sf2', import.meta.url));

// Keep the existing offline manifest path. Bundle the installed synth core
// and Schreger's instrument routing in one module, without touching dist.
const result = await build({
  configFile: false, publicDir: false, logLevel: 'error',
  build: {
    write: false, target: 'es2022', minify: true,
    lib: { entry: source, name: 'SchregerAudio', formats: ['iife'] }
  }
});
const [bundle] = Array.isArray(result) ? result : [result];
const chunk = bundle.output.find(item => item.type === 'chunk' && item.isEntry);
if (!chunk || !chunk.code.includes('schreger-synth')) throw Error('Audio worklet build failed.');
if (!chunk.code.includes('.getVoices(') || !chunk.code.includes('.generators.set('))
  throw Error('Incompatible SpessaSynth voice adapter. Use spessasynth_lib 4.4.13 and spessasynth_core 4.4.16.');
mkdirSync(dirname(destination), { recursive: true });
writeFileSync(destination, chunk.code);
console.log('Audio worklet prepared with instrument routing.');

if (!existsSync(soundFont))
  console.warn('Missing public/soundfonts/generaluser.sf2. Copy your GeneralUser GS SoundFont there before enabling audio.');
