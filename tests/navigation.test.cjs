const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { readFileSync } = require('node:fs');

const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { attachTransportKeys, isTextEntry } = require(path.join(build, 'ui/transport-keys.js'));
const { MASTER_GAIN, masterGain } = require(path.join(build, 'audio/gain.js'));
const root = path.resolve(__dirname, '..');

// A deterministic fixture for the actual capture-phase transport listener.
// This tests routing and cancellation, not native browser focus behavior.
class ElementFixture {
  constructor(tag = 'button', properties = {}) {
    this.tag = tag;
    Object.assign(this, properties);
  }

  closest(selector) {
    return selector === this.tag ? this : null;
  }

  matches(selector) {
    return selector === '[role="combobox"][aria-expanded="false"]' && this.closedPicker;
  }
}

function keyboardFixture(run) {
  const previous = { Element: global.Element, HTMLElement: global.HTMLElement };
  global.Element = ElementFixture;
  global.HTMLElement = ElementFixture;

  let listener = null;
  let toggles = 0;
  let resets = 0;
  let blocked = false;

  const targetWindow = {
    addEventListener(type, handler, capture) {
      assert.equal(type, 'keydown');
      assert.equal(capture, true);
      listener = handler;
    },
    removeEventListener(type, handler, capture) {
      assert.equal(type, 'keydown');
      assert.equal(handler, listener);
      assert.equal(capture, true);
      listener = null;
    }
  };

  const detach = attachTransportKeys(targetWindow, {
    isBlocked: () => blocked,
    onToggle: () => toggles++,
    onReset: () => resets++
  });

  function press(target, extra = {}) {
    const event = {
      code: 'Space', key: ' ', target,
      defaultPrevented: false, stopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.stopped = true; },
      ...extra
    };

    listener?.(event);

    return event;
  }

  try {
    run({ press, detach, counts: () => [toggles, resets], block: () => blocked = true });
  } finally {
    if (listener)
      detach();

    Object.assign(global, previous);
  }
}

test('Space toggles playback when a note, button, select or numeric field has focus', () => {
  keyboardFixture(({ press, counts }) => {
    const controls = [
      new ElementFixture('svg'),
      new ElementFixture('button'),
      new ElementFixture('select'),
      new ElementFixture('input', { type: 'number' }),
      new ElementFixture('input', { type: 'range' }),
      new ElementFixture('input', { type: 'text', closedPicker: true })
    ];

    for (const control of controls) {
      const event = press(control);

      assert.equal(event.defaultPrevented, true);
      assert.equal(event.stopped, true);
    }

    assert.deepEqual(counts(), [controls.length, 0]);
  });
});

test('text entry, open instrument search and modal dialogs retain their own keys', () => {
  keyboardFixture(({ press, counts, block }) => {
    const fields = [
      new ElementFixture('input', { type: 'text' }),
      new ElementFixture('input', { type: 'search' }),
      new ElementFixture('input', { type: 'search', closedPicker: true }),
      new ElementFixture('textarea'),
      new ElementFixture('div', { isContentEditable: true })
    ];

    for (const field of fields) {
      assert.equal(isTextEntry(field), true);
      assert.equal(press(field).defaultPrevented, false);
    }

    block();
    assert.equal(press(new ElementFixture('button')).defaultPrevented, false);
    assert.deepEqual(counts(), [0, 0]);
  });
});

test('Space held down never retriggers playback and Ctrl+Space resets the marker', () => {
  keyboardFixture(({ press, counts, detach }) => {
    const button = new ElementFixture('button');
    press(button);

    assert.equal(press(button, { repeat: true }).defaultPrevented, true);
    assert.deepEqual(counts(), [1, 0]);

    press(button, { ctrlKey: true });
    press(button, { metaKey: true });
    assert.deepEqual(counts(), [1, 2]);

    assert.equal(press(button, { key: 'Enter', code: 'Enter' }).defaultPrevented, false);
    assert.equal(press(button, { isComposing: true }).defaultPrevented, false);
    assert.equal(press(button, { altKey: true }).defaultPrevented, false);

    detach();
    assert.equal(press(button).defaultPrevented, false);
    assert.deepEqual(counts(), [1, 2]);
  });
});

test('master amplification uses the preferred 2.8 multiplier for every volume level', () => {
  assert.equal(MASTER_GAIN, 2.8);
  assert.equal(masterGain(100), 2.8);
  assert.equal(masterGain(0), 0);
  assert.equal(masterGain(-10), 0);
  assert.ok(Math.abs(masterGain(150) - 4.2) < 1e-10);
  assert.equal(masterGain(250), 5.6);
  assert.ok(Math.abs(masterGain(70) - 1.96) < 1e-10);
});

test('both bank initialization and live master changes use the same gain function', () => {
  const engine = readFileSync(path.join(root, 'src/audio/engine.ts'), 'utf8');

  assert.match(engine, /private async loadBank[^]*?synth\.setSystemParameter\('gain', masterGain\(this\.masterVolume\)\)/);
  assert.match(engine, /openMonitor\([^]*?synth\.setSystemParameter\('gain', masterGain\(this\.masterVolume\)\)/);
  assert.match(engine, /setMaster\(volume: number\)[^]*?bank\.synth\.setSystemParameter\('gain', masterGain\(this\.masterVolume\)\)/);
  assert.match(engine, /target\.synth\?\.setSystemParameter\('gain', masterGain\(this\.masterVolume\)\)/);
});

test('grid chrome has independent sticky panes and never translates the note SVG', () => {
  const grid = readFileSync(path.join(root, 'src/editors/GridEditor.svelte'), 'utf8');
  const css = readFileSync(path.join(root, 'src/styles/instrument.css'), 'utf8');

  for (const pane of ['grid-corner', 'grid-labels', 'grid-ruler', 'grid-notes'])
    assert.ok(grid.includes(`class="${pane}"`));

  assert.ok(!grid.includes('translate(${scrollLeft}'));
  assert.ok(!grid.includes('translate(0 ${scrollTop}'));
  assert.ok(css.includes('position: sticky;'));
  assert.match(css, /\.grid-labels\s*\{[^}]*left: 0;/);
  assert.match(css, /\.grid-ruler\s*\{[^}]*top: 0;/);
  assert.ok(grid.includes('pinnedLeft: LABEL_WIDTH'));
  assert.ok(grid.includes('gridRegion(x, y, scroll.scrollLeft, scroll.scrollTop'));
  assert.ok(grid.includes('event.clientX - bounds.left - scroll.clientLeft + scroll.scrollLeft'));
  assert.ok(grid.includes('event.clientY - bounds.top - scroll.clientTop + scroll.scrollTop'));
  assert.ok(grid.includes("region === 'label'"));
  assert.ok(grid.includes('onscroll={syncScroll}'));
});

test('score zoom is independent and uses actual fit scale for paper and pointer zoom', () => {
  const app = readFileSync(path.join(root, 'src/App.svelte'), 'utf8');
  const score = readFileSync(path.join(root, 'src/editors/score/ScoreEditor.svelte'), 'utf8');

  assert.ok(app.includes('zoom={scoreZoom}'));
  assert.ok(app.includes('onZoom={zoomScore}'));
  assert.ok(app.includes('zoom={gridZoom}'));
  assert.ok(app.includes('attachTransportKeys(window'));
  assert.ok(score.includes('fitPaperScale(viewportWidth, viewportHeight) * zoom / 100'));
  assert.ok(score.includes('scale: paperScale'));
  assert.ok(score.includes('style:zoom={`${paperScale * 100}%`}'));
});

test('instrument labels wrap within fixed-height rows and use the same dimensions as the note grid', () => {
  const grid = readFileSync(path.join(root, 'src/editors/GridEditor.svelte'), 'utf8');
  const css = readFileSync(path.join(root, 'src/styles/instrument.css'), 'utf8');
  const labels = grid.slice(grid.indexOf('class="grid-labels"'), grid.lastIndexOf('<svg', grid.indexOf('bind:this={grid}')));

  assert.ok(labels.includes('style:height={`${rowHeight}px`}'));
  assert.ok(labels.includes('<span>{row.label}</span>'));
  assert.ok(labels.includes('onpointerdown={down}'));
  assert.ok(!labels.includes('<svg'));
  assert.ok(grid.includes('gridLabelWidth(layout, compact, coarsePointer)'));
  assert.match(css, /\.grid-label-row span\s*\{[^}]*white-space: normal;[^}]*overflow-wrap: anywhere;/);
});
