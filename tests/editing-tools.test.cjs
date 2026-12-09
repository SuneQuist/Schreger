const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { gm, makeNote, makeTrack, createProject, PPQ } = require(path.join(build, 'core/project.js'));
const { adjustNotes, canTransposeOctave } = require(path.join(build, 'core/composition.js'));
const { reorderTrack, moveTrack, trackDropIndex, TRACK_REORDER_TYPE } = require(path.join(build, 'core/track-order.js'));
const { TRACK_DRAG_TYPE } = require(path.join(build, 'core/arrangement.js'));
const { TempoMap } = require(path.join(build, 'core/tempo.js'));

const piano = gm(0, 'Piano');
const drums = gm(0, 'Drums', true);
const clock = new TempoMap(createProject());

function transpose(notes, selected, semitones, instrument = piano) {
  return adjustNotes(notes, new Set(selected.map(note => note.id)), instrument,
    { kind: 'transpose', semitones }, clock, 32 * PPQ);
}

test('octave moves preserve every selected interval, ID, timing and velocity', () => {
  const selected = [60, 64, 67].map((key, index) => ({
    ...makeNote(key, 123, 1733, 70 + index * 10),
    notation: { voice: 2, articulation: 'tenuto' }
  }));
  const untouched = makeNote(50, 0, PPQ);
  const notes = [untouched, ...selected];
  const snapshot = structuredClone(notes);
  const result = transpose(notes, selected, 12);

  assert.equal(result.changed, 3);
  assert.equal(result.blocked, 0);
  assert.equal(result.notes[0], untouched);
  assert.deepEqual(result.notes.slice(1).map(note => note.key), [72, 76, 79]);

  for (let index = 0; index < selected.length; index++) {
    const note = result.notes[index + 1];
    assert.deepEqual({ ...note, key: note.key - 12 }, selected[index]);
  }

  assert.deepEqual(notes, snapshot);
  assert.deepEqual(transpose(result.notes, result.notes.slice(1), -12).notes, snapshot);
});

test('octave bounds reject the entire selection instead of clamping its outer note', () => {
  const notes = [makeNote(60, 0, PPQ), makeNote(116, 0, PPQ)];
  const snapshot = structuredClone(notes);

  assert.throws(() => transpose(notes, notes, 12), /whole selection.*0–127/);
  assert.deepEqual(notes, snapshot);
  assert.equal(canTransposeOctave(notes, piano, 12), false);

  const highest = makeNote(115, 43, 1);
  const lowest = makeNote(12, 57, 2);
  assert.equal(transpose([highest], [highest], 12).notes[0].key, 127);
  assert.equal(transpose([lowest], [lowest], -12).notes[0].key, 0);
  assert.equal(transpose([highest], [highest], 12).notes[0].duration, 1);
  assert.equal(canTransposeOctave([makeNote(11, 0, PPQ)], piano, -12), false);
});

test('percussion and invalid octave requests cannot silently select different sounds', () => {
  const note = makeNote(36, 0, PPQ);
  assert.equal(canTransposeOctave([note], drums, 12), false);
  assert.throws(() => transpose([note], [note], 12, drums), /percussion/);
  assert.throws(() => transpose([note], [note], 7), /one octave/);
  assert.equal(canTransposeOctave([], piano, 12), false);
  assert.deepEqual(transpose([note], [], 12), { notes: [note], changed: 0, blocked: 0 });
});

test('an occupied octave destination rejects the group without touching unselected notes', () => {
  const chord = [60, 64, 67].map(key => makeNote(key, 0, PPQ));
  const protectedNote = makeNote(72, PPQ / 2, PPQ);
  const notes = [...chord, protectedNote];
  const snapshot = structuredClone(notes);

  assert.throws(() => transpose(notes, chord, 12), /overlap another note/);
  assert.deepEqual(notes, snapshot);

  const touching = { ...protectedNote, start: PPQ };
  const result = transpose([...chord, touching], chord, 12);
  assert.equal(result.changed, 3);
  assert.equal(result.notes.at(-1), touching);
  assert.equal(result.notes[0].duration, PPQ);
});

test('selected overlapping imported unisons are preserved when transposed together', () => {
  const notes = [makeNote(60, 0, 2 * PPQ), makeNote(60, PPQ, 2 * PPQ)];
  const result = transpose(notes, notes, 12);
  assert.equal(result.changed, 2);
  assert.deepEqual(result.notes.map(note => [note.key, note.start, note.duration]), [
    [72, 0, 2 * PPQ], [72, PPQ, 2 * PPQ]
  ]);
});

test('octave changes retain enharmonic spelling and other notation metadata', () => {
  const notes = [
    { ...makeNote(59, 0, PPQ), notation: { spelling: 'cb/4', voice: 2, articulation: 'staccato' } },
    { ...makeNote(60, PPQ, PPQ), notation: { spelling: 'b#/3' } },
    { ...makeNote(60, 2 * PPQ, PPQ), notation: { spelling: 'd/4', voice: 3 } }
  ];
  const result = transpose(notes, notes, 12);
  assert.deepEqual(result.notes.map(note => note.notation), [
    { spelling: 'cb/5', voice: 2, articulation: 'staccato' },
    { spelling: 'b#/4' },
    { voice: 3 }
  ]);
  assert.equal(notes[0].notation.spelling, 'cb/4');
});

test('string assignments survive only while valid at the new octave', () => {
  const guitar = { ...gm(24, 'Guitar'), layout: 'tablature' };
  const notes = [
    { ...makeNote(64, 0, PPQ), fingering: { string: 0 } },
    { ...makeNote(83, PPQ, PPQ), fingering: { string: 0 } }
  ];
  const result = transpose(notes, notes, 12, guitar);
  assert.deepEqual(result.notes[0].fingering, { string: 0 });
  assert.equal(result.notes[1].fingering, undefined);
  assert.deepEqual(result.notes.map(note => note.key), [76, 95]);
  assert.deepEqual(notes[1].fingering, { string: 0 });
});

test('reordering preserves track identities and every nested musical setting', () => {
  const tracks = [0, 24, 40, 33].map(program => makeTrack(gm(program, `Track ${program}`)));
  tracks[0].notes = [makeNote(60, 0, PPQ)];
  tracks[0].automation = [{ parameter: 'volume', tick: 0, value: 40, curve: 'step' }];
  tracks[0].muted = true;
  tracks[2].solo = true;
  const snapshot = structuredClone(tracks);
  const result = reorderTrack(Object.freeze(tracks), tracks[0].id, 3);

  assert.deepEqual(result.map(track => track.id), [tracks[1].id, tracks[2].id, tracks[3].id, tracks[0].id]);
  assert.equal(result[3], tracks[0]);
  assert.equal(result[3].notes, tracks[0].notes);
  assert.equal(result[3].sound, tracks[0].sound);
  assert.deepEqual(tracks, snapshot);
  assert.deepEqual(reorderTrack(result, tracks[0].id, 0), tracks);
});

test('reorder no-ops keep the same array so history does not gain empty edits', () => {
  const tracks = [0, 24, 40].map(program => makeTrack(gm(program, 'Instrument')));
  assert.equal(reorderTrack(tracks, tracks[1].id, 1), tracks);
  assert.equal(moveTrack(tracks, tracks[0].id, -1), tracks);
  assert.equal(moveTrack(tracks, tracks[2].id, 1), tracks);
  assert.equal(reorderTrack(tracks, 'missing', 0), tracks);
  assert.equal(reorderTrack(tracks, tracks[0].id, NaN), tracks);
  assert.equal(reorderTrack(tracks, tracks[0].id, 0.5), tracks);
  assert.equal(moveTrack(tracks, 'missing', 1), tracks);
  assert.equal(moveTrack(tracks, tracks[1].id, -1)[0], tracks[1]);
  assert.equal(moveTrack(tracks, tracks[1].id, 1)[2], tracks[1]);
});

test('drop insertion positions work in either direction and on either half of a row', () => {
  const tracks = [0, 24, 40, 33].map(program => makeTrack(gm(program, 'Instrument')));

  for (let source = 0; source < tracks.length; source++) {
    for (let target = 0; target < tracks.length; target++) {
      for (const edge of ['before', 'after']) {
        const index = trackDropIndex(tracks, tracks[source].id, tracks[target].id, edge);
        const result = reorderTrack(tracks, tracks[source].id, index);
        const destination = target + Number(edge === 'after');
        const expected = [...tracks];
        expected.splice(destination, 0, tracks[source]);
        expected.splice(source + Number(source >= destination), 1);
        assert.deepEqual(result, expected, `source ${source}, target ${target}, ${edge}`);
      }
    }
  }

  assert.equal(trackDropIndex(tracks, 'missing', tracks[0].id, 'before'), null);
  assert.equal(trackDropIndex(tracks, tracks[0].id, 'missing', 'after'), null);
  assert.notEqual(TRACK_REORDER_TYPE, TRACK_DRAG_TYPE);
});
