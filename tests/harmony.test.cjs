const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { gm, makeNote, createProject, makeTrack, PPQ, parseProject } = require(path.join(build, 'core/project.js'));
const { generateHarmony, generateBeat, harmonyStyles, harmonyOctave, progression, PROGRESSIONS, chordName } = require(path.join(build, 'core/harmony.js'));
const { tuning, rowsFor, rowForNote } = require(path.join(build, 'core/instruments.js'));
const { placeCopies } = require(path.join(build, 'core/composition.js'));
const { fitArrangement } = require(path.join(build, 'core/duration.js'));

const piano = gm(0, 'Grand Piano');
const guitar = gm(24, 'Acoustic Guitar');
const cello = gm(42, 'Cello');
const flute = gm(73, 'Flute');
const bass = gm(33, 'Fingered Bass');
const drums = gm(0, 'Standard Drum Kit', true);

function settings(overrides = {}) {
  return {
    chords: [{ root: 0, quality: 'major' }], octave: 4, style: 'block',
    ticksPerChord: PPQ * 4, step: PPQ / 2, velocity: 100, ...overrides
  };
}

function materialize(generated, start = 0) {
  return generated.map(note => ({
    ...makeNote(note.key, note.start + start, note.duration, note.velocity),
    ...(note.fingering ? { fingering: note.fingering } : {})
  }));
}

test('major and minor progression presets transpose without changing chord qualities', () => {
  assert.deepEqual(progression(0, PROGRESSIONS[0]).map(chordName), ['C', 'G', 'Am', 'F']);
  assert.deepEqual(progression(2, PROGRESSIONS[0]).map(chordName), ['D', 'A', 'Bm', 'G']);
  assert.deepEqual(progression(9, PROGRESSIONS[4]).map(chordName), ['Am', 'F', 'C', 'G']);
});

test('piano generates ordinary simultaneous triads and seventh chords', () => {
  const notes = generateHarmony(piano, settings({
    chords: [{ root: 0, quality: 'major' }, { root: 7, quality: 'dominant7' }]
  }));

  assert.deepEqual(notes.slice(0, 3).map(note => note.key), [60, 64, 67]);
  assert.deepEqual(notes.slice(3).map(note => note.key), [67, 71, 74, 77]);
  assert.ok(notes.slice(0, 3).every(note => note.start === 0));
  assert.ok(notes.slice(3).every(note => note.start === 4 * PPQ));
  assert.ok(notes.every(note => note.duration === 4 * PPQ));
});

test('mallets can use stacked pitches; melodic and bowed layouts default to sequential notes', () => {
  assert.equal(harmonyStyles(gm(11, 'Vibraphone'))[0], 'block');
  assert.deepEqual(harmonyStyles(flute), ['arpeggio', 'root-fifth', 'root']);
  assert.deepEqual(harmonyStyles(cello), ['arpeggio', 'root-fifth', 'root']);
  assert.equal(harmonyStyles(bass)[0], 'root-fifth');
  assert.equal(harmonyStyles(gm(39, 'Synth Bass'))[0], 'root-fifth');
  assert.throws(() => generateHarmony(flute, settings()), /playing style/);
});

test('arpeggio repeats chord tones in order and clips only its last note to the chord boundary', () => {
  const notes = generateHarmony(flute, settings({
    style: 'arpeggio', ticksPerChord: PPQ * 2 + PPQ / 4,
    chords: [{ root: 0, quality: 'major' }, { root: 2, quality: 'minor' }]
  }));

  assert.deepEqual(notes.slice(0, 5).map(note => note.key), [60, 64, 67, 60, 64]);
  assert.equal(notes[4].duration, PPQ / 4);
  assert.equal(notes[5].start, PPQ * 2 + PPQ / 4);
  assert.equal(notes[5].key, 62);
  assert.ok(notes.every((note, index) => !index || note.start >= notes[index - 1].start + notes[index - 1].duration));
});

test('guitar chord assigns distinct strings, required pitch classes and a limited fret span', () => {
  const notes = generateHarmony(guitar, settings({ octave: harmonyOctave(guitar) }));
  const strings = tuning(guitar);
  const frets = notes.map(note => note.key - strings[note.fingering.string]);
  const pressed = frets.filter(fret => fret > 0);

  assert.deepEqual(notes.map(note => note.key % 12).sort((left, right) => left - right), [0, 4, 7]);
  assert.equal(new Set(notes.map(note => note.fingering.string)).size, 3);
  assert.ok(frets.every(fret => fret >= 0 && fret <= 24));
  assert.ok(Math.max(...pressed) - Math.min(...pressed) <= 4);
  const rows = rowsFor({ ...guitar, layout: 'tablature' }, []);
  assert.ok(notes.every(note => rows[rowForNote(rows, note)].string === note.fingering.string));
});

test('bass patterns preserve the chord root and actual fifth, including altered fifths', () => {
  const notes = generateHarmony(bass, settings({
    style: 'root-fifth', octave: harmonyOctave(bass), chords: [{ root: 0, quality: 'diminished' }]
  }));

  assert.deepEqual(notes.slice(0, 4).map(note => note.key % 12), [0, 6, 0, 6]);
  assert.ok(notes.every(note => note.fingering));
});

test('bowed string arpeggio honors custom open string tuning', () => {
  const instrument = { ...cello, tuning: [60, 55, 48, 36] };
  const notes = generateHarmony(instrument, settings({ style: 'arpeggio', octave: 3 }));

  assert.ok(notes.every(note => {
    const fret = note.key - instrument.tuning[note.fingering.string];
    return fret >= 0 && fret <= 24;
  }));
  assert.ok(notes.every((note, index) => !index || note.start >= notes[index - 1].start + notes[index - 1].duration));
});

test('impossible tunings and invalid chord parameters fail without partial output', () => {
  assert.throws(() => generateHarmony({ ...guitar, tuning: [40] }, settings()), /fingering/);
  assert.throws(() => generateHarmony(piano, settings({ octave: 8, chords: [{ root: 12, quality: 'major' }] })), /Invalid chord/);
  assert.throws(() => generateHarmony(piano, settings({ velocity: 0 })), /Invalid/);
  assert.throws(() => generateHarmony(drums, settings()), /playing style/);
});

test('standard drums receive rhythmic kit events instead of pitched chords', () => {
  const notes = generateBeat(drums, 2, [4, 4], false);
  const kicks = notes.filter(note => note.key === 36);
  const snares = notes.filter(note => note.key === 38);

  assert.deepEqual(kicks.map(note => note.start), [0, 2 * PPQ, 4 * PPQ, 6 * PPQ]);
  assert.deepEqual(snares.map(note => note.start), [PPQ, 3 * PPQ, 5 * PPQ, 7 * PPQ]);
  assert.equal(notes.filter(note => note.key === 42).length, 16);
  assert.ok(notes.every(note => note.start + note.duration <= 8 * PPQ));
  assert.throws(() => generateBeat({ ...drums, bankId: 'custom' }, 1, [4, 4], false), /General MIDI/);
});

test('inserting a progression protects existing notes, extends the song and survives save/load', () => {
  const original = makeNote(60, PPQ, PPQ);
  const project = createProject();
  project.bars = 1;
  const track = makeTrack(piano);
  track.notes = [original];
  project.tracks = [track];
  const copies = materialize(generateHarmony(piano, settings()), PPQ);
  const placement = placeCopies(track.notes, copies, track.instrument);

  assert.ok(placement.notes.includes(original));
  assert.equal(original.duration, PPQ);
  assert.ok(placement.inserted.every(note => note.key !== 60 || note.start >= 2 * PPQ));
  track.notes = placement.notes;
  const fitted = fitArrangement(project);
  assert.equal(fitted.bars, 2);
  assert.deepEqual(parseProject(JSON.stringify(fitted)).tracks[0].notes.map(note => note.key), track.notes.map(note => note.key));
});
