import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const templatePath = fileURLToPath(new URL('./service-worker.js', import.meta.url));

async function collectFiles(directory) {
  const files = [];

  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);

    if (entry.isDirectory())
      files.push(...await collectFiles(path));
    else if (entry.isFile())
      files.push(path);
  }

  return files;
}

export async function buildOffline(directory) {
  const template = await readFile(templatePath, 'utf8');
  const files = (await collectFiles(directory)).sort();
  const hash = createHash('sha256').update(template);
  const paths = [];

  for (const file of files) {
    const path = relative(directory, file).split(sep).join('/');

    if (path === 'sw.js' || path.endsWith('.map'))
      continue;

    hash.update(path);
    hash.update(await readFile(file));

    paths.push(path);
  }

  for (const required of [
    'index.html',
    'manifest.webmanifest',
    'icons/icon-192.png',
    'icons/icon-512.png',
    'favicon.ico',
    'favicon-16x16.png',
    'favicon-32x32.png',
    'apple-touch-icon.png',
    'audio/spessasynth_processor.min.js',
    'audio/pcm-recorder.js',
    'soundfonts/generaluser.sf2'
  ]) {
    if (!paths.includes(required))
      throw Error(`Offline build is missing ${required}. Prepare the audio assets and rebuild.`);
  }

  const version = hash.digest('hex').slice(0, 20);
  const assets = paths.map(path => './' + path.split('/').map(encodeURIComponent).join('/'));
  const worker = template
    .replace('/* BUILD_VERSION */ null', JSON.stringify(version))
    .replace('/* BUILD_ASSETS */ null', JSON.stringify(assets, null, 2));

  await writeFile(join(directory, 'sw.js'), worker);

  return { version, files: assets };
}

const invoked = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invoked) {
  try {
    const directory = resolve(process.argv[2] ?? 'dist');
    const result = await buildOffline(directory);

    console.log(`Offline build ${result.version}: ${result.files.length} files.`);
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
