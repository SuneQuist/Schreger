const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { gm, makeNote, createProject, PPQ } = require(path.join(build, 'core/project.js'));
const { adjustNotes, canCloseNoteGaps } = require(path.join(build, 'core/composition.js'));
const { TempoMap } = require(path.join(build, 'core/tempo.js'));
const piano = gm(0, 'Grand Piano');
const clock = new TempoMap(createProject());

function close(notes, selection, instrument = piano) {
  return adjustNotes(notes, new Set(selection.map(note => note.id)), instrument,
    { kind: 'close-gaps' }, clock, 32 * PPQ);
}
function chord(keys, start, duration = PPQ) {
  return keys.map((key, index) => makeNote(key, start, duration + index * PPQ / 4, 70 + index * 6));
}

test('closes four chord gaps backwards and keeps voicing, durations, velocity and IDs', () => {
  const groups = [
    chord([60, 64, 67], 0),
    chord([62, 65, 69], 4 * PPQ),
    chord([64, 67, 71], 9 * PPQ),
    chord([65, 69, 72], 14 * PPQ)
  ];
  const notes = groups.flat();
  const original = structuredClone(notes);
  assert.equal(canCloseNoteGaps(notes), true);
  const result = close(notes, notes);
  assert.equal(result.changed, 9);
  assert.equal(result.blocked, 0);
  const targets = [0, 1.5 * PPQ, 3 * PPQ, 4.5 * PPQ];
  assert.deepEqual(result.notes.map(note => note.start), targets.flatMap(tick => [tick, tick, tick]));
  result.notes.forEach((note, i) => {
    assert.deepEqual({ ...note, start: original[i].start }, original[i]);
  });
  assert.deepEqual(notes, original, 'source notes must not be mutated');
  assert.equal(canCloseNoteGaps(result.notes), false);
  assert.equal(close(result.notes, result.notes).changed, 0, 'already adjacent is an undo-free no-op');
});

test('keeps the first selected chord anchored, and never modifies unrelated notes', () => {
  const unrelated = makeNote(40, 0, PPQ);
  const a = chord([60, 64], 2 * PPQ);
  const b = chord([65, 69], 7 * PPQ);
  const original = [unrelated, ...a, ...b];
  const result = close(original, [...a, ...b]);
  assert.equal(result.notes[0], unrelated);
  assert.deepEqual(result.notes.slice(1).map(n => n.start), [2 * PPQ, 2 * PPQ, 3.25 * PPQ, 3.25 * PPQ]);
  assert.equal(result.notes[1], a[0]);
});

test('rejects the entire change when a shifted chord would overlap an unselected note on its lane', () => {
  const a = chord([60, 64], 0);
  const b = chord([67, 71], 4 * PPQ);
  const protectedNote = makeNote(67, 2 * PPQ, 3 * PPQ);
  const original = [...a, protectedNote, ...b];
  const snapshot = structuredClone(original);
  assert.throws(() => close(original, [...a, ...b]), /overlap an unselected note/);
  assert.deepEqual(original, snapshot);
  const safe = close([...a, makeNote(43, 2 * PPQ, 3 * PPQ), ...b], [...a, ...b]);
  assert.equal(safe.changed, 2, 'unrelated notes on other pitches should not block');
});

test('simultaneous notes on a string remain a chord, and a string conflict blocks the move', () => {
  const guitar = { ...gm(24, 'Guitar'), layout: 'tablature', tuning: [40, 45, 50, 55, 59, 64] };
  const a = [makeNote(40, 0, PPQ), makeNote(50, 0, 2 * PPQ)].map((note, i) => ({ ...note, fingering: { string: i } }));
  const b = [makeNote(42, 4 * PPQ, PPQ), makeNote(52, 4 * PPQ, PPQ)].map((note, i) => ({ ...note, fingering: { string: i } }));
  const interfering = { ...makeNote(44, 2 * PPQ, PPQ), fingering: { string: 0 } };
  assert.throws(() => close([...a, interfering, ...b], [...a, ...b], guitar), /overlap an unselected note/);
  const result = close([...a, ...b], [...a, ...b], guitar);
  assert.deepEqual(result.notes.slice(2).map(n => n.start), [2 * PPQ, 2 * PPQ]);
});

test('preserves overlapped selected passages and moves only actual positive gaps', () => {
  const notes = [makeNote(60, 0, 4 * PPQ), makeNote(65, 2 * PPQ, PPQ), makeNote(67, 8 * PPQ, PPQ)];
  const result = close(notes, notes);
  assert.equal(result.notes[1], notes[1]);
  assert.equal(result.notes[2].start, 4 * PPQ);
  assert.equal(result.changed, 1);
  assert.equal(close(notes, notes.slice(0, 1)).changed, 0);
  assert.equal(canCloseNoteGaps([notes[0], notes[1]]), false);
});

test('pitch, durations and velocities are not quantized when closing off-grid groups', () => {
  const a = makeNote(60, 47, 343, 92);
  const b = makeNote(62, 794, 117, 41);
  const c = makeNote(64, 1900, 101, 100);
  const result = close([a, b, c], [a, b, c]);
  assert.deepEqual(result.notes.map(n => [n.start, n.duration, n.velocity, n.key]), [
    [47, 343, 92, 60], [390, 117, 41, 62], [507, 101, 100, 64]
  ]);
});
