import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const modulePaths = ['audio/spessasynth_processor.min.js', 'audio/pcm-recorder.js', 'apple-probe-processor.js'];
const generatedModule = /^(?:audio\/(?:spessasynth_processor\.min|pcm-recorder)|apple-probe-processor)\.[a-f0-9]{64}\.js$/;
const integrityHash = bytes => 'sha256-' + createHash('sha256').update(bytes).digest('base64');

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
  const documents = new Map();
  const modules = {};

  for (const file of files) {
    const path = relative(directory, file).split(sep).join('/');

    // Optional banks are downloaded only on request, then saved in IndexedDB.
    // Do not increase the default offline installation size.
    if (path === 'sw.js' || generatedModule.test(path) || path.endsWith('.map') ||
      (path.startsWith('soundfonts/') && /\.sf[23]$/i.test(path) && path !== 'soundfonts/generaluser.sf2'))
      continue;

    let bytes = await readFile(file);

    // Normalize our own generated marker so repeated builds are idempotent.
    if (path === 'index.html' || path === 'apple-audio-check.html') {
      const original = bytes.toString('utf8')
        .replace(/\n<meta name="schreger-build" content="[a-f0-9]{20}">\n/g, '')
        .replace(/\n<meta name="schreger-audio" content='[^']+'>\n/g, '')
        .replace(/ data-schreger-integrity integrity="sha256-[a-zA-Z0-9+/=]+"/g, '');
      documents.set(path, original);
      bytes = Buffer.from(original);
    }

    // Worklets lack addModule(..., { integrity }). Name each actual file by
    // its digest, retain the legacy URL and precache the content only once.
    if (modulePaths.includes(path)) {
      const digest = createHash('sha256').update(bytes).digest('hex');
      modules[path] = path.slice(0, -3) + '.' + digest + '.js';
      await writeFile(join(directory, modules[path]), bytes);
    }
    const asset = './' + path.split('/').map(encodeURIComponent).join('/');

    hash.update(path);
    hash.update(bytes);
    integrity[asset] = integrityHash(bytes);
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

  if (documents.has('apple-audio-check.html') && (!modules['apple-probe-processor.js'] || !paths.includes('apple-audio-check.js')))
    throw Error('Missing audio diagnostics. Run node scripts/prepare-audio.mjs and rebuild.');

  const audio = { modules, bank: integrity['./soundfonts/generaluser.sf2'] };
  const version = hash.update(JSON.stringify(audio)).digest('hex').slice(0, 20);
  // A document identifies its own build, even before a worker takes control.
  // The checked path list above contains no user-controlled HTML.
  const marker = `\n<meta name="schreger-build" content="${version}">\n` +
    `\n<meta name="schreger-audio" content='${JSON.stringify(audio)}'>\n`;
  for (const [path, original] of documents) {
    // Stamp entry modules too. Vite chunks already have hashed names.
    const pinned = original.replace(/<script\b[^>]*?src="([^"]+)"[^>]*>/gi, (tag, src) => {
      const file = src === './apple-audio-check.js' ? src : src.match(/\/(assets\/[^/]+\.js)$/)?.[1];
      const sri = file && integrity[file.startsWith('./') ? file : './' + file];
      return sri && !tag.includes(' integrity=')
        ? tag.replace(/>$/, ` data-schreger-integrity integrity="${sri}">`) : tag;
    });
    const html = /<\/head\s*>/i.test(pinned)
      ? pinned.replace(/<\/head\s*>/i, end => marker + end) : pinned + marker;
    await writeFile(join(directory, path), html);
    integrity['./' + path] = integrityHash(html);
  }
  const assets = paths.map(path => './' + path.split('/').map(encodeURIComponent).join('/'));
  const worker = template
    .replace('/* BUILD_VERSION */ null', JSON.stringify(version))
    .replace('/* MODULE_PATHS */ null', JSON.stringify(modules))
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
