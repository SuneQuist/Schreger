// Run once after overlaying src, tests and scripts on a local checkout.
// Restore missing local preview assets from this source overlay.
// Preserve existing artwork, dependencies, licenses and release approvals.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

import { prepareDiagnostics, diagnosticFiles } from './prepare-diagnostics.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const pkg=JSON.parse(await readFile(join(root,'package.json'),'utf8'));
const version='1.0.0-rc.63.3';
const previous=/^1\.0\.0-rc\.(\d+)(?:\.(\d+))?$/.exec(pkg.version);
if(pkg.name!=='music-studio'||(pkg.version!==version&&(!previous||Number(previous[1])>63||(Number(previous[1])===63&&Number(previous[2]??0)>3))))
  throw Error('Run this setup in the original music-studio 1.0.0 release candidate checkout.');
if(pkg.version!==version) {
  const update=spawnSync('npm',['version',version,'--no-git-tag-version','--ignore-scripts'],
    {cwd:root,stdio:'inherit',shell:process.platform==='win32'});
  if(update.error||update.status!==0)throw update.error??Error('Could not update the package version.');
}
await prepareDiagnostics();
try {
  const manifest=JSON.parse(await readFile(join(root,'release-assets.json'),'utf8'));
  const listed=[...(manifest.generated??[]),...(manifest.required??[])];
  const missing=diagnosticFiles.filter(path=>!listed.includes(path));
  if(missing.length) console.warn('Public staging requires owner review. Add these files to the generated allowlist after review:',missing.join(', '));
} catch (error) {if(error.code!=='ENOENT')throw error;}
const audio=join(root,'public','audio');
await mkdir(audio,{recursive:true});
try {
  const recorder=await readFile(join(root,'scripts','pcm-recorder.js'));
  await writeFile(join(audio,'pcm-recorder.js'),recorder,{flag:'wx'});
  console.log('Created missing PCM capture worklet.');
} catch(error){if(error.code!=='EEXIST')throw error;}
const textures=join(root,'public','textures');
await mkdir(textures,{recursive:true});
async function restore(name,content){
  try{
    await writeFile(join(textures,name),content,{flag:'wx'});
    console.log('Created missing fallback file',name);
  }catch(e){if(e.code!=='EEXIST')throw e;}
}
await restore('soundboard-wood.svg',`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="320" viewBox="0 0 640 320">
  <defs>
    <linearGradient id="oak" x2="0" y2="1">
      <stop stop-color="#563c2c"/><stop offset=".46" stop-color="#76523a"/><stop offset="1" stop-color="#493125"/>
    </linearGradient>
    <pattern id="grain" width="320" height="32" patternUnits="userSpaceOnUse">
      <path d="M0 9 C70 9 84 1 124 6 S219 9 320 9 M0 18 Q75 22 141 17 T320 18 M0 29 C100 28 185 19 248 26 S315 29 320 29" stroke="#291a13" fill="none" stroke-opacity=".22"/>
      <path d="M0 12 C60 14 92 5 140 10 S230 12 320 12" stroke="#e4bd91" fill="none" stroke-opacity=".12"/>
      <path d="M0 24 C70 21 112 22 161 23 S262 26 320 24" stroke="#1b110d" fill="none" stroke-opacity=".14"/>
      <path d="M0 5 Q58 6 101 3 T221 4 T320 5" stroke="#fddaa2" fill="none" stroke-opacity=".09"/>
      <ellipse cx="104" cy="12" rx="26" ry="3" fill="none" stroke="#341f13" stroke-opacity=".18"/>
    </pattern>
  </defs>
  <rect width="640" height="320" fill="url(#oak)"/><rect width="640" height="320" fill="url(#grain)"/>
</svg>
`);
await restore('README.md',`# Soundboard textures

The SVG is the local fallback for the soundboard. A WebP photograph takes precedence when present. The release builder checks the photograph against the reviewed binary list. Setup preserves any existing texture and approval.
`);
// An old public processor accepts at most 100 frames. Do not silently leave
// it in place after an overlay on an already installed checkout.
try {
  import.meta.resolve('vite');
  import.meta.resolve('spessasynth_core');
  await import('./prepare-audio.mjs');
} catch(error) {
  if(error.code!=='ERR_MODULE_NOT_FOUND')throw error;
  console.warn('Install dependencies and run node scripts/prepare-audio.mjs before starting RC63.3.');
}
console.log('RC63.3 source setup complete. After npm ci, run node scripts/prepare-audio.mjs, npm run check and npm run build.');
// Never replace a local composition or change the reviewed release manifest.
try {
  const {demo}=JSON.parse(await readFile(join(root,'release-assets.json'),'utf8'));
  const hash=async name=>createHash('sha256').update(await readFile(join(root,name))).digest('hex');
  if (demo && await hash('examples/import-demo.musicxml')!==demo.sha256) {
    console.warn('The local MusicXML demo differs from the release manifest. Setup preserved your file.');
    if (await hash('tests/fixtures/import-demo.musicxml')===demo.sha256)
      console.warn('For the full npm test release check, use a separate checkout with tests/fixtures/import-demo.musicxml copied to examples/import-demo.musicxml.');
  } else console.log('Use npm test to run the test suites.');
} catch (error) {
  if (error.code!=='ENOENT')throw error;
  console.warn('A release input is missing. Run npm test to identify any missing files.');
}
