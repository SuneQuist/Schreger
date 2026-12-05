import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

const root = fileURLToPath(new URL('../', import.meta.url));
const repository = 'https://github.com/pzfreo/partsong.git';
const checkout = resolve(process.argv[2] ?? join(root, '.omr-source'));
const destination = join(root, 'public', 'recognition');
const modelBase = 'https://github.com/liebharc/homr/releases/download/onnx_checkpoints/';

function git(args, directory = root) {
  const result = spawnSync('git', args, { cwd: directory, encoding: 'utf8' });

  if (result.error || result.status !== 0)
    throw Error(`Git failed: ${result.error?.message ?? result.stderr ?? args.join(' ')}`);

  return result.stdout.trim();
}

async function download(url, maximumBytes) {
  console.log(`Downloading ${url}`);

  const response = await fetch(url, { signal: AbortSignal.timeout(10 * 60 * 1000) });

  if (!response.ok || !response.body)
    throw Error(`Download failed (${response.status}): ${url}`);

  const chunks = [];
  let size = 0;

  for await (const chunk of response.body) {
    size += chunk.length;

    if (size > maximumBytes)
      throw Error(`Download exceeds size limit: ${url}`);

    chunks.push(Buffer.from(chunk));
  }

  return Buffer.concat(chunks, size);
}

// Model releases are single ZIP archives. Extract only the expected ONNX
// member into memory, never arbitrary archive paths into the filesystem.
export function extractModel(archive, expectedName, expectedSize) {
  if (archive.length < 22)
    throw Error('Invalid model ZIP.');

  let footer = archive.length - 22;
  const minimum = Math.max(0, footer - 65535);

  while (footer >= minimum) {
    if (archive.readUInt32LE(footer) === 0x06054b50 && footer + 22 + archive.readUInt16LE(footer + 20) === archive.length)
      break;

    footer--;
  }

  if (footer < minimum || archive.readUInt16LE(footer + 4) || archive.readUInt16LE(footer + 6))
    throw Error('Invalid or multi-disk model ZIP.');

  const entries = archive.readUInt16LE(footer + 10);
  let position = archive.readUInt32LE(footer + 16);
  const end = position + archive.readUInt32LE(footer + 12);

  if (end > footer || entries > 4096)
    throw Error('Invalid model ZIP directory.');

  for (let index = 0; index < entries; index++) {
    if (position + 46 > end || archive.readUInt32LE(position) !== 0x02014b50)
      throw Error('Invalid model ZIP entry.');

    const nameLength = archive.readUInt16LE(position + 28);
    const name = archive.toString('utf8', position + 46, position + 46 + nameLength);
    const next = position + 46 + nameLength + archive.readUInt16LE(position + 30) + archive.readUInt16LE(position + 32);

    if (next > end)
      throw Error('Truncated model ZIP directory.');

    if (name.split('/').pop() === expectedName) {
      const flags = archive.readUInt16LE(position + 8);
      const method = archive.readUInt16LE(position + 10);
      const size = archive.readUInt32LE(position + 24);
      const compressedSize = archive.readUInt32LE(position + 20);
      const offset = archive.readUInt32LE(position + 42);

      if (flags & 1 || size !== expectedSize || offset + 30 > archive.length || archive.readUInt32LE(offset) !== 0x04034b50)
        throw Error('Invalid model ZIP member.');

      const start = offset + 30 + archive.readUInt16LE(offset + 26) + archive.readUInt16LE(offset + 28);
      const finish = start + compressedSize;

      if (finish > archive.length || ![0, 8].includes(method))
        throw Error('Unsupported or truncated model ZIP member.');

      const compressed = archive.subarray(start, finish);
      const data = method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: expectedSize });

      if (data.length !== expectedSize)
        throw Error('Model byte count does not match the reader.');

      return data;
    }

    position = next;
  }

  throw Error(`Model ZIP did not contain ${expectedName}.`);
}

async function writeAsset(directory, path, data) {
  const target = join(directory, path);

  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, data);
}

export function readerAssets(worker, libraryScript) {
  const modelsBlock = /const MODELS\s*=\s*\[([\s\S]*?)\];/.exec(worker)?.[1];
  const models = [...(modelsBlock ?? '').matchAll(/"([a-zA-Z0-9_-]+\.onnx)"/g)].map(match => match[1]);
  const sizes = new Map([...worker.matchAll(/\[MODELS\[(\d+)\]\]\s*:\s*(\d+)/g)].map(match => [Number(match[1]), Number(match[2])]));
  const libraries = [...libraryScript.matchAll(/"([0-9a-f]{64}) ((?:onnxruntime-web|pdfjs-dist)@[\w.-]+\/[\w./-]+)"/g)]
    .map(match => ({ hash: match[1], path: match[2] }));
  if (libraries.some(library => library.path.split('/').some(part => part === '..' || part === '.')))
    throw Error('Unsafe recognition library path.');

  const pdfModule = libraries.find(library => /\/pdf\.min\.mjs$/.test(library.path));
  const pdfWorker = libraries.find(library => /\/pdf\.worker\.min\.mjs$/.test(library.path));
  const ort = libraries.find(library => /\/ort\.webgpu\.min\.mjs$/.test(library.path));

  if (models.length !== 3 || models.some((_, index) => !sizes.has(index)) || !pdfModule || !pdfWorker || !ort || !worker.includes('recognise'))
    throw Error('This Partsong checkout has an unsupported reader layout. See SCORE-IMPORT.md.');

  return { models, sizes, libraries, pdfModule: pdfModule.path, pdfWorker: pdfWorker.path };
}

async function prepare() {
  if (!existsSync(checkout)) {
    console.log(`Cloning the optional music reader to ${checkout}`);
    git(['clone', '--depth', '1', repository, checkout]);
  }

  const revision = git(['rev-parse', 'HEAD'], checkout);
  const worker = await readFile(join(checkout, 'omr-worker.js'), 'utf8');
  const libraryScript = await readFile(join(checkout, 'scripts', 'fetch-libs.sh'), 'utf8');
  const assets = readerAssets(worker, libraryScript);
  const wasm = join(checkout, 'omr', 'partsong_omr.wasm');

  if (!existsSync(wasm))
    throw Error('The checkout has no compiled OMR WebAssembly module. Build it using the upstream instructions first.');

  const wasmHeader = (await readFile(wasm)).subarray(0, 4);

  if (!wasmHeader.equals(Buffer.from([0, 97, 115, 109])))
    throw Error('The reader WASM file is not a WebAssembly binary.');

  const publicDirectory = dirname(destination);

  await mkdir(publicDirectory, { recursive: true });

  const staging = await mkdtemp(join(root, '.omr-staging-'));

  try {
    await writeAsset(staging, 'omr-worker.js', worker);
    await cp(join(checkout, 'omr'), join(staging, 'omr'), { recursive: true });
    await cp(join(checkout, 'LICENSE'), join(staging, 'LICENSE'));

    for (const library of assets.libraries) {
      const path = `lib/${library.path}`;
      const cached = join(destination, path);
      let bytes = existsSync(cached) ? await readFile(cached) : null;

      if (!bytes || createHash('sha256').update(bytes).digest('hex') !== library.hash)
        bytes = await download(`https://cdn.jsdelivr.net/npm/${library.path}`, 100 * 1024 * 1024);

      if (createHash('sha256').update(bytes).digest('hex') !== library.hash)
        throw Error(`Library checksum mismatch: ${library.path}`);

      await writeAsset(staging, path, bytes);
    }

    for (const [index, model] of assets.models.entries()) {
      const size = assets.sizes.get(index);
      const path = `models/${model}`;
      const cached = join(destination, path);

      if (existsSync(cached) && (await stat(cached)).size === size) {
        await mkdir(dirname(join(staging, path)), { recursive: true });
        await cp(cached, join(staging, path));
        continue;
      }

      const archive = await download(modelBase + model.replace(/\.onnx$/, '.zip'), 256 * 1024 * 1024);
      const bytes = extractModel(archive, model, size);

      await writeAsset(staging, path, bytes);
    }

    const manifest = {
      worker: 'omr-worker.js',
      pdfModule: `lib/${assets.pdfModule}`,
      pdfWorker: `lib/${assets.pdfWorker}`,
      revision,
      source: `https://github.com/pzfreo/partsong/tree/${revision}`
    };

    await writeAsset(staging, 'reader.json', JSON.stringify(manifest, null, 2));
    await writeAsset(staging, 'SOURCE.txt', `Unmodified Partsong reader; AGPL-3.0.\nSource: ${manifest.source}\nSee LICENSE and upstream third-party notices.\n`);

    // Only replace the installed module once every required asset is ready.
    const previous = `${destination}.previous`;

    await rm(previous, { recursive: true, force: true });

    if (existsSync(destination))
      await rename(destination, previous);

    try {
      await rename(staging, destination);
    } catch (error) {
      if (existsSync(previous))
        await rename(previous, destination);

      throw error;
    }

    await rm(previous, { recursive: true, force: true });

    console.log(`Optional recognition module installed from ${revision}. Restart the dev server, or rebuild for offline use.`);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  prepare().catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
