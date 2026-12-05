import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { readerAssets, extractModel } from '../scripts/prepare-omr.mjs';

const worker = `const MODELS = ["segnet.onnx", "encoder.onnx", "decoder.onnx"];
const MODEL_SIZES = { [MODELS[0]]: 100, [MODELS[1]]: 200, [MODELS[2]]: 300 };
async function recognise() {}`;
const hash = 'a'.repeat(64);
const libraries = `"${hash} onnxruntime-web@1.30.0/dist/ort.webgpu.min.mjs"
"${hash} pdfjs-dist@6.4.299/build/pdf.min.mjs"
"${hash} pdfjs-dist@6.4.299/build/pdf.worker.min.mjs"`;

test('reader setup derives matching model names and library paths from a checkout', () => {
  const assets = readerAssets(worker, libraries);

  assert.equal(assets.models.length, 3);
  assert.equal(assets.sizes.get(2), 300);
  assert.equal(assets.pdfWorker, 'pdfjs-dist@6.4.299/build/pdf.worker.min.mjs');
  assert.equal(assets.libraries.length, 3);
});

test('reader setup rejects unsupported upstream layout rather than mixing releases', () => {
  assert.throws(() => readerAssets(worker.replace('decoder.onnx', 'invalid'), libraries), /unsupported/i);
  assert.throws(() => readerAssets(worker, ''), /unsupported/i);
});

function modelZip(filename, bytes) {
  const name = Buffer.from(filename);
  const compressed = deflateRawSync(bytes);
  const local = Buffer.alloc(30);
  const central = Buffer.alloc(46);
  const footer = Buffer.alloc(22);
  const centralOffset = local.length + name.length + compressed.length;

  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt16LE(name.length, 26);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(bytes.length, 24);
  central.writeUInt16LE(name.length, 28);
  footer.writeUInt32LE(0x06054b50, 0);
  footer.writeUInt16LE(1, 8);
  footer.writeUInt16LE(1, 10);
  footer.writeUInt32LE(central.length + name.length, 12);
  footer.writeUInt32LE(centralOffset, 16);

  return Buffer.concat([local, name, compressed, central, name, footer]);
}

test('model setup extracts only the named ONNX member and enforces the expected size', () => {
  const bytes = Buffer.from('fake model data');
  const archive = modelZip('weights/test.onnx', bytes);

  assert.deepEqual(extractModel(archive, 'test.onnx', bytes.length), bytes);
  assert.throws(() => extractModel(archive, 'different.onnx', bytes.length), /contain/);
  assert.throws(() => extractModel(archive, 'test.onnx', bytes.length + 1), /invalid/i);
});


test('recognition setup rejects library path traversal before staging files', () => {
  assert.throws(() => readerAssets(worker, libraries.replace('dist/ort.webgpu', '../ort.webgpu')), /Unsafe recognition library path/);
});
