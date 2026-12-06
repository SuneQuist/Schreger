import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildOffline } from './build-offline.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

// Release paths come from a checked-in manifest, never from imported scores.
function localPath(directory, path) {
  if (typeof path !== 'string' || isAbsolute(path) || path.includes('\\') || path.includes(':') ||
    path.split('/').some(part => !part || part === '.' || part === '..'))
    throw Error(`Unsafe release path: ${path}`);

  const destination = resolve(directory, path);
  const contained = relative(resolve(directory), destination);
  if (!contained || contained === '..' || contained.startsWith(`..${sep}`) || isAbsolute(contained))
    throw Error(`Unsafe release path: ${path}`);

  return destination;
}

// Reject symlinks, including symlinked parent directories, rather than
// accidentally copying local files that are outside the approved tree.
async function regularFile(directory, path, optional = false) {
  const file = localPath(directory, path);
  let stat;
  try {
    stat = await lstat(file);
  } catch (error) {
    if (optional && error.code === 'ENOENT') return null;
    throw error;
  }
  if (!stat.isFile() || await realpath(file) !== join(await realpath(directory), ...path.split('/')))
    throw Error(`Release asset must be a regular, non-symlinked file: ${path}`);

  return readFile(file);
}

export function releaseConfiguration(env) {
  if (env.SCHREGER_RELEASE_APPROVED !== '1')
    throw Error('Complete RELEASE-CHECKLIST.md, then set SCHREGER_RELEASE_APPROVED=1. A local build does not publish anything.');

  let source;
  try { source = new URL(env.VITE_SOURCE_URL); }
  catch { throw Error('Set VITE_SOURCE_URL to the public HTTPS corresponding-source URL for this release.'); }
  if (source.protocol !== 'https:' || source.username || source.password || source.search || source.hash)
    throw Error('VITE_SOURCE_URL must be an HTTPS source URL without credentials, query or fragment.');

  const base = env.SCHREGER_BASE_PATH || '/';
  if (!/^\/(?:[A-Za-z0-9_-]+\/)*$/.test(base))
    throw Error('SCHREGER_BASE_PATH must be / or a slash-delimited site path, such as /schreger/.');

  return { source: source.href, base };
}

export function verifyLock(packageJson, lock) {
  const locked = lock.packages?.[''];
  if (!locked || locked.version !== packageJson.version || locked.name !== packageJson.name ||
    locked.license !== packageJson.license || lock.version !== packageJson.version)
    throw Error('The working package-lock.json is missing or out of sync. Run npm install --package-lock-only and npm ci.');

  for (const section of ['dependencies', 'devDependencies']) {
    const expected = Object.entries(packageJson[section] || {}).sort();
    const actual = Object.entries(locked[section] || {}).sort();
    if (JSON.stringify(expected) !== JSON.stringify(actual))
      throw Error(`The lockfile ${section} do not match package.json.`);
  }
}

export async function stagePublic(project, destination, manifest) {
  const publicDir = join(project, 'public');
  if (!(await lstat(publicDir)).isDirectory())
    throw Error('public/ must be a regular directory, not a symlink.');

  const files = [];
  const copy = async (path, expected, optional = false) => {
    const bytes = await regularFile(publicDir, path, optional);
    if (!bytes) return;
    const sha256 = digest(bytes);
    if (expected && sha256 !== expected)
      throw Error(`Release asset checksum mismatch: ${path}. Keep modified files local until reviewed.`);

    const target = localPath(destination, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
    files.push({ path, bytes: bytes.length, sha256 });
  };

  const demo = await regularFile(project, manifest.demo.path);
  if (digest(demo) !== manifest.demo.sha256)
    throw Error('Restore the included release demo before building publicly; keep your custom composition in a separate local file.');

  // Do not copy all of public/. Unlisted files, recognition models, unknown
  // banks, recordings and private assets stay local. Optional reviewed artwork
  // can be added by exact checksum to the existing manifest.
  for (const path of [...manifest.required, ...manifest.generated])
    await copy(path);

  for (const asset of manifest.reviewedBinaries)
    await copy(asset.path, asset.sha256, !asset.required);

  return files;
}

// Record versions and preserve license/notice files from actual installed
// production dependencies, not merely their ranges in package.json. An
// inventory supports the owner's review; it is not legal clearance.
export async function dependencyNotices(project, destination, lock) {
  const packages = [];
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path || entry.dev) continue;
    if (!path.startsWith('node_modules/') || entry.link)
      throw Error(`Unexpected production dependency path: ${path}`);
    const packagePath = localPath(project, path);
    let installed;
    try { installed = JSON.parse((await regularFile(project, `${path}/package.json`)).toString()); }
    catch (error) {
      if ((entry.optional || entry.devOptional) && error.code === 'ENOENT') continue;
      throw error;
    }
    if (installed.version !== entry.version)
      throw Error(`Installed dependency does not match the lockfile: ${path}`);
    const notices = [];
    for (const item of await readdir(packagePath, { withFileTypes: true })) {
      if (!item.isFile() || !/^(?:licen[cs]e|copying|notice|authors)(?:[._-].*)?$/i.test(item.name)) continue;
      const bytes = await regularFile(project, `${path}/${item.name}`);
      const target = `licenses/packages/${path}/${item.name}`;
      await mkdir(dirname(localPath(destination, target)), { recursive: true });
      await writeFile(localPath(destination, target), bytes);
      notices.push(target);
    }
    if (!notices.some(path => /\/(?:licen[cs]e|copying)(?:[._-].*)?$/i.test(path)))
      throw Error(`No license/COPYING file found for ${installed.name}@${installed.version}. Review and supply the exact notice before publishing.`);
    packages.push({ name: installed.name, version: installed.version, license: installed.license ?? 'Review required', notices });
  }
  await mkdir(join(destination, 'licenses'), { recursive: true });
  await writeFile(join(destination, 'licenses', 'installed-packages.json'), JSON.stringify(packages, null, 2) + '\n');
  return packages;
}

async function release() {
  const configuration = releaseConfiguration(process.env);
  const packageJson = await json(join(root, 'package.json'));
  const lock = await json(join(root, 'package-lock.json'));
  verifyLock(packageJson, lock);

  const manifest = await json(join(root, 'release-assets.json'));
  const temporary = await mkdtemp(join(root, '.release-build-'));
  const staged = join(temporary, 'public');
  const output = join(temporary, 'site');
  const destination = join(root, 'release-dist');

  try {
    await mkdir(staged, { recursive: true });
    const files = await stagePublic(root, staged, manifest);
    const packages = await dependencyNotices(root, staged, lock);
    await writeFile(join(staged, 'release.json'), JSON.stringify({
      version: packageJson.version, license: packageJson.license, source: configuration.source,
      recognition: false, assets: files, dependencies: packages
    }, null, 2) + '\n');

    // Explicit, local settings override development defaults. Vite still
    // uses the same Svelte configuration and existing dependency installation.
    process.env.VITE_SOURCE_URL = configuration.source;
    process.env.VITE_PUBLIC_RELEASE = '1';
    const { build } = await import('vite');
    await build({ root, base: configuration.base, publicDir: staged,
      build: { outDir: output, emptyOutDir: true } });
    const offline = await buildOffline(output);

    // Preserve an existing release-dist until the new build succeeds.
    const previous = join(temporary, 'previous');
    let moved = false;
    try { await rename(destination, previous); moved = true; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    try { await rename(output, destination); }
    catch (error) { if (moved) await rename(previous, destination); throw error; }

    console.log(`Release ${packageJson.version}: ${offline.files.length} offline files in release-dist/. Nothing has been published.`);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  release().catch(error => { console.error(error.message); process.exitCode = 1; });
}
