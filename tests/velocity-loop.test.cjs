const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { makeNote, createProject, makeTrack, gm, PPQ, parseProject } = require(path.join(build, 'core/project.js'));
const { adjustNotes, moveSelectedNotes, resizeSelectedNotes } = require(path.join(build, 'core/composition.js'));
const { buildPlan } = require(path.join(build, 'audio/plan.js'));
const { exportMidi } = require(path.join(build, 'export/midi.js'));
const { sourceLoopRegions, sourceLoopToArrangement } = require(path.join(build, 'core/source-navigation.js'));
const { dragTickDelta, enteredVelocity, selectionVelocity, velocityEdits } = require(path.join(build, 'ui/note-gesture.js'));
const read = file => readFileSync(path.join(root, file), 'utf8');

test('velocity changes affect selected notes only, including zero and mixed selections', () => {
  const notes = [makeNote(60, 0, PPQ, 100), makeNote(64, 0, PPQ, 70), makeNote(67, 0, PPQ, 110)];
  const first = new Set([notes[0].id]);
  assert.equal(selectionVelocity(notes, [...first]), 100);
  assert.equal(selectionVelocity(notes, [notes[0].id, notes[1].id]), null);
  assert.equal(enteredVelocity('0'), 0);
  assert.equal(enteredVelocity(''), null);
  assert.equal(enteredVelocity('unrelated'), null);
  assert.equal(enteredVelocity('127'), 127);
  assert.equal(enteredVelocity('200'), 127);

  const result = adjustNotes(notes, first, gm(0, 'Piano'), { kind: 'set-velocity', value: 0 },
    { bpm: 120, millisecondsAt: tick => tick }, 4 * PPQ);
  assert.equal(result.changed, 1);
  assert.deepEqual(result.notes.map(note => note.velocity), [0, 70, 110]);
  assert.equal(result.notes[1], notes[1]);
  assert.equal(result.notes[2], notes[2]);
  assert.equal(notes[0].velocity, 100);
  assert.equal(selectionVelocity(result.notes, [...first]), 0);
  assert.equal(adjustNotes(result.notes, first, gm(0, 'Piano'), { kind: 'set-velocity', value: 0 },
    { bpm: 120, millisecondsAt: tick => tick }, 4 * PPQ).changed, 0);
});

test('silent notes survive native save but never produce audio or MIDI note-on events', () => {
  const project = createProject();
  project.bars = 2;
  const zero = makeNote(60, 0, 2 * PPQ, 0);
  const audible = makeNote(60, PPQ, PPQ, 84);
  const quiet = makeNote(64, PPQ, PPQ, 2);
  project.tracks[0].notes = [zero, audible, quiet];
  const parsed = parseProject(JSON.stringify(project));
  assert.equal(parsed.tracks[0].notes[0].velocity, 0);
  assert.equal(parsed.tracks[0].notes[1].velocity, 84);
  const plan = buildPlan(parsed);
  const attack = plan.events.filter(event => event.on);
  assert.deepEqual(attack.map(event => [event.key, event.velocity]), [[60, 84], [64, 2]]);
  assert.ok(!plan.events.some(event => event.key === 60 && event.on && event.time === 0));
  assert.equal(plan.lanes.length, 1, 'a zero note must not reserve an overlap channel');

  const midi = exportMidi(parsed);
  const bytes = [...midi];
  const triples = bytes.slice(0, -2).map((_, index) => bytes.slice(index, index + 3));
  assert.ok(triples.some(chunk => (chunk[0] & 0xf0) === 0x90 && chunk[1] === 60 && chunk[2] === 84));
  assert.ok(!triples.some(chunk => (chunk[0] & 0xf0) === 0x90 && chunk[1] === 60 && chunk[2] === 0));
});

test('Shift-drag bypasses the grid for moves and resizing; ordinary dragging remains snapped', () => {
  assert.equal(dragTickDelta(100, 226, PPQ / 4, false), PPQ / 4);
  assert.equal(dragTickDelta(100, 226, PPQ / 4, true), 126);
  assert.equal(dragTickDelta(100, 94.6, PPQ / 4, true), -5);
  const piano = gm(0, 'Piano');
  const note = makeNote(60, PPQ, PPQ);
  const edited = resizeSelectedNotes([note], 'end', dragTickDelta(100, 226, PPQ / 4, true),
    1, 4 * PPQ, piano);
  assert.equal(edited[0].duration, PPQ + 126);
  assert.equal(edited[0].start, PPQ);
  const shortened = resizeSelectedNotes([note], 'end', -PPQ + 7, 1, 4 * PPQ, piano);
  assert.equal(shortened[0].duration, 7);
  const normal = resizeSelectedNotes([note], 'end', -PPQ + 7, PPQ / 4, 4 * PPQ, piano);
  assert.equal(normal[0].duration, PPQ / 4);
  const selected = [note, makeNote(64, 2 * PPQ, PPQ)];
  const rows = require(path.join(build, 'core/instruments.js')).rowsFor(piano, selected);
  const shifted = moveSelectedNotes(selected, rows, 126, 0, 4 * PPQ);
  assert.deepEqual(shifted.map(note => note.start), [PPQ + 126, PPQ * 2 + 126]);
});

test('editor loop marker projects only placed source windows, including repeated sections', () => {
  const track = makeTrack(gm(0, 'Piano'));
  const end = 16 * PPQ;
  assert.deepEqual(sourceLoopRegions(track, 2 * PPQ, 7 * PPQ, end),
    [{ start: 2 * PPQ, end: 7 * PPQ }]);
  track.sections = [
    { id: 'a', name: 'Intro', start: 0, duration: 2 * PPQ, sourceStart: 0 },
    { id: 'b', name: 'Repeat', start: 4 * PPQ, duration: 2 * PPQ, sourceStart: 0 },
    { id: 'c', name: 'Bridge', start: 9 * PPQ, duration: 3 * PPQ, sourceStart: 4 * PPQ }
  ];
  assert.deepEqual(sourceLoopRegions(track, 3 * PPQ, 10 * PPQ, end), [
    { start: 0, end: 2 * PPQ }, { start: 4 * PPQ, end: 5 * PPQ }
  ]);
  assert.deepEqual(sourceLoopRegions(track, PPQ / 2, 5 * PPQ, end), [
    { start: 0, end: 2 * PPQ }
  ]);
  assert.deepEqual(sourceLoopRegions(track, 12 * PPQ, 14 * PPQ, end), []);
  assert.deepEqual(sourceLoopToArrangement(track, 0, 2 * PPQ, end, { preferredSectionId: 'b' }),
    { start: 4 * PPQ, end: 6 * PPQ, sectionId: 'b' });
  assert.equal(sourceLoopToArrangement(track, 2 * PPQ, 4 * PPQ, end), null,
    'unplaced source ranges must not silently loop unrelated arrangement beats');
  assert.deepEqual(sourceLoopToArrangement(makeTrack(gm(0, 'Piano')), PPQ, 2 * PPQ, end),
    { start: PPQ, end: 2 * PPQ, sectionId: null });
});

test('app exposes loop toggle in both workspaces and mobile, but shades ruler only', () => {
  const app = read('src/App.svelte');
  const grid = read('src/editors/GridEditor.svelte');
  const score = read('src/editors/score/ScoreEditor.svelte');
  const arrangement = read('src/components/ArrangementEditor.svelte');
  assert.match(app, /function toggleLoop\(\)[\s\S]*?if \(resume\) pause\(\);[\s\S]*?loop = !loop;[\s\S]*?if \(resume\) void play\(\);/);
  assert.ok(app.includes('class="loop-toggle"'));
  assert.ok(app.includes('class="mobile-icon mobile-loop"'));
  assert.ok(app.includes('loopRegions={editorLoopRegions} onLoop={setSourceLoopRegion}'));
  assert.ok(app.includes('loop,\n        metronome: !compact && metronome'));
  assert.ok(arrangement.includes('allowLoop={true}'));
  assert.ok(grid.includes('aria-label="Bar ruler. Click to seek; drag to choose a loop region."'));
  const rulerIndex = grid.indexOf('<div class="grid-ruler">');
  const notePaneIndex = grid.indexOf('<div\n      class="grid-notes"');
  assert.ok(rulerIndex >= 0);
  assert.ok(grid.indexOf('fill="var(--loop-fill)"', rulerIndex) > rulerIndex);
  assert.ok(notePaneIndex < 0 || grid.indexOf('fill="var(--loop-fill)"', rulerIndex) < notePaneIndex,
    'loop background must not tint the note lanes');
  assert.ok(grid.includes('shiftSelecting: shiftDrag'));
  assert.ok(grid.includes('dragTickDelta(activeGesture.pointerTick, pointerTick, step, event.shiftKey)'));
  const control = read('src/components/SelectionVelocity.svelte');
  for (const editor of [grid, score, app])
    assert.ok(editor.includes('<SelectionVelocity '));
  assert.ok(control.includes('selectionVelocity(notes, selection)'));
  assert.ok(control.includes('disabled={disabled || !selection.length}'));
  assert.ok(grid.includes('onEditSelection(edited)'));
  assert.ok(control.includes('onEditSelection(changes)'));
});


test('a velocity edit followed by a single click reads the new selection, including equal starting values', () => {
  const { resolveSelectedNoteEdits } = require(path.join(build, 'core/composition.js'));
  const a = makeNote(60, 0, PPQ);
  const b = makeNote(64, PPQ, PPQ);
  const notes = [a, b];
  const updated = resolveSelectedNoteEdits(notes, velocityEdits(notes, [a.id], 37), gm(0, 'Piano'));
  assert.equal(selectionVelocity(updated, [b.id]), 100);
  assert.equal(selectionVelocity(updated, [a.id]), 37);
  assert.equal(selectionVelocity(updated, []), 0);
  assert.equal(selectionVelocity(updated, ['deleted']), 0);
  assert.deepEqual(velocityEdits(updated, [], 90), []);
  assert.deepEqual(velocityEdits(updated, [a.id], 37), []);
  assert.equal(updated[1], b);
  assert.equal(a.velocity, 100, 'the undo snapshot is intact');
});

test('selection zero, silent notes, mixed chords and fresh notes stay independent', () => {
  const chord = [makeNote(60, 0, PPQ, 0), makeNote(64, 0, PPQ, 55), makeNote(67, 0, PPQ, 99)];
  const ids = chord.slice(0, 2).map(n => n.id);
  assert.equal(selectionVelocity(chord, ids), null);
  const delta = velocityEdits(chord, ids, 0);
  assert.deepEqual(delta, [{ ...chord[1], velocity: 0 }]);
  assert.equal(selectionVelocity([chord[0], ...delta], ids), 0);
  assert.equal(selectionVelocity([], []), 0);
  assert.equal(makeNote(72, PPQ, PPQ).velocity, 100);
});
