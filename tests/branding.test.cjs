const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { gm } = require(path.join(build, 'core/project.js'));
const { instrumentGlyph, loadInstrumentSymbols } = require(path.join(build, 'ui/branding.js'));
const root = path.resolve(__dirname, '..');

test('instrument symbols follow the instrument layout and keep custom presets distinct', () => {
  const keyboard = gm(0, 'Grand Piano');
  const drums = gm(0, 'Drums', true);
  const guitar = gm(24, 'Guitar');
  const strings = gm(40, 'Violin');
  const melodic = gm(73, 'Flute');
  const mallet = gm(11, 'Vibraphone');

  const glyphs = [keyboard, drums, guitar, strings, melodic, mallet].map(instrumentGlyph);

  assert.deepEqual(glyphs, ['k', 'n', 'X', 'P', 'e', 'q']);
  assert.equal(new Set(glyphs).size, 6);
  assert.equal(instrumentGlyph({ ...keyboard, layout: 'mallet' }), 'k');
  assert.equal(instrumentGlyph({ ...keyboard, bankId: 'custom' }), 'e');
  assert.equal(instrumentGlyph({ ...drums, layout: 'keyboard' }), 'n');
});

test('symbol font becomes active only when a real face is loaded', async () => {
  const previous = global.document;
  const dataset = {};

  try {
    global.document = {
      documentElement: { dataset },
      fonts: { load: async () => [{ status: 'loaded' }] }
    };

    await loadInstrumentSymbols();
    assert.equal(dataset.instrumentSymbols, 'ready');
  } finally {
    if (previous === undefined)
      delete global.document;
    else
      global.document = previous;
  }
});

test('missing or unsupported decorative fonts preserve the default dot fallback', async () => {
  const previous = global.document;
  const dataset = {};

  try {
    global.document = { documentElement: { dataset } };
    await loadInstrumentSymbols();

    global.document.fonts = { load: async () => [] };
    await loadInstrumentSymbols();

    global.document.fonts = { load: async () => { throw Error('Font missing'); } };
    await loadInstrumentSymbols();

    assert.equal(dataset.instrumentSymbols, undefined);
  } finally {
    if (previous === undefined)
      delete global.document;
    else
      global.document = previous;
  }
});

function luminance(color) {
  const channels = color.slice(1).match(/../g).map(channel => {
    const value = Number.parseInt(channel, 16) / 255;

    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });

  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

function contrast(left, right) {
  const values = [luminance(left), luminance(right)].sort((a, b) => b - a);

  return (values[0] + 0.05) / (values[1] + 0.05);
}

test('dark, light and system palettes maintain readable text on principal controls', () => {
  const stylesheet = readFileSync(path.join(root, 'src/styles/theme.css'), 'utf8');
  const themes = [...stylesheet.matchAll(/:root(?:\[data-theme="(?:light|system)"\])?\s*\{([^}]+)\}/g)];
  const pairs = [
    ['text', 'background'],
    ['muted', 'panel'],
    ['secondary-text', 'track-bg'],
    ['secondary-text', 'active-bg'],
    ['primary-text', 'primary'],
    ['primary-text', 'primary-hover'],
    ['engaged-text', 'engaged'],
    ['menu-text', 'menu-bg'],
    ['menu-text', 'menu-hover'],
    ['note-text', 'note-fill']
  ];

  assert.equal(themes.length, 3);

  for (const [, declarations] of themes) {
    const palette = Object.fromEntries([...declarations.matchAll(/--([\w-]+):\s*(#[\da-f]{6});/gi)]
      .map(([, name, value]) => [name, value]));

    for (const [foreground, background] of pairs) {
      const ratio = contrast(palette[foreground], palette[background]);

      assert.ok(ratio >= 4.5, `${foreground} on ${background}: ${ratio.toFixed(2)}`);
    }
  }
});
