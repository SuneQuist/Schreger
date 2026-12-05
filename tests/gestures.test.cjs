const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { readFileSync } = require('node:fs');
const root = path.resolve(__dirname, '..');
const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { touchPair, pinchZoom, pinchScroll } = require(path.join(build, 'ui/touch-gestures.js'));
const { makeNote, PPQ } = require(path.join(build, 'core/project.js'));
const { splitSelectedNotes, canSplitNote, MIN_COPY_TICKS } = require(path.join(build, 'core/composition.js'));
const read = file => readFileSync(path.join(root, file), 'utf8');

test('pinching uses a stable two-finger midpoint and bounded zoom', () => {
  assert.deepEqual(touchPair({clientX: 100, clientY: 100}, {clientX: 200, clientY: 100}), {
    center: {clientX: 150, clientY: 100}, distance: 100
  });
  assert.equal(pinchZoom(100, 100, 200, 50), 200);
  assert.equal(pinchZoom(100, 100, 20, 50), 50);
  assert.equal(pinchZoom(300, 100, 200, 25), 400);
  assert.equal(pinchZoom(100, 100, 100, 50), 100);
});

test('two-finger pan keeps scale unchanged and pinch preserves a musical anchor', () => {
  assert.equal(pinchScroll(300, 200, 250, 1, 0, 1000), 250);
  assert.equal(pinchScroll(300, 200, 200, 2, 130, 1000), 670);
  assert.equal(pinchScroll(300, 200, 250, 2, 130, 1000), 620);
  assert.equal(pinchScroll(0, 100, 200, 1, 0, 1000), 0);
  assert.equal(pinchScroll(900, 200, 100, 2, 0, 1000), 1000);
});

test('splitting a selected note preserves duration, pitch, velocity and fingering', () => {
  const note = { ...makeNote(64, PPQ, PPQ, 88), fingering: { string: 0 }, notation: { spelling: 'e/4' } };
  const other = makeNote(60, 0, PPQ);
  const split = splitSelectedNotes([note, other], new Set([note.id]), PPQ + PPQ / 2);
  assert.equal(split.length, 3);
  assert.equal(split[0].id, note.id);
  assert.notEqual(split[1].id, note.id);
  assert.equal(split[0].duration + split[1].duration, note.duration);
  assert.equal(split[1].start, PPQ + PPQ / 2);
  assert.equal(split[1].key, 64);
  assert.equal(split[1].velocity, 88);
  assert.deepEqual(split[1].fingering, note.fingering);
  assert.deepEqual(split[1].notation, note.notation);
  assert.equal(split[2], other);
  assert.equal(note.duration, PPQ);
});

test('split refuses tiny fragments and leaves unselected notes unchanged', () => {
  const note = makeNote(60, PPQ, PPQ);
  assert.equal(canSplitNote(note, note.start + MIN_COPY_TICKS - 1), false);
  assert.equal(canSplitNote(note, note.start + MIN_COPY_TICKS), true);
  assert.equal(canSplitNote(note, note.start + note.duration - MIN_COPY_TICKS), true);
  assert.equal(canSplitNote(note, note.start + note.duration - MIN_COPY_TICKS + 1), false);
  assert.deepEqual(splitSelectedNotes([note], new Set([note.id]), note.start), [note]);
  assert.deepEqual(splitSelectedNotes([note], new Set(), note.start + PPQ / 2), [note]);
});

test('touch cancellation is shared and the score defers its edits until release', () => {
  const gestures = read('src/ui/touch-gestures.ts');
  const viewport = read('src/ui/timeline-viewport.ts');
  const score = read('src/editors/score/ScoreMeasure.svelte');
  const grid = read('src/editors/GridEditor.svelte');
  const arrangement = read('src/components/ArrangementEditor.svelte');
  assert.ok(gestures.includes("new PointerEvent('pointercancel'"));
  assert.ok(gestures.includes('clearHold()'));
  assert.ok(viewport.includes('attachTouchGestures(node'));
  assert.ok(score.includes('commitOrDefer(event, () => { if (!disabled) onAdd(start, step); })'));
  assert.ok(score.includes('onpointercancel={cancelPointer}'));
  assert.ok(grid.includes('use:touchHold={openNoteContext}'));
  assert.ok(arrangement.includes('use:touchHold='));
});

// Exercise the capture-phase gesture controller independently of Svelte.
// Real pointer capture and scroll geometry are covered by the browser fixture.
function withTouchFixture(run) {
  const OriginalElement = global.Element;
  const OriginalPointerEvent = global.PointerEvent;
  const listeners = new Map();
  const captures = new Set();
  const events = [];
  let panEnabled = true;

  class Surface {
    closest() { return null; }
    hasPointerCapture(pointer) { return captures.has(pointer); }
    setPointerCapture(pointer) { captures.add(pointer); }
    releasePointerCapture(pointer) { captures.delete(pointer); }
    addEventListener(type, handler) { listeners.set(type, handler); }
    removeEventListener(type) { listeners.delete(type); }
    dispatchEvent(event) { events.push(['cancel', event.pointerId]); }
  }

  global.Element = Surface;
  global.PointerEvent = class { constructor(type, data) { Object.assign(this, { type, ...data }); } };
  const node = new Surface();
  const child = new Surface();
  const { attachTouchGestures } = require(path.join(build, 'ui/touch-gestures.js'));
  const detach = attachTouchGestures(node, {
    panEnabled: () => panEnabled,
    onStart: (pair, single) => events.push(['start', single, pair.center]),
    onMove: pair => events.push(['move', pair.center]),
    onEnd: () => events.push(['end'])
  });

  function send(type, pointerId, clientX, clientY) {
    const event = {
      type, pointerId, clientX, clientY, pointerType: 'touch', target: child, detail: 1,
      prevented: false, stopped: false,
      composedPath: () => [child, node],
      preventDefault() { this.prevented = true; },
      stopImmediatePropagation() { this.stopped = true; }
    };
    listeners.get(type)?.(event);
    return event;
  }

  try {
    run({ send, events, captures, setPan: value => panEnabled = value });
  } finally {
    detach();
    global.Element = OriginalElement;
    global.PointerEvent = OriginalPointerEvent;
  }
}

test('one-finger Pan owns the first contact and suppresses editing and compatibility clicks', () => {
  withTouchFixture(({ send, events, captures }) => {
    const start = send('pointerdown', 1, 200, 300);
    assert.equal(start.stopped, true);
    assert.ok(captures.has(1));
    assert.equal(send('pointermove', 1, 120, 200).prevented, true);
    assert.equal(send('pointerup', 1, 120, 200).stopped, true);
    assert.equal(send('click', 1, 120, 200).stopped, true);
    assert.equal(send('dblclick', 1, 120, 200).stopped, true);
    assert.deepEqual(events, [
      ['start', true, { clientX: 200, clientY: 300 }],
      ['move', { clientX: 120, clientY: 200 }],
      ['end']
    ]);
    assert.equal(captures.size, 0);
  });
});

test('Pan can become a pinch and then continue as a one-finger drag without cancelling a nonexistent draft', () => {
  withTouchFixture(({ send, events }) => {
    send('pointerdown', 1, 100, 200);
    send('pointerdown', 2, 200, 200);
    send('pointermove', 2, 250, 200);
    send('pointerup', 2, 250, 200);
    send('pointermove', 1, 80, 160);
    send('pointerup', 1, 80, 160);
    assert.deepEqual(events.filter(event => event[0] === 'start').map(event => event[1]), [true, false, true]);
    assert.equal(events.filter(event => event[0] === 'cancel').length, 0);
    assert.equal(events.filter(event => event[0] === 'end').length, 3);
  });
});

test('turning Pan off restores single-finger editing and second-contact draft cancellation', () => {
  withTouchFixture(({ send, events, setPan }) => {
    setPan(false);
    assert.equal(send('pointerdown', 1, 100, 200).stopped, false);
    assert.equal(send('pointerup', 1, 100, 200).stopped, false);
    assert.equal(send('click', 1, 100, 200).stopped, false);
    send('pointerdown', 3, 100, 200);
    assert.equal(send('pointerdown', 4, 200, 200).stopped, true);
    assert.deepEqual(events, [['cancel', 3], ['start', false, { clientX: 150, clientY: 200 }]]);
    send('pointerup', 4, 200, 200);
    assert.equal(send('pointerup', 3, 100, 200).stopped, true);
  });
});
