const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = name => require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'), name + '.js'));
const { createProject, makeNote, parseProject, duplicateTrack, gm, PPQ } = load('core/project');
const { ARTICULATIONS, DEFAULT_ARTICULATION } = load('core/articulation');
const { rowsFor } = load('core/instruments');
const { adjustNotes, moveSelectedNotes, capturePattern, insertPattern, splitSelectedNotes, resolveSelectedNoteEdits } = load('core/composition');
const { createBackup, restoreBackup } = load('core/recovery');
const { renderTrackSections } = load('core/arrangement-render');
const { makeAudioTrack } = load('core/audio-clips');
const { audioProjectBlob, unpackAudio } = load('storage/audio-project');
const { exportMidi } = load('export/midi');
const { exportMusicXml } = load('export/musicxml');
const { parseMidi } = load('core/import/midi');
const { parseMusicXml } = load('core/import/musicxml');
const { importParts } = load('core/import/placement');
global.DOMParser = require('@xmldom/xmldom').DOMParser;

function fixture() {
  const song = createProject();
  const track = song.tracks[0];
  track.instrument = gm(33, 'Electric bass');
  track.articulation = { ...DEFAULT_ARTICULATION, blend: 100, damping: 0, contact: 27 };
  track.notes = ARTICULATIONS.map(({ id }, i) => ({
    ...makeNote(43, i * PPQ / 6, PPQ / 6, i + 83),
    articulation: id,
    fingering: { string: i % 4 }
  }));
  track.notes[1].notation = { articulation: 'accent' };
  return song;
}

const reopen = project => parseProject(JSON.stringify(project));

test('old projects stay unmarked even when notation contains a technique-like label', () => {
  const song = createProject();
  song.tracks[0].notes.push({ ...makeNote(43, 0, PPQ), notation: { articulation: 'slap' } });
  for (const version of [1, 2]) {
    const track = reopen({ ...song, version }).tracks[0];
    assert.ok(!Object.hasOwn(track, 'articulation'));
    assert.ok(!Object.hasOwn(track.notes[0], 'articulation'));
    assert.equal(track.notes[0].notation.articulation, 'slap');
  }
});

test('native projects, recovery and portable audio projects retain all gestures, tuplets and bypass', async () => {
  const song = fixture();
  const track = song.tracks[0];
  assert.equal(new Set(track.notes.map(n => n.articulation)).size, 11);
  track.articulation.enabled = false;
  song.patterns = [capturePattern(track.notes, 'Techniques', track.instrument)];
  assert.deepEqual(reopen(song), song);
  assert.deepEqual(restoreBackup(createBackup(song)), song);
  song.audioTracks = [makeAudioTrack({
    buffer: { duration: 1, length: 44100, numberOfChannels: 1 }, blob: new Blob(['fixture'])
  }, 'Test', 0)];
  const { project } = await unpackAudio(audioProjectBlob(song));
  assert.deepEqual(project.tracks, song.tracks);
  assert.deepEqual(project.patterns, song.patterns);
});

test('per-note editing, duplication, split, pattern paste and repeated sections preserve technique', () => {
  const track = fixture().tracks[0];
  const note = { ...track.notes[1], start: 0, duration: PPQ };
  track.notes = resolveSelectedNoteEdits([note], [{ ...note, articulation: 'pop' }], track.instrument);
  assert.equal(note.articulation, 'finger');
  assert.equal(track.notes[0].notation.articulation, 'accent');
  const copy = duplicateTrack(track);
  copy.articulation.blend = 0;
  assert.equal(track.articulation.blend, 100);
  assert.notEqual(copy.notes[0].id, note.id);
  const split = splitSelectedNotes(copy.notes, new Set([copy.notes[0].id]), PPQ / 2);
  const pattern = capturePattern(split, 'Split', track.instrument);
  const pasted = insertPattern(pattern, PPQ, 4 * PPQ, track.instrument);
  assert.deepEqual(pasted.map(n => [n.articulation, n.fingering.string]), [['pop', 1], ['pop', 1]]);
  track.sections = [0, 2 * PPQ].map(start => ({
    id: 's' + start, name: 'Window', start, sourceStart: PPQ / 4, duration: PPQ / 2
  }));
  const runs = renderTrackSections(track);
  assert.deepEqual(runs[0].track.articulation, track.articulation);
  assert.deepEqual(runs.flatMap(r => r.track.notes.map(n => [n.start, n.duration, n.articulation])),
    [[0, PPQ / 2, 'pop'], [PPQ * 2, PPQ / 2, 'pop']]);
});

test('a custom bank keeps valid bass string choices during paste, pitch drag and octave edits', () => {
  const patch = { ...gm(0, 'Unspecified'), bankId: 'b'.repeat(64) };
  const rows = rowsFor(patch, []);
  const note = { ...makeNote(34, 0, PPQ), articulation: 'pop', fingering: { string: 2 } };
  const pattern = capturePattern([note], 'Pop', patch);
  const [copy] = insertPattern(pattern, 0, PPQ, patch);
  assert.deepEqual(copy.fingering, note.fingering);
  assert.deepEqual(moveSelectedNotes([copy], rows, 0, 1, PPQ, patch)[0].fingering, note.fingering);
  assert.equal(moveSelectedNotes([copy], rows, 0, 2, PPQ, patch)[0].fingering, undefined);
  const moved = adjustNotes([copy], new Set([copy.id]), patch, { kind: 'transpose', semitones: 12 }, null, PPQ);
  assert.equal(moved.notes[0].key, 46);
  assert.deepEqual(moved.notes[0].fingering, note.fingering);
  const [retuned] = insertPattern(pattern, 0, PPQ, { ...patch, tuning: [50, 45, 40, 35] });
  assert.equal(retuned.fingering, undefined);
  assert.equal(retuned.articulation, 'pop');
});

test('opt-in MIDI and MusicXML round-trip techniques while ordinary score data stays standard', () => {
  const song = fixture();
  const unmarked = structuredClone(song);
  delete unmarked.tracks[0].articulation;
  for (const n of unmarked.tracks[0].notes) delete n.articulation;
  for (const [write, read] of [[exportMidi, parseMidi], [exportMusicXml, parseMusicXml]]) {
    assert.deepEqual(write(song), write(unmarked));
    assert.deepEqual(read(write(song, true)).embeddedProject, song);
  }
  const assignment = { instrument: gm(1, 'Piano'), part: {
    name: 'Piano', percussion: false, duration: PPQ, notes: [makeNote(60, 0, PPQ)]
  }};
  assert.deepEqual(importParts(song, [assignment], 0).project.tracks[0], song.tracks[0]);
});

test('project validation rejects unknown note techniques, invalid controls and invalid pattern data', () => {
  for (const invalid of ['SLAP', 'pluck', 'constructor', null, 2, {}, ['tap']]) {
    const song = fixture();
    song.tracks[0].notes[0].articulation = invalid;
    assert.throws(() => reopen(song), /articulation/);
  }
  for (const control of Object.keys(DEFAULT_ARTICULATION)) {
    const values = control === 'enabled' ? [0, null, 'false'] : [-1, 101, 2.5, '5', null];
    for (const invalid of values) {
      const song = fixture();
      song.tracks[0].articulation[control] = invalid;
      assert.throws(() => reopen(song));
    }
  }
  const song = fixture();
  song.patterns = [capturePattern(song.tracks[0].notes, 'Pattern', song.tracks[0].instrument)];
  song.patterns[0].notes[1].articulation = 'bogus';
  assert.throws(() => reopen(song), /articulation/);
});
