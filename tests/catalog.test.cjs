const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, readFileSync } = require('node:fs');
const path = require('node:path');
const { DOMParser } = require('@xmldom/xmldom');

const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { gm, patchId, createProject, makeNote } = require(path.join(build, 'core/project.js'));
const { readCatalogBank, catalogOptions, searchInstruments, preferredInstrument, initialImportChoices } = require(path.join(build, 'core/catalog.js'));
const { parseMusicXml } = require(path.join(build, 'core/import/musicxml.js'));
const { importParts } = require(path.join(build, 'core/import/placement.js'));

global.DOMParser = DOMParser;

const root = path.resolve(__dirname, '..');
const standard = [
  gm(0, 'Grand Piano'), gm(11, 'Vibraphone'), gm(40, 'Violin'),
  gm(42, 'Cello'), gm(78, 'Whistle'), gm(0, 'Standard Kit', true)
];
const additional = { ...gm(40, 'Violin'), bankId: 'other-bank' };
const banks = [
  { id: 'generaluser', name: 'GeneralUser GS', size: 100, presets: standard },
  { id: 'other-bank', name: 'Solo Strings', size: 100, presets: [additional] }
];

function part(name, program, percussion = false) {
  return {
    name, program, percussion, duration: 960,
    notes: [makeNote(60, 0, 960)]
  };
}

function riffHeader() {
  const header = new ArrayBuffer(12);
  const view = new DataView(header);

  view.setUint32(0, 0x52494646, false);
  view.setUint32(4, 4, true);
  view.setUint32(8, 0x7366626b, false);

  return header;
}

test('catalog preserves exact identities for equally named instruments in different banks', () => {
  const options = catalogOptions(banks);
  const violins = searchInstruments(options, 'violin');

  assert.equal(options.length, 7);
  assert.equal(violins.length, 2);
  assert.notEqual(violins[0].id, violins[1].id);
  assert.equal(searchInstruments(options, 'solo strings violin')[0].id, patchId(additional));
});

test('search is case-insensitive, matches multiple words and includes drum kits', () => {
  const options = catalogOptions(banks);

  assert.equal(searchInstruments(options, 'VIBRA')[0].instrument.program, 11);
  assert.equal(searchInstruments(options, 'grand PI')[0].instrument.program, 0);
  assert.equal(searchInstruments(options, 'drums')[0].instrument.isDrum, true);
  assert.equal(searchInstruments(options, 'nonexistent').length, 0);
  assert.equal(searchInstruments(options, ' ').length, options.length);
});

test('catalog can extract plain patches without retaining a synthesizer or sample bank', () => {
  let released = false;
  const presets = standard.map(preset => ({ ...preset }));
  const catalog = readCatalogBank('custom-bank', 'Custom', riffHeader(), () => ({
    presets,
    destroySoundBank() {
      released = true;
      presets.length = 0;
    }
  }));

  assert.equal(released, true);
  assert.equal(catalog.presets.length, standard.length);
  assert.equal(catalog.presets[2].bankId, 'custom-bank');
  assert.equal(catalog.presets[5].isDrum, true);
});

test('catalog rejects invalid files before parsing and releases an empty parsed bank', () => {
  let parsed = false;
  let released = false;
  const parser = () => {
    parsed = true;

    return { presets: [], destroySoundBank() { released = true; } };
  };

  assert.throws(() => readCatalogBank('invalid', 'Invalid', new ArrayBuffer(12), parser), /invalid/i);
  assert.equal(parsed, false);
  assert.throws(() => readCatalogBank('empty', 'Empty', riffHeader(), parser), /no instruments/i);
  assert.equal(released, true);
});

test('import defaults respect explicit MIDI programs even when another instrument is selected', () => {
  const selected = gm(78, 'Whistle');
  const presets = [...standard, additional];

  assert.equal(preferredInstrument(part('Violin melody', 40), presets, selected).name, 'Violin');
  assert.equal(preferredInstrument(part('Cello accompaniment', 42), presets, selected).name, 'Cello');
  assert.equal(preferredInstrument(part('Vibraphone', 11), presets, selected).name, 'Vibraphone');
  assert.equal(preferredInstrument(part('Percussion', 0, true), presets, selected).isDrum, true);
});

test('parts without a program match a named instrument and otherwise fall back predictably', () => {
  const selected = gm(78, 'Whistle');

  assert.equal(preferredInstrument(part('Cello accompaniment'), standard, selected).name, 'Cello');
  assert.equal(preferredInstrument(part('Unnamed staff'), standard, selected).name, 'Whistle');
  assert.equal(preferredInstrument(part('Unknown drums', undefined, true), standard, selected).isDrum, true);
});

test('the fixed example score defaults both parts to new, correctly assigned tracks', () => {
  const score = parseMusicXml(readFileSync(path.join(root, 'tests/fixtures/import-demo.musicxml'), 'utf8'));
  const choices = initialImportChoices(score.parts, standard, gm(78, 'Whistle'));

  assert.deepEqual(choices.map(choice => [choice.enabled, choice.destination, choice.instrument.name]), [
    [true, 'new', 'Violin'], [true, 'new', 'Cello']
  ]);
});

test('explicit cross-type assignment keeps MIDI keys and does not change existing instruments', () => {
  const project = createProject();
  const drum = gm(0, 'Standard Kit', true);
  const melody = part('Melody', 40);
  const placement = importParts(project, [{ part: melody, instrument: drum, reinterpretKeys: true }], 0);

  assert.equal(placement.project.tracks[0].instrument.name, 'Grand Piano');
  assert.equal(placement.project.tracks[1].instrument.isDrum, true);
  assert.equal(placement.project.tracks[1].notes[0].key, 60);
  assert.equal(placement.project.tracks[1].notes[0].notation, undefined);
});

// On a full installation, exercise the real parser against the user's actual
// GeneralUser file. A source-only release can still run the pure core tests.
const sf2 = path.join(root, 'public/soundfonts/generaluser.sf2');
let hasParser = existsSync(path.join(root, 'node_modules/spessasynth_core/package.json'));

try {
  require.resolve('spessasynth_core');
  hasParser = true;
} catch { }

test('real GeneralUser SoundFont exposes the expected presets without audio', {
  skip: !existsSync(sf2) || !hasParser ? 'Requires installed spessasynth_core and generaluser.sf2' : false
}, async () => {
  const { SoundBankLoader } = await import('spessasynth_core');
  const bytes = readFileSync(sf2);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const bank = readCatalogBank('generaluser', 'GeneralUser GS', buffer, data => SoundBankLoader.fromArrayBuffer(data));
  const options = catalogOptions([bank]);

  for (const [program, name] of [[0, 'Grand Piano'], [11, 'Vibraphone'], [40, 'Violin'], [42, 'Cello'], [78, 'Whistle']]) {
    const match = bank.presets.find(preset => !preset.isDrum && preset.bankMSB === 0 && preset.bankLSB === 0 && preset.program === program);

    assert.ok(match, `${name} is missing from the bank`);
  }

  assert.ok(options.length >= 128);
  assert.ok(options.some(option => option.instrument.isDrum));
});
