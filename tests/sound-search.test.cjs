const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { FAMILIES } = require(path.join(build, 'core/families.js'));
const { settingIndex, searchSettings } = require(path.join(build, 'ui/sound-search.js'));
const indexes = Object.fromEntries(FAMILIES.map(({ id }) => [id, settingIndex(id)]));

test('each family exposes its own model controls and distinct search destinations', () => {
  const examples = {
    bass: ['strings', 'Eight-string bass'], electric: ['strings', 'Pickup angle'],
    acoustic: ['strings', 'Listening point'], nylon: ['material', 'Material damping'],
    piano: ['impact', 'Felt hardness'], keys: ['impact', 'Tip hardness'],
    drums: ['impact', 'Snare wires'], metal: ['impact', 'Mallet mass'],
    bowed: ['sustain', 'Bow pressure'], brass: ['sustain', 'Embouchure'],
    flute: ['sustain', 'Air angle'], reed: ['sustain', 'Reed bite'],
    freeReed: ['sustain', 'Bellows pressure'], voice: ['sustain', 'Vowel focus'],
    synth: ['sustain', 'Wave shape'], other: ['model', 'Instrument family']
  };
  for (const [family, index] of Object.entries(indexes)) {
    const [panel, label] = examples[family];
    const [best] = searchSettings(index, label);
    assert.equal(best?.label, label, family);
    assert.equal(best.panel, panel, family);
    const paths = new Set();
    for (const item of index) {
      const key = item.path + ' / ' + item.label;
      assert.ok(!paths.has(key), family + ' has duplicate result ' + key);
      paths.add(key);
    }
    const has = name => index.some(item => item.label === name);
    assert.equal(has('Pickup angle'), family === 'bass' || family === 'electric', family);
    assert.equal(has('Vibrato variation'), family !== 'drums', family);
    assert.equal(has('Show playability checks'), !['other', 'synth', 'metal'].includes(family), family);
  }
  assert.ok(!indexes.other.some(item => ['strings', 'impact', 'sustain'].includes(item.panel)));
});

test('shared labels lead to separate instrument and master controls', () => {
  const index = indexes.piano;
  const thresholds = searchSettings(index, 'Threshold').filter(item => item.label === 'Threshold');
  assert.deepEqual(new Set(thresholds.map(item => item.path)),
    new Set(['Dynamics', 'Advanced · Master · Compressor', 'Advanced · Master · Limiter']));
  for (const [query, label, panel, stage] of [
    ['track compressor attack', 'Attack', 'compressor'],
    ['attack master', 'Attack', 'master', 'compressor'],
    ['instrument eq gain', 'Gain', 'eq'],
    ['MASTER EQ Gain', 'Gain', 'master', 'eq'],
    ['release limiter', 'Release', 'master', 'limiter'],
    ['master volume', 'Master volume', 'master', 'effects']
  ]) {
    const [best] = searchSettings(index, query);
    assert.deepEqual([best?.label, best?.panel, best?.stage], [label, panel, stage], query);
  }
});

test('Advanced lists its three pages first and indexes Signal inspection in Reference', () => {
  for (const [family, index] of Object.entries(indexes)) {
    const pages = searchSettings(index, 'advanced').slice(0, 3);
    assert.deepEqual(pages.map(item => item.panel), ['test', 'reference', 'master'], family);
    assert.ok(pages.every(item => item.path === 'Advanced' && item.pageOnly));
    const [target] = searchSettings(index, 'signal inspection');
    assert.equal(target?.path, 'Advanced · Reference');
    assert.ok(target.summary);
  }
});

test('search accepts aliases and reordered words, ignoring punctuation and accents', () => {
  const find = query => searchSettings(indexes.brass, query);
  assert.deepEqual(find('  ·  '), []);
  assert.deepEqual(find('volume nonexistentword'), []);
  assert.equal(find('  TÚBE-color  ')[0]?.label, 'Tube colour');
  assert.equal(find('attack envelope')[0]?.label, 'Attack');
  assert.equal(find('rain')[0]?.label, 'Ambience');
  const robin = find('robin round');
  assert.ok(robin.some(item => item.label === 'Alternate preset'));
  assert.ok(robin.some(item => item.label === 'Switching' && item.requires === 'Alternate preset'));
  assert.equal(find('midi cc74')[0]?.parameter, 'tone');
  assert.equal(find('fft')[0]?.analyzer, 'spectrum');
  assert.equal(find('fundamental')[0]?.label, 'Harmonic reference');
  assert.equal(find('H1 tuning')[0]?.panel,'shaping');
  assert.equal(find('ring air')[0]?.panel,'shaping');
  assert.equal(find('matching priorities')[0]?.panel,'reference');
});

test('hidden controls identify how to reveal the requested setting', () => {
  for (const [family, query, parent] of [
    ['electric', 'Cable capacitance', 'Pickup preset'],
    ['drums', 'Snare wires', 'Impact simulation'],
    ['piano', 'Sync strength', 'Rhythmic reference'],
    ['other', 'Mic sensitivity', 'Stage selection'],
    ['voice', 'Inspect partial', 'Compare audio']
  ]) {
    const [best] = searchSettings(indexes[family], query);
    assert.equal(best?.requires, parent, query);
    assert.ok(best.hint, query);
  }
});

test('advanced excitation and fingerprint search targets work across families',()=>{
  for (const index of Object.values(indexes)) {
    assert.equal(searchSettings(index,'advanced excitation')[0]?.summary,'[data-excitation] > summary');
    assert.equal(searchSettings(index,'contact stiffness')[0]?.panel,'shaping');
    assert.equal(searchSettings(index,'fingerprint')[0]?.summary,'[data-fingerprint] > summary');
  }
});
