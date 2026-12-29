const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, readFileSync } = require('node:fs');
const path = require('node:path');

const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const root = path.resolve(__dirname, '..');
const { MAX_IMPORTED_BANKS, MAX_BANK_BYTES, MAX_LIBRARY_BYTES, MUSESCORE_GENERAL,
  SOUNDFONT_ACCEPT, isSoundFontFilename, soundFontVersion, readSoundFont,
  soundFontId, validateSoundFont, checkSoundFontCapacity, downloadMuseScoreGeneral } = require(path.join(build, 'core/soundfont.js'));
const { readCatalogBank } = require(path.join(build, 'core/catalog.js'));
const MiB = 1048576;

// A minimal RIFF INFO fixture for the header guard and version detector.
// This is not a playable SoundFont; the optional tests below use real banks.
function header(major) {
  const data = Buffer.alloc(36);
  data.write('RIFF', 0);
  data.writeUInt32LE(data.length - 8, 4);
  data.write('sfbkLIST', 8);
  data.writeUInt32LE(16, 16);
  data.write('INFOifil', 20);
  data.writeUInt32LE(4, 28);
  data.writeUInt16LE(major, 32);
  data.writeUInt16LE(1, 34);

  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
}

test('SF2 and SF3 share the RIFF guard but retain their actual INFO versions', () => {
  const sf2 = header(2);
  const sf3 = header(3);
  assert.doesNotThrow(() => validateSoundFont(sf2));
  assert.doesNotThrow(() => validateSoundFont(sf3));
  assert.equal(soundFontVersion(sf2), 2);
  assert.equal(soundFontVersion(sf3), 3);

  // Invalid subchunk sizes must not cause out-of-range reads or infinite loops.
  new DataView(sf3).setUint32(28, 0xffffffff, true);
  assert.equal(soundFontVersion(sf3), undefined);
});

test('SF3 accepts case-insensitive extensions and preserves content identity on renaming', async () => {
  const data = header(3);
  const first = await readSoundFont(new File([data], 'Compressed.SF3'));
  const second = await readSoundFont(new File([data], 'Renamed.sf2'));
  assert.equal(SOUNDFONT_ACCEPT, '.sf2,.sf3');
  assert.equal(first.id, second.id);
  assert.equal(first.id, await soundFontId(data));
  assert.equal(soundFontVersion(await first.data.arrayBuffer()), 3);
  assert.equal(isSoundFontFilename('file.SF3'), true);
  assert.equal(isSoundFontFilename('file.sf3.zip'), false);
  await assert.rejects(() => readSoundFont(new File([data], 'archive.sfz')), /\.sf2 or \.sf3/);
});

test('the large uncompressed MuseScore bank fits without removing total resource limits', () => {
  assert.equal(MAX_BANK_BYTES, 256 * MiB);
  assert.equal(MAX_LIBRARY_BYTES, 256 * MiB);
  const defaults = [{ id: 'generaluser', size: 31 * MiB }];
  assert.doesNotThrow(() => checkSoundFontCapacity(defaults, 215614036));
  const withSf3 = [...defaults, { id: MUSESCORE_GENERAL.id, size: MUSESCORE_GENERAL.size }];
  assert.doesNotThrow(() => checkSoundFontCapacity(withSf3, 215614036));
  assert.throws(() => checkSoundFontCapacity(withSf3, MAX_BANK_BYTES), /total/);
  assert.throws(() => checkSoundFontCapacity(defaults, MAX_BANK_BYTES + 1), /256 MiB/);
  assert.throws(() => checkSoundFontCapacity(defaults, 0));
  assert.throws(() => checkSoundFontCapacity(defaults, NaN));
  assert.throws(() => checkSoundFontCapacity(Array.from({ length: MAX_IMPORTED_BANKS }, (_, i) => ({ id: String(i), size: 12 })), 12), /four additional/);
});

test('compressed catalogs use the same preset identity path as SF2', () => {
  let destroyed = 0;
  const bank = readCatalogBank('a'.repeat(64), 'SF3', header(3), () => ({
    presets: [{ name: 'Grand Piano', program: 0, bankMSB: 0, bankLSB: 0, isDrum: false }],
    destroySoundBank() { destroyed++; }
  }));
  assert.equal(bank.presets[0].bankId, 'a'.repeat(64));
  assert.equal(destroyed, 1);
});

test('optional library requests the same-origin base path and rejects missing and invalid data', async () => {
  let requested;
  await assert.rejects(() => downloadMuseScoreGeneral('/studio/', async url => {
    requested = url;
    return new Response('Not found', { status: 404 });
  }), /Import MuseScore_General.sf3/);
  assert.equal(requested, '/studio/soundfonts/musescore-general.sf3');
  await assert.rejects(() => downloadMuseScoreGeneral('/', async () => new Response('<html>Not a bank</html>')), /incomplete or differs/);
  // The exact expected length alone does not establish a valid identity.
  await assert.rejects(() => downloadMuseScoreGeneral('/', async () => new Response(new Uint8Array(MUSESCORE_GENERAL.size))), /incomplete or differs/);
});

test('oversized optional streams are cancelled even after reaching the expected size', async () => {
  let sent = 0;
  let cancelled = false;
  const stream = new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(sent++ === 0 ? MUSESCORE_GENERAL.size : 1));
    },
    cancel() { cancelled = true; }
  });
  await assert.rejects(() => downloadMuseScoreGeneral('/', async () => new Response(stream)), /larger than expected/);
  assert.equal(cancelled, true);
});

test('both library panels, file drop and About links are wired to the new features', () => {
  const app = readFileSync(path.join(root, 'src/App.svelte'), 'utf8');
  const library = readFileSync(path.join(root, 'src/components/InstrumentLibrary.svelte'), 'utf8');
  const about = readFileSync(path.join(root, 'src/components/About.svelte'), 'utf8');
  const catalog = readFileSync(path.join(root, 'src/storage/catalog.ts'), 'utf8');
  const engine = readFileSync(path.join(root, 'src/audio/engine.ts'), 'utf8');
  assert.equal(app.match(/onAddMuseScore=\{addMuseScoreGeneral\}/g)?.length, 2);
  assert.match(app, /isSoundFontFilename\(files\[0\]\.name\)/);
  assert.match(library, /accept=\{SOUNDFONT_ACCEPT\}/);
  assert.match(library, /banks\.some\(bank => bank\.id === MUSESCORE_GENERAL\.id\)/);
  assert.match(catalog, /await BasicSoundBank\.ready/);
  assert.match(engine, /checkSoundFontCapacity\(this\.library, file\.data\.size\)/);
  assert.match(app, /event\.defaultPrevented[^\n]+aboutOpen/);
  assert.match(app, /onAbout=\{showAbout\}/);
  for (const [, file] of about.matchAll(/file: '([^']+)'/g))
    assert.ok(existsSync(path.join(root, 'public/licenses', file)), `Missing notice ${file}`);
});

// Run with the supplied bank without requiring it to be committed to Git.
const sf3 = process.env.SCHREGER_TEST_SF3 || path.join(root, 'public/soundfonts/musescore-general.sf3');
const sf2 = process.env.SCHREGER_TEST_SF2;

test('real optional MuseScore SF3 survives exact download and local import', {
  skip: !existsSync(sf3) ? 'Stage the exact MuseScore_General.sf3 or set SCHREGER_TEST_SF3' : false
}, async () => {
  const data = readFileSync(sf3);
  const downloaded = await downloadMuseScoreGeneral('/studio/', async () => new Response(data));
  const imported = await readSoundFont(new File([data], 'My MuseScore.sf3'));
  assert.equal(downloaded.id, MUSESCORE_GENERAL.id);
  assert.equal(downloaded.id, imported.id);
  assert.equal(downloaded.name, imported.name);
  assert.equal(downloaded.data.size, MUSESCORE_GENERAL.size);
  assert.equal(soundFontVersion(await downloaded.data.arrayBuffer()), 3);
});

test('real MuseScore SF2 passes the new per-file limit and imports without format conversion', {
  skip: !sf2 || !existsSync(sf2) ? 'Set SCHREGER_TEST_SF2 to the uncompressed bank' : false
}, async () => {
  const bytes = readFileSync(sf2);
  const imported = await readSoundFont(new File([bytes], 'MuseScore_General.sf2'));
  assert.equal(imported.data.size, 215614036);
  assert.equal(imported.id, 'ee51d2c4b1525e70f19a45909c4fd7a2e26d91d115fa89dbf5a6bc413d8b9bf3');
  assert.equal(soundFontVersion(await imported.data.arrayBuffer()), 2);
});

test('installed SpessaSynth parser reads the real MuseScore SF3 and can decode its samples', {
  skip: !existsSync(sf3) || !existsSync(path.join(root, 'node_modules/spessasynth_core/package.json'))
    ? 'Requires the staged SF3 bank and installed spessasynth_core' : false
}, async () => {
  const { BasicSoundBank, SoundBankLoader } = await import('spessasynth_core');
  const bytes = readFileSync(sf3);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  await BasicSoundBank.ready;
  const bank = SoundBankLoader.fromArrayBuffer(buffer);

  try {
    assert.equal(bank.presets.length, 309);
    // BasicSample.getAudioData is the installed 4.4 API for decoding to PCM.
    // Check every sample, releasing decoded copies to bound peak test memory.
    let decodedPoints = 0;
    let compressedSamples = 0;
    let audibleSamples = 0;
    for (const sample of bank.samples) {
      // Request the unconverted Vorbis bytes explicitly on both 4.4.15 and 4.4.16.
      const raw = sample.getRawData(true);
      if (raw instanceof Uint8Array && raw[0] === 79 && raw[1] === 103 && raw[2] === 103 && raw[3] === 83)
        compressedSamples++;
      const pcm = sample.getAudioData();
      assert.ok(pcm instanceof Float32Array, sample.name);
      assert.equal(pcm.length, sample.sampleLength, sample.name);
      assert.ok(pcm.length > 0, sample.name);
      assert.ok(pcm.every(Number.isFinite), sample.name);
      if (pcm.some(value => value !== 0)) audibleSamples++;
      decodedPoints += pcm.length;
      sample.releaseDecoded();
    }
    assert.ok(compressedSamples > 0, 'The fixture must exercise the Vorbis decoder.');
    assert.ok(audibleSamples > 0 && decodedPoints > 1000, 'The bank must decode to real PCM audio.');
  } finally {
    bank.destroySoundBank();
  }
});
