const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { createProject, makeNote } = require(path.join(build, 'core/project.js'));
const { arrangementToSource, sourceToArrangement } = require(path.join(build, 'core/source-navigation.js'));

function track(sections) {
  const result = createProject().tracks[0];
  if (sections !== undefined)
    result.sections = sections;
  return result;
}

function section(id, start, duration, sourceStart = start) {
  return { id, name: id, start, duration, sourceStart };
}

function location(sourceTick, arrangementTick, sectionId = null) {
  return { sourceTick, arrangementTick, sectionId };
}

test('implicit tracks use source time directly, including empty composition space', () => {
  const source = track();
  assert.deepEqual(sourceToArrangement(source, 120, 1000), location(120, 120));
  assert.deepEqual(arrangementToSource(source, 300.5, 1000), location(300.5, 300.5));
  assert.equal(sourceToArrangement(source, 1000, 1000), null);
  assert.equal(arrangementToSource(source, 1000, 1000), null);
  assert.deepEqual(sourceToArrangement(source, 1000, 1000, { includeEnd: true }), location(1000, 1000));
  assert.deepEqual(arrangementToSource(source, 1000, 1000, true), location(1000, 1000));
  assert.equal(sourceToArrangement(source, 1200, 1000, { includeEnd: true }), null);
});

test('an explicitly empty arrangement has no source mapping, even with retained notes', () => {
  const source = track([]);
  source.notes = [makeNote(60, 0, 500, 90)];
  assert.equal(sourceToArrangement(source, 120, 1000), null);
  assert.equal(arrangementToSource(source, 120, 1000), null);
  assert.equal(arrangementToSource(source, 0, 1000, true), null);
});

test('moving a section shifts the transport without changing its source cursor', () => {
  const source = track([section('moved', 4000, 1000, 0)]);
  assert.deepEqual(sourceToArrangement(source, 250, 6000), location(250, 4250, 'moved'));
  assert.deepEqual(arrangementToSource(source, 4250, 6000), location(250, 4250, 'moved'));
  assert.equal(arrangementToSource(source, 250, 6000), null);
});

test('legacy sections without sourceStart retain their original absolute source timing', () => {
  const source = track([{ id: 'old', name: 'Old section', start: 2000, duration: 500 }]);
  assert.deepEqual(sourceToArrangement(source, 2100, 4000), location(2100, 2100, 'old'));
  assert.deepEqual(arrangementToSource(source, 2100, 4000), location(2100, 2100, 'old'));
});

test('trimmed source windows exclude hidden notes and preserve every project field', () => {
  const source = track([section('trim', 2000, 200, 300)]);
  source.notes = [makeNote(60, 0, 800, 90)];
  const before = structuredClone(source);
  assert.equal(sourceToArrangement(source, 299, 3000), null);
  assert.equal(sourceToArrangement(source, 500, 3000), null);
  assert.deepEqual(sourceToArrangement(source, 350, 3000), location(350, 2050, 'trim'));
  assert.deepEqual(arrangementToSource(source, 2050, 3000), location(350, 2050, 'trim'));
  assert.deepEqual(source, before);
});

test('arrangement gaps and unplaced source passages do not guess another musical position', () => {
  const source = track([section('first', 500, 100, 0), section('second', 1000, 100, 300)]);
  assert.equal(arrangementToSource(source, 700, 2000), null);
  assert.equal(arrangementToSource(source, 700, 2000, true), null);
  assert.equal(sourceToArrangement(source, 200, 2000, { nearTick: 700, includeEnd: true }), null);
});

test('a shared split boundary belongs to the following section in both directions', () => {
  const source = track([section('left', 1000, 100, 0), section('right', 1100, 100, 100)]);
  assert.deepEqual(arrangementToSource(source, 1100, 2000), location(100, 1100, 'right'));
  assert.deepEqual(arrangementToSource(source, 1100, 2000, true), location(100, 1100, 'right'));
  assert.deepEqual(sourceToArrangement(source, 100, 2000, {
    preferredSectionId: 'left', includeEnd: true
  }), location(100, 1100, 'right'));
});

test('a final endpoint is available for paused cursors but never an active playing window', () => {
  const source = track([section('last', 1000, 100, 300)]);
  assert.equal(arrangementToSource(source, 1100, 2000), null);
  assert.deepEqual(arrangementToSource(source, 1100, 2000, true), location(400, 1100, 'last'));
  assert.equal(sourceToArrangement(source, 400, 2000), null);
  assert.deepEqual(sourceToArrangement(source, 400, 2000, { includeEnd: true }), location(400, 1100, 'last'));
  assert.equal(arrangementToSource(source, 1101, 2000, true), null);
});

test('opening a repeated placement keeps that occurrence even when another is nearer', () => {
  const source = track([section('first', 0, 400, 0), section('repeat', 3000, 400, 0)]);
  assert.deepEqual(sourceToArrangement(source, 150, 5000, {
    preferredSectionId: 'repeat', nearTick: 100
  }), location(150, 3150, 'repeat'));
});

test('an unavailable preferred placement falls back to the currently active source window', () => {
  const source = track([section('old', 0, 100, 0), section('active', 3000, 300, 100), section('near', 100, 300, 100)]);
  assert.deepEqual(sourceToArrangement(source, 350, 5000, {
    preferredSectionId: 'old', nearTick: 3010
  }), location(350, 3250, 'active'));
  assert.deepEqual(sourceToArrangement(source, 350, 5000, {
    preferredSectionId: 'deleted', nearTick: 3010
  }), location(350, 3250, 'active'));
});

test('repeated passages otherwise select their nearest arranged occurrence with a stable earlier tie', () => {
  const source = track([section('late', 2000, 100, 0), section('early', 0, 100, 0)]);
  assert.deepEqual(sourceToArrangement(source, 50, 4000, { nearTick: 1900 }), location(50, 2050, 'late'));
  assert.deepEqual(sourceToArrangement(source, 50, 4000, { nearTick: 1050 }), location(50, 50, 'early'));
});

test('mapping rejects nonfinite, negative and out-of-arrangement transport positions', () => {
  const source = track([section('part', 200, 200, 100)]);
  for (const tick of [NaN, Infinity, -1]) {
    assert.equal(sourceToArrangement(source, tick, 1000), null);
    assert.equal(arrangementToSource(source, tick, 1000), null);
  }
  assert.equal(arrangementToSource(source, 1001, 1000, true), null);
  assert.equal(arrangementToSource(source, 300, 250, true), null);
  assert.equal(sourceToArrangement(source, 250, 250, { includeEnd: true }), null);
  assert.equal(sourceToArrangement(source, 100, 0), null);
  assert.equal(arrangementToSource(source, 100, NaN), null);
});

test('ordinary split and loop traversal round-trip source cursors through the active occurrence', () => {
  const source = track([
    section('one-a', 1000, 100, 50), section('one-b', 1100, 100, 150),
    section('repeat-a', 2000, 100, 50), section('repeat-b', 2100, 100, 150)
  ]);
  for (const arranged of [1000, 1040.5, 1100, 1199, 2000, 2040.5, 2100, 2199]) {
    const active = arrangementToSource(source, arranged, 3000);
    assert.ok(active);
    const resumed = sourceToArrangement(source, active.sourceTick, 3000, {
      preferredSectionId: active.sectionId, nearTick: arranged
    });
    assert.deepEqual(resumed, active);
  }
});
