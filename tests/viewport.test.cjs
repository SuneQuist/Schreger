const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const buildDirectory = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const {
  anchorScroll, followScroll, stepZoom, arrangementWidth, rulerMarks, transportShortcut
} = require(path.join(buildDirectory, 'core/timeline.js'));
const { normalizePreferences } = require(path.join(buildDirectory, 'core/preferences.js'));
const { timelineViewport } = require(path.join(buildDirectory, 'ui/timeline-viewport.js'));

test('zoom preferences migrate old settings and retain independent view scales', () => {
  const old = normalizePreferences({ zoom: 150 });

  assert.equal(old.zoom, 150);
  assert.equal(old.arrangementZoom, 100);

  const independent = normalizePreferences({ zoom: 250, arrangementZoom: 75 });

  assert.equal(independent.zoom, 250);
  assert.equal(independent.arrangementZoom, 75);
  assert.equal(normalizePreferences({ zoom: 1 }).zoom, 50);
  assert.equal(normalizePreferences({ arrangementZoom: 1 }).arrangementZoom, 25);
  assert.equal(normalizePreferences({ arrangementZoom: 900 }).arrangementZoom, 400);
});

test('zoom steps are bounded and reversible around default zoom', () => {
  assert.equal(stepZoom(100, 1, 50), 125);
  assert.equal(stepZoom(125, -1, 50), 100);
  assert.equal(stepZoom(400, 1, 25), 400);
  assert.equal(stepZoom(50, -1, 50), 50);
  assert.equal(stepZoom(25, -1, 25), 25);
  assert.equal(stepZoom(100, 0, 25), 100);
});

test('long arrangements get readable widths at default zoom', () => {
  assert.equal(arrangementWidth(4, 800, 100), 800);
  assert.equal(arrangementWidth(4, 800, 50), 400);
  assert.equal(arrangementWidth(4, 800, 200), 1600);
  assert.equal(arrangementWidth(512, 800, 100), 512 * 48);
  assert.equal(arrangementWidth(512, 800, 400), 512 * 48 * 4);
  assert.equal(rulerMarks(512, 512).length, 512);
});

test('pointer-centered zoom preserves the exact tick in a scrolled grid', () => {
  const oldScroll = 300;
  const pointer = 200;
  const origin = 130;
  const oldScale = 0.0625;
  const newScale = oldScale * 2;

  const tick = (oldScroll + pointer - origin) / oldScale;
  const newScroll = anchorScroll(oldScroll, pointer, oldScale, newScale, origin, 5000);

  assert.equal((newScroll + pointer - origin) / newScale, tick);
  assert.equal(anchorScroll(newScroll, pointer, newScale, oldScale, origin, 5000), oldScroll);
  assert.equal(anchorScroll(0, 20, oldScale, newScale, origin, 5000), 0);
  assert.equal(anchorScroll(900, 200, oldScale, newScale, origin, 1000), 1000);
  assert.equal(anchorScroll(0, 200, newScale, oldScale, origin, 5000), 0);
});

test('playhead following is stable in the visible area and advances at edges', () => {
  assert.equal(followScroll(500, 300, 600, 5000), 300);
  assert.equal(followScroll(880, 300, 600, 5000), 730);
  assert.equal(followScroll(120, 730, 600, 5000), 0);
  assert.equal(followScroll(5600, 4600, 600, 5000), 5000);
  assert.equal(followScroll(500, 300, 0, 5000), 300);
});

test('Ctrl+Space resets even with a focused button, plain Space keeps native controls', () => {
  assert.equal(transportShortcut('Space', true, false, false), 'reset');
  assert.equal(transportShortcut('Space', true, false, true), 'reset');
  assert.equal(transportShortcut('Space', false, false, false), 'toggle');
  assert.equal(transportShortcut('Space', false, false, true), null);
  assert.equal(transportShortcut('Space', true, true, true), null);
  assert.equal(transportShortcut('KeyZ', true, false, false), null);
});

// Exercise the real viewport action against a deterministic DOM/animation
// fixture. The browser's scroll clamping and event cancellation are simulated.
class Viewport extends EventTarget {
  clientWidth = 500;
  scrollWidth = 4000;
  clientLeft = 0;
  clientTop = 0;
  clientHeight = 400;
  scrollHeight = 2000;
  offset = 0;
  verticalOffset = 0;
  captured = new Set();
  classes = new Set();
  classList = {
    add: value => this.classes.add(value),
    remove: value => this.classes.delete(value)
  };
  elements = new Map();
  editingText = false;

  get scrollLeft() {
    return this.offset;
  }

  set scrollLeft(value) {
    this.offset = Math.max(0, Math.min(this.scrollWidth - this.clientWidth, value));
  }

  get scrollTop() {
    return this.verticalOffset;
  }

  set scrollTop(value) {
    this.verticalOffset = Math.max(0, Math.min(this.scrollHeight - this.clientHeight, value));
  }

  setPointerCapture(pointer) {
    this.captured.add(pointer);
  }

  hasPointerCapture(pointer) {
    return this.captured.has(pointer);
  }

  releasePointerCapture(pointer) {
    this.captured.delete(pointer);
  }

  getBoundingClientRect() {
    return { left: 100, top: 50 };
  }

  closest() {
    return this.editingText ? this : null;
  }

  querySelector(selector) {
    return this.elements.get(selector) ?? null;
  }

  emit(type, properties = {}) {
    const event = new Event(type, { cancelable: true });

    Object.assign(event, properties);
    this.dispatchEvent(event);

    return event;
  }
}

function fixture(callback) {
  const previous = {
    requestAnimationFrame: global.requestAnimationFrame,
    cancelAnimationFrame: global.cancelAnimationFrame,
    Element: global.Element
  };

  const frames = new Map();
  let nextFrame = 0;

  global.requestAnimationFrame = handler => {
    const frame = ++nextFrame;

    frames.set(frame, handler);

    return frame;
  };
  global.cancelAnimationFrame = frame => frames.delete(frame);
  global.Element = Viewport;

  function flush() {
    const pending = [...frames.values()];

    frames.clear();

    for (const handler of pending)
      handler(0);
  }

  const viewport = new Viewport();
  let options = {
    zoom: 100,
    minimum: 25,
    scale: 1,
    markerTick: 0,
    resetVersion: 0,
    onZoom: zoom => {
      viewport.scrollWidth = 4000 * zoom / 100;
      viewport.scrollHeight = 2000 * zoom / 100;
      update({ zoom, scale: zoom / 100 });
    }
  };

  const action = timelineViewport(viewport, options);

  function update(changes) {
    options = { ...options, ...changes };

    action.update(options);
  }

  try {
    flush();
    callback({ viewport, update, flush, frames, action, getOptions: () => options });
  } finally {
    action.destroy();
    Object.assign(global, previous);
  }
}

test('viewport wheel zoom is local, cancels browser zoom and retains pointer position', () => {
  fixture(({ viewport, flush, getOptions }) => {
    viewport.scrollLeft = 300;
    viewport.emit('scroll');

    const ordinary = viewport.emit('wheel', { deltaY: -120, clientX: 300 });

    assert.equal(ordinary.defaultPrevented, false);
    assert.equal(getOptions().zoom, 100);

    const zooming = viewport.emit('wheel', { deltaY: -120, clientX: 300, ctrlKey: true });

    assert.equal(zooming.defaultPrevented, true);
    flush();
    assert.equal(getOptions().zoom, 125);
    assert.equal(viewport.scrollLeft, 425);
    assert.equal((viewport.scrollLeft + 200) / getOptions().scale, 500);
  });
});

test('keyboard plus, minus and zero zoom only the focused viewport', () => {
  fixture(({ viewport, flush, getOptions }) => {
    const plus = viewport.emit('keydown', { key: '+', code: 'Equal' });

    flush();
    assert.equal(plus.defaultPrevented, true);
    assert.equal(getOptions().zoom, 125);

    viewport.emit('keydown', { key: '-', code: 'Minus' });
    flush();
    assert.equal(getOptions().zoom, 100);

    viewport.emit('keydown', { key: '+', code: 'NumpadAdd' });
    flush();
    viewport.emit('keydown', { key: '0', code: 'Digit0' });
    flush();
    assert.equal(getOptions().zoom, 100);

    viewport.editingText = true;
    const typing = viewport.emit('keydown', { key: '+', code: 'Equal' });
    flush();
    assert.equal(typing.defaultPrevented, false);
    assert.equal(getOptions().zoom, 100);
  });
});

test('playhead moves follow both directions while stationary markers allow manual browsing', () => {
  fixture(({ viewport, update, flush, frames }) => {
    update({ markerTick: 1000 });
    flush();
    assert.equal(viewport.scrollLeft, 875);

    update({ markerTick: 1100 });
    flush();
    assert.equal(viewport.scrollLeft, 875);

    // A loop wraps back to its start.
    update({ markerTick: 100 });
    flush();
    assert.equal(viewport.scrollLeft, 0);

    viewport.scrollLeft = 2200;
    viewport.emit('scroll');
    update({ markerTick: 100 });
    assert.equal(frames.size, 0);
    assert.equal(viewport.scrollLeft, 2200);

    update({ markerTick: 0, resetVersion: 1 });
    flush();
    assert.equal(viewport.scrollLeft, 0);

    viewport.scrollLeft = 2000;
    viewport.emit('scroll');
    update({ resetVersion: 2 });
    flush();
    assert.equal(viewport.scrollLeft, 0);
  });
});

test('score scrolling uses the rendered marker and falls back to the current measure', () => {
  fixture(({ viewport, update, flush }) => {
    const marker = {
      getBoundingClientRect: () => ({ left: 100 + 1800 - viewport.scrollLeft })
    };

    viewport.elements.set('.score-playhead', marker);
    update({ markerTick: 120, markerSelector: '.score-playhead' });
    flush();
    assert.equal(viewport.scrollLeft, 1675);

    viewport.elements.clear();
    viewport.elements.set('[data-measure-index="2"]', {
      getBoundingClientRect: () => ({ left: 100 + 800 - viewport.scrollLeft })
    });
    update({ markerTick: 240, fallbackSelector: '[data-measure-index="2"]' });
    flush();
    assert.equal(viewport.scrollLeft, 675);
  });
});

test('button-based zoom anchors to viewport center and cleanup cancels scheduled work', () => {
  fixture(({ viewport, update, flush, frames, action }) => {
    viewport.scrollLeft = 500;
    viewport.emit('scroll');
    viewport.scrollWidth = 8000;
    update({ zoom: 200, scale: 2 });
    flush();
    assert.equal(viewport.scrollLeft, 1250);

    update({ markerTick: 100 });
    assert.equal(frames.size, 1);
    action.destroy();
    assert.equal(frames.size, 0);

    const wheel = viewport.emit('wheel', { ctrlKey: true, deltaY: -100, clientX: 300 });
    assert.equal(wheel.defaultPrevented, false);
  });
});


test('paper follows the rendered marker vertically and rewind resets both axes', () => {
  fixture(({ viewport, update, flush }) => {
    let markerY = 1000;

    viewport.elements.set('.score-playhead', {
      getBoundingClientRect: () => ({ left: 100 + 1800 - viewport.scrollLeft, top: 50 + markerY - viewport.scrollTop })
    });

    update({ markerTick: 120, markerSelector: '.score-playhead', vertical: true });
    flush();
    assert.equal(viewport.scrollLeft, 1675);
    assert.equal(viewport.scrollTop, 900);

    markerY = 100;
    viewport.elements.clear();
    update({ markerTick: 0, resetVersion: 1 });
    flush();
    assert.equal(viewport.scrollLeft, 0);
    assert.equal(viewport.scrollTop, 0);
  });
});

test('paper zoom anchors the vertical pointer and middle-button drag pans both axes', () => {
  fixture(({ viewport, update, flush }) => {
    update({ vertical: true, markerTick: null });
    flush();
    viewport.scrollLeft = 300;
    viewport.scrollTop = 200;
    viewport.emit('scroll');

    const wheel = viewport.emit('wheel', { ctrlKey: true, deltaY: -120, clientX: 300, clientY: 150 });
    assert.equal(wheel.defaultPrevented, true);
    flush();
    assert.equal(viewport.scrollLeft, 425);
    assert.equal(viewport.scrollTop, 275);

    const down = viewport.emit('pointerdown', { button: 1, pointerId: 7, clientX: 300, clientY: 150 });
    assert.equal(down.defaultPrevented, true);
    assert.equal(viewport.hasPointerCapture(7), true);
    viewport.emit('pointermove', { pointerId: 7, clientX: 250, clientY: 90 });
    assert.equal(viewport.scrollLeft, 475);
    assert.equal(viewport.scrollTop, 335);
    viewport.emit('pointerup', { pointerId: 7 });
    assert.equal(viewport.hasPointerCapture(7), false);
    assert.equal(viewport.classes.has('paper-panning'), false);
  });
});
