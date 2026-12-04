import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL(
  '../node_modules/spessasynth_lib/dist/spessasynth_processor.min.js',
  import.meta.url
));

const destination = fileURLToPath(new URL(
  '../public/audio/spessasynth_processor.min.js',
  import.meta.url
));

const soundFont = fileURLToPath(new URL(
  '../public/soundfonts/generaluser.sf2',
  import.meta.url
));

if (!existsSync(source)) {
  console.error('Cannot find the SpessaSynth audio worklet. Run npm install and check the installed package.');
  process.exitCode = 1;
} else {
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(source, destination);

  console.log('Audio worklet synchronized with the installed SpessaSynth package.');
}

if (!existsSync(soundFont)) {
  console.warn('Missing public/soundfonts/generaluser.sf2. Copy your GeneralUser GS SoundFont there before enabling audio.');
}
