const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = name => require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'), name + '.js'));
const { createProject, makeNote, PPQ } = load('core/project');
const { TempoMap } = load('core/tempo');
const { renderTrackSections } = load('core/arrangement-render');
const { bassTuning, stringLayout } = load('audio/string-layout');

const step = PPQ / 6;
function event(key, start, articulation, string) {
  return { ...makeNote(key, start, step, 93), articulation,
    ...(string !== undefined && { fingering: { string } }) };
}
function layout(notes, tuning, changes) {
  const song = createProject();
  song.bpm = 120;
  song.tempoChanges = changes;
  const track = song.tracks[0];
  track.instrument.tuning = tuning;
  return stringLayout(track, notes, new TempoMap(song));
}

test('string tuning is independent of bank program and respects the tab editor and custom tuning', () => {
  const patch = createProject().tracks[0].instrument;
  assert.deepEqual(bassTuning({ ...patch, program: 0 }), [43, 38, 33, 28]);
  assert.deepEqual(bassTuning({ ...patch, bankId: 'other', program: 1 }), [43, 38, 33, 28]);
  assert.deepEqual(bassTuning({ ...patch, layout: 'tablature', program: 25 }), [64, 59, 55, 50, 45, 40]);
  const a = event(43, 0, 'slap', 2);
  const b = event(43, 0, 'pop', 1);
  const table = layout([a, b], [42, 37, 32, 27, 22]);
  assert.deepEqual(table.get(a), { string: 2, open: 32, fret: 11 });
  assert.deepEqual(table.get(b), { string: 1, open: 37, fret: 6 });
});

test('sixteenth-triplet chain can descend below the nearest open string without retiming', () => {
  const a = event(40, 0);
  const b = event(42, step, 'hammer');
  const c = event(36, 2 * step, 'pull');
  const d = event(44, 3 * step, 'slide');
  const notes = [c, a, d, b];
  const saved = structuredClone(notes);
  const table = layout(notes);
  assert.deepEqual(notes, saved);
  for (const [prev, next] of [[a, b], [b, c], [c, d]]) {
    assert.equal(table.get(next).open, 33);
    assert.equal(table.get(next).from, prev);
    assert.equal(table.get(prev).next, next);
  }
});

test('links use elapsed milliseconds over a tempo change and ignore inaudible attacks', () => {
  const a = event(32, 0, 'finger');
  const silent = { ...event(33, step, 'slap'), velocity: 0 };
  const b = event(35, step + 48, 'hammer');
  // At 120 BPM the first 24 ticks take 12.5 ms, then 25 ms at 60 BPM.
  const changes = [{ tick: step + 24, bpm: 60 }];
  const table = layout([a, silent, b], undefined, changes);
  assert.equal(table.get(b).from, a);
  assert.equal(table.get(a).next, b);
  assert.equal(table.get(silent).next, undefined);
  const late = { ...b, start: b.start + 4 };
  assert.equal(layout([a, late], undefined, changes).get(late).from, undefined);
});

test('only directional, same-string pitch changes carry energy and dead strikes cannot start a link', () => {
  const a = event(44, 0, 'finger', 1);
  for (const b of [event(45, step, 'pull', 1), event(43, step, 'hammer', 1),
    event(44, step, 'slide', 1), event(45, step, 'hammer', 0)]) {
    assert.equal(layout([a, b]).get(b).from, undefined);
  }
  const b = event(46, step - 10, 'hammer', 1);
  assert.equal(layout([a, b]).get(b).from, a);
  assert.equal(layout([{ ...a, articulation: 'dead' }, b]).get(b).from, undefined);
});

test('pinned strings mute an earlier strike while automatic polyphony and overflow remain independent', () => {
  const a = event(45, 0, 'finger', 1);
  const b = event(47, step / 2, 'pick', 1);
  const chord = Array.from({ length: 5 }, (_, i) => ({ ...event(45, 0, 'pop'), id: 'key' + i }));
  const notes = [...chord, b, a];
  const table = layout(notes);
  const reversed = layout([...notes].reverse());
  assert.equal(table.get(a).next, b);
  assert.equal(table.get(b).from, undefined);
  const strings = [a, ...chord].map(n => table.get(n).string);
  assert.equal(new Set(strings).size, strings.length);
  for (const n of notes) assert.deepEqual(table.get(n), reversed.get(n));
  const other = event(46, step / 2, 'slap');
  assert.equal(layout([a, other]).get(a).next, undefined);
});

test('rendered placements sharing note IDs link independently in arrangement order', () => {
  const song = createProject();
  const track = song.tracks[0];
  track.notes = [event(30, 0, 'finger'), event(32, step, 'hammer')];
  track.sections = [0, 4 * step].map(start => ({
    id: 'part' + start, name: 'Line', start, sourceStart: 0, duration: 2 * step
  }));
  const notes = renderTrackSections(track).flatMap(run => run.track.notes);
  const table = stringLayout(track, notes, new TempoMap(song));
  assert.equal(table.size, 4);
  assert.equal(notes[0].id, notes[2].id);
  assert.equal(table.get(notes[1]).from, notes[0]);
  assert.equal(table.get(notes[3]).from, notes[2]);
});

test('keyboard legato crosses both ends of a fretboard without changing source pitches', () => {
  for (const keys of [[65, 69, 72, 64], [30, 26, 19, 34]]) {
    const notes = keys.map((key, index) => event(key, index * step, index ? 'slide' : 'pick'));
    const table = layout(notes);
    for (const [i, note] of notes.entries()) {
      const current = table.get(note);
      assert.equal(current.string, table.get(notes[0]).string);
      assert.equal(current.from, notes[i - 1]);
      assert.equal(current.next, notes[i + 1]);
      assert.equal(current.fret + current.open, keys[i]);
      assert.ok(current.fret >= 0 && current.fret <= 24);
    }
    assert.deepEqual(notes.map(n => n.key), keys);
  }
  const simultaneous = [60, 72, 79, 84, 84].map(key => event(key, 0, 'pop'));
  const table = layout(simultaneous);
  assert.equal(new Set(simultaneous.map(n => table.get(n).string)).size, simultaneous.length);
});
