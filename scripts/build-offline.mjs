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
  const integrity = {};
  let originalIndex;

  for (const file of files) {
    const path = relative(directory, file).split(sep).join('/');

    // Optional banks are downloaded only on request, then saved in IndexedDB.
    // Do not increase the default offline installation size.
    if (path === 'sw.js' || path.endsWith('.map') ||
      (path.startsWith('soundfonts/') && /\.sf[23]$/i.test(path) && path !== 'soundfonts/generaluser.sf2'))
      continue;

    let bytes = await readFile(file);

    // Normalize our own generated marker so repeated builds are idempotent.
    if (path === 'index.html') {
      originalIndex = bytes.toString('utf8').replace(/\n<meta name="schreger-build" content="[a-f0-9]{20}">\n/g, '');
      bytes = Buffer.from(originalIndex);
    }
    const asset = './' + path.split('/').map(encodeURIComponent).join('/');

    hash.update(path);
    hash.update(bytes);
    integrity[asset] = `sha256-${createHash('sha256').update(bytes).digest('base64')}`;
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
  // The document identifies its own build, even if a different worker takes
  // control later. Include the stamped HTML bytes in the integrity manifest.
  const marker = `\n<meta name="schreger-build" content="${version}">\n`;
  const index = /<\/head\s*>/i.test(originalIndex)
    ? originalIndex.replace(/<\/head\s*>/i, end => marker + end)
    : originalIndex + marker;
  await writeFile(join(directory, 'index.html'), index);
  integrity['./index.html'] = `sha256-${createHash('sha256').update(index).digest('base64')}`;
  const assets = paths.map(path => './' + path.split('/').map(encodeURIComponent).join('/'));
  const worker = template
    .replace('/* BUILD_VERSION */ null', JSON.stringify(version))
    .replace('/* BUILD_ASSETS */ null', JSON.stringify(assets, null, 2))
    .replace('/* BUILD_INTEGRITY */ null', JSON.stringify(integrity, null, 2));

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
