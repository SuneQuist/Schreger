const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { PPQ, gm, makeNote, createProject, parseProject } = require(path.join(build, 'core/project.js'));
const {
  MIN_TRIMMED_NOTE_TICKS, resizeSelectedNotes, resolveSelectedNoteEdits,
  placeCopies, resolveNoteEdits
} = require(path.join(build, 'core/composition.js'));
const { noteGrips, noteHitRegion, findNoteHit } = require(path.join(build, 'core/note-geometry.js'));
const { reconcileSections } = require(path.join(build, 'core/arrangement.js'));
const { fitArrangement } = require(path.join(build, 'core/duration.js'));
const { buildPlan } = require(path.join(build, 'audio/plan.js'));

const piano = gm(0, 'Grand Piano');
const snap = PPQ / 4;
const end = 8 * PPQ;

function resize(notes, edge, delta, instrument = piano) {
  return resizeSelectedNotes(notes, edge, delta, snap, end, instrument);
}

function byId(notes, id) {
  return notes.find(note => note.id === id);
}

test('left edge grows or shrinks a note while preserving its end, identity and metadata', () => {
  const original = { ...makeNote(60, PPQ, PPQ), notation: { spelling: 'C4' } };
  const expanded = resize([original], 'start', -snap)[0];
  const shortened = resize([original], 'start', snap)[0];

  assert.deepEqual(expanded, { ...original, start: PPQ - snap, duration: PPQ + snap });
  assert.deepEqual(shortened, { ...original, start: PPQ + snap, duration: PPQ - snap });
  assert.equal(expanded.start + expanded.duration, original.start + original.duration);
  assert.equal(shortened.start + shortened.duration, original.start + original.duration);
});

test('right edge grows or shrinks a note while preserving its start', () => {
  const original = makeNote(60, PPQ, PPQ);

  assert.deepEqual(resize([original], 'end', snap), [{ ...original, duration: PPQ + snap }]);
  assert.deepEqual(resize([original], 'end', -snap), [{ ...original, duration: PPQ - snap }]);
});

test('resize is bounded by the editor and never crosses the opposite edge', () => {
  const first = makeNote(60, snap, PPQ);
  const last = makeNote(64, end - PPQ - snap, PPQ);

  assert.equal(resize([first], 'start', -end)[0].start, 0);
  assert.equal(resize([first], 'start', end)[0].duration, snap);
  assert.equal(resize([last], 'end', end)[0].start + resize([last], 'end', end)[0].duration, end);
  assert.equal(resize([last], 'end', -end)[0].duration, snap);
});

test('imported short and off-grid notes remain unchanged without a resize displacement', () => {
  const short = makeNote(60, 137, 60);

  assert.equal(resize([short], 'start', 0)[0], short);
  assert.equal(resize([short], 'end', -snap)[0], short);
  assert.equal(resize([short], 'end', snap)[0].duration, 60 + snap);
  assert.equal(resize([short], 'end', snap)[0].start, 137);
});

test('group resize applies the same delta to every selected note', () => {
  const notes = [makeNote(60, PPQ, PPQ), makeNote(64, PPQ * 2, PPQ * 2)];

  assert.deepEqual(resize(notes, 'start', -snap), notes.map(note => ({
    ...note, start: note.start - snap, duration: note.duration + snap
  })));
  assert.deepEqual(resize(notes, 'end', snap), notes.map(note => ({
    ...note, duration: note.duration + snap
  })));
});

test('same-pitch selected notes do not overwrite each other during group expansion', () => {
  const first = makeNote(60, PPQ, PPQ);
  const second = makeNote(60, 2 * PPQ + snap, PPQ);
  const notes = [second, first];
  const forward = resize(notes, 'end', PPQ);
  const backward = resize(notes, 'start', -PPQ);

  assert.deepEqual(forward.map(note => note.duration), [PPQ + snap, PPQ + snap]);
  assert.deepEqual(backward.map(note => note.start), [second.start - snap, first.start - snap]);
  assert.equal(byId(forward, first.id).start + byId(forward, first.id).duration, second.start);
});

test('chords can expand together without same-lane restrictions', () => {
  const notes = [makeNote(60, PPQ, PPQ), makeNote(64, PPQ, PPQ)];

  assert.deepEqual(resize(notes, 'end', PPQ).map(note => note.duration), [2 * PPQ, 2 * PPQ]);
});

test('right-edge extension shifts a following note start and trims its covered portion', () => {
  const selected = makeNote(60, 0, PPQ);
  const neighbour = makeNote(60, PPQ, PPQ);
  const otherPitch = makeNote(64, PPQ, PPQ);
  const edited = resize([selected], 'end', snap);
  const result = resolveSelectedNoteEdits([selected, neighbour, otherPitch], edited, piano);

  assert.deepEqual(byId(result, selected.id), edited[0]);
  assert.deepEqual(byId(result, neighbour.id), { ...neighbour, start: PPQ + snap, duration: PPQ - snap });
  assert.equal(byId(result, otherPitch.id), otherPitch);
});

test('left-edge extension trims the end of the preceding note', () => {
  const neighbour = makeNote(60, 0, PPQ);
  const selected = makeNote(60, PPQ, PPQ);
  const edited = resize([selected], 'start', -snap);
  const result = resolveSelectedNoteEdits([neighbour, selected], edited, piano);

  assert.deepEqual(byId(result, neighbour.id), { ...neighbour, duration: PPQ - snap });
  assert.deepEqual(byId(result, selected.id), edited[0]);
});

test('selected moves fully overwrite covered notes without changing different pitches', () => {
  const selected = makeNote(60, 0, PPQ);
  const covered = makeNote(60, PPQ, PPQ);
  const chord = makeNote(64, PPQ, PPQ);
  const moved = { ...selected, start: PPQ };

  assert.deepEqual(resolveSelectedNoteEdits([selected, covered, chord], [moved], piano), [moved, chord]);
});

test('new tiny collision fragments are discarded, but untouched short notes survive', () => {
  const selected = makeNote(60, 0, PPQ);
  const neighbour = makeNote(60, PPQ, snap);
  const tiny = makeNote(61, PPQ, 1);
  const previous = [selected, neighbour, tiny];
  const duration = PPQ + snap - MIN_TRIMMED_NOTE_TICKS;
  const atThreshold = resolveSelectedNoteEdits(previous, [{ ...selected, duration }], piano);
  const belowThreshold = resolveSelectedNoteEdits(previous, [{ ...selected, duration: duration + 1 }], piano);

  assert.equal(byId(atThreshold, neighbour.id).duration, MIN_TRIMMED_NOTE_TICKS);
  assert.equal(byId(belowThreshold, neighbour.id), undefined);
  assert.equal(byId(belowThreshold, tiny.id), tiny);
});

test('adjacent notes and untouched legacy overlaps remain unchanged', () => {
  const selected = makeNote(60, 0, PPQ);
  const neighbour = makeNote(60, 2 * PPQ, PPQ);
  const overlapping = makeNote(60, 2 * PPQ + snap, PPQ);
  const edited = { ...selected, duration: 2 * PPQ };

  assert.deepEqual(resolveSelectedNoteEdits([selected, neighbour, overlapping], [edited], piano), [edited, neighbour, overlapping]);
});

test('trimming an enclosing neighbour does not create a second note attack', () => {
  const neighbour = makeNote(60, 0, PPQ * 4);
  const selected = makeNote(60, 5 * PPQ, PPQ);
  const edited = { ...selected, start: PPQ };
  const result = resolveSelectedNoteEdits([neighbour, selected], [edited], piano);

  assert.deepEqual(result, [{ ...neighbour, duration: PPQ }, edited]);
});

test('resizing a selected group protects every selected note and crops only neighbours', () => {
  const first = makeNote(60, 0, PPQ);
  const second = makeNote(64, 0, PPQ);
  const next = makeNote(60, PPQ, PPQ);
  const edited = resize([first, second], 'end', snap);
  const result = resolveSelectedNoteEdits([first, second, next], edited, piano);

  assert.deepEqual(result.slice(0, 2), edited);
  assert.deepEqual(result[2], { ...next, start: PPQ + snap, duration: PPQ - snap });
});

test('guitar notes collide by displayed string even at different pitches', () => {
  const guitar = { ...gm(24, 'Guitar'), layout: 'tablature' };
  const selected = { ...makeNote(64, 0, PPQ), fingering: { string: 0 } };
  const sameString = { ...makeNote(67, PPQ, PPQ), fingering: { string: 0 } };
  const anotherString = { ...makeNote(67, PPQ, PPQ), fingering: { string: 1 } };
  const edited = resize([selected], 'end', snap, guitar);
  const result = resolveSelectedNoteEdits([selected, sameString, anotherString], edited, guitar);

  assert.equal(byId(result, sameString.id).start, PPQ + snap);
  assert.equal(byId(result, anotherString.id), anotherString);
});

test('drum hits only collide on the same drum row', () => {
  const drums = { ...gm(0, 'Drums'), isDrum: true };
  const kick = makeNote(36, 0, PPQ);
  const nextKick = makeNote(36, PPQ, PPQ);
  const snare = makeNote(38, PPQ, PPQ);
  const edited = resize([kick], 'end', PPQ, drums);

  assert.deepEqual(resolveSelectedNoteEdits([kick, nextKick, snare], edited, drums), [edited[0], snare]);
});

test('moving the pointer back restores the original neighbour in the preview', () => {
  const selected = makeNote(60, 0, PPQ);
  const neighbour = makeNote(60, PPQ, PPQ);
  const original = [selected, neighbour];
  const snapshot = structuredClone(original);

  assert.equal(resolveSelectedNoteEdits(original, resize([selected], 'end', PPQ), piano).length, 1);
  assert.deepEqual(resolveSelectedNoteEdits(original, resize([selected], 'end', 0), piano), snapshot);
  assert.deepEqual(original, snapshot);
});

test('velocity and notation edits do not trim unchanged note geometry', () => {
  const selected = makeNote(60, 0, PPQ * 2);
  const neighbour = makeNote(60, PPQ, PPQ);
  const updated = { ...selected, velocity: 50, notation: { spelling: 'C4' } };

  assert.deepEqual(resolveSelectedNoteEdits([selected, neighbour], [updated], piano), [updated, neighbour]);
});

test('paste and ordinary note creation continue to protect existing notes', () => {
  const protectedNote = makeNote(60, PPQ, PPQ);
  const incoming = makeNote(60, 0, 2 * PPQ);
  const pasted = placeCopies([protectedNote], [incoming], piano);
  const created = resolveNoteEdits([protectedNote], [protectedNote, incoming], piano);

  assert.equal(byId(pasted.notes, protectedNote.id), protectedNote);
  assert.equal(byId(pasted.notes, incoming.id).duration, PPQ);
  assert.equal(byId(created, protectedNote.id), protectedNote);
  assert.equal(byId(created, incoming.id).duration, PPQ);
});

test('wide note hit targets provide twelve-pixel grips and a move centre', () => {
  const target = { id: 'note', left: 100, width: 60, selected: false };

  assert.deepEqual(noteGrips(100, 60, false), {
    start: { left: 100, width: 12 }, end: { left: 148, width: 12 }
  });
  assert.equal(noteHitRegion(target, 110), 'start');
  assert.equal(noteHitRegion(target, 130), 'move');
  assert.equal(noteHitRegion(target, 152), 'end');
  assert.equal(noteHitRegion(target, 95), null);
});

test('narrow selected notes gain exterior grips without losing their move centre', () => {
  const target = { id: 'note', left: 100, width: 7.5, selected: true };

  assert.equal(noteHitRegion(target, 93), 'start');
  assert.equal(noteHitRegion(target, 104), 'move');
  assert.equal(noteHitRegion(target, 114), 'end');
  assert.equal(noteHitRegion({ ...target, selected: false }, 93), null);
});

test('visible selected grips take priority over a neighbouring body', () => {
  const selected = { id: 'selected', left: 100, width: 10, selected: true };
  const neighbour = { id: 'neighbour', left: 110, width: 80, selected: false };

  assert.deepEqual(findNoteHit([selected, neighbour], 115), { id: selected.id, region: 'end' });
  assert.deepEqual(findNoteHit([selected, neighbour], 145), { id: neighbour.id, region: 'move' });
  assert.equal(findNoteHit([selected, neighbour], 210), null);
});

test('edited source notes remain valid while an explicitly trimmed placement keeps its length', () => {
  const project = createProject();
  const track = project.tracks[0];
  const selected = makeNote(60, 0, PPQ);
  const next = makeNote(60, PPQ, PPQ);

  track.notes = [selected, next];
  track.sections = [{ id: 'section', name: 'Intro', start: 0, duration: PPQ }];

  const notes = resolveSelectedNoteEdits(track.notes, resize([selected], 'end', PPQ), track.instrument);
  project.tracks = [reconcileSections({ ...track, notes })];

  const fitted = fitArrangement(project);
  const restored = parseProject(JSON.stringify(fitted));

  assert.equal(restored.tracks[0].notes.length, 1);
  assert.equal(restored.tracks[0].notes[0].duration, 2 * PPQ);
  assert.equal(restored.tracks[0].sections[0].duration, PPQ);
  assert.ok(buildPlan(restored).events.length > 0);
});

test('touch resize grips extend further while preserving the note centre', () => {
  const target = { id: 'touch-note', left: 100, width: 30, selected: true };
  const desktop = noteGrips(target.left, target.width, true);
  const touch = noteGrips(target.left, target.width, true, true);

  assert.ok(touch.start.left < desktop.start.left);
  assert.ok(touch.end.width > desktop.end.width);
  assert.equal(noteHitRegion(target, 88, true), 'start');
  assert.equal(noteHitRegion(target, 115, true), 'move');
  assert.equal(noteHitRegion(target, 142, true), 'end');
});

test('larger touch grips keep a central move target at small and wide zoom levels', () => {
  for (const width of [2, 8, 24, 48, 72, 96]) {
    const note = { id: 'touch', left: 100, width, selected: true };
    assert.equal(noteHitRegion(note, 100 + width / 2, true), 'move');
    const grips = noteGrips(100, width, true, true);
    assert.ok(grips.start.width <= width / 3 + 18);
    assert.ok(grips.end.width <= width / 3 + 18);
    if (width < 72) {
      assert.equal(noteHitRegion(note, 84, true), 'start');
      assert.equal(noteHitRegion(note, 100 + width + 16, true), 'end');
    }
  }
});
