// Run only after reviewing the rights to the owner-supplied photograph.
// This helper changes just the texture entry, not the demo or other assets.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const WOOD_PATH = 'textures/soundboard-wood.webp';
export const WOOD_SHA256 = '9d1611d681442579117869c19a38cdeed28e4bbcc2a8be7a5b5f79e7a00a1fc3';

export async function approveWoodTexture(project) {
  const bytes = await readFile(join(project, 'public', WOOD_PATH));
  if (createHash('sha256').update(bytes).digest('hex') !== WOOD_SHA256)
    throw Error('The wood texture differs from the supplied image. Review its rights and checksum before including it.');
  const manifestPath = join(project, 'release-assets.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (!Array.isArray(manifest.reviewedBinaries) || !Array.isArray(manifest.required) || !Array.isArray(manifest.generated))
    throw Error('Unexpected release asset manifest. No changes made.');
  // Use the hash-pinned list even if this file was previously listed elsewhere.
  manifest.required = manifest.required.filter(path => path !== WOOD_PATH);
  manifest.generated = manifest.generated.filter(path => path !== WOOD_PATH);
  manifest.reviewedBinaries = [...manifest.reviewedBinaries.filter(asset => asset.path !== WOOD_PATH),
    { path: WOOD_PATH, required: false, sha256: WOOD_SHA256 }];
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  approveWoodTexture(fileURLToPath(new URL('../', import.meta.url))).then(() => {
    console.log('Approved the exact supplied wood texture in release-assets.json. Other asset entries are unchanged.');
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
