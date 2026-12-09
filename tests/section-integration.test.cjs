const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { DOMParser } = require('@xmldom/xmldom');
global.DOMParser = DOMParser;

const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { PPQ, createProject, makeNote } = require(path.join(build, 'core/project.js'));
const { splitSection } = require(path.join(build, 'core/arrangement.js'));
const { arrangedNotes, renderTrackSections } = require(path.join(build, 'core/arrangement-render.js'));
const { valueAt, exportMidiVolume } = require(path.join(build, 'core/automation.js'));
const { exportMidi } = require(path.join(build, 'export/midi.js'));
const { exportMusicXml } = require(path.join(build, 'export/musicxml.js'));
const { parseMidi } = require(path.join(build, 'core/import/midi.js'));
const { parseMusicXml } = require(path.join(build, 'core/import/musicxml.js'));
const { buildPlan } = require(path.join(build, 'audio/plan.js'));

function fixture() {
  const project = createProject();
  project.bars = 8;
  const track = project.tracks[0];
  return { project, track };
}

function timing(notes) {
  return notes.map(note => [note.key, note.start, note.duration])
    .sort((left, right) => left[1] - right[1] || left[0] - right[0]);
}

function near(actual, expected, tolerance = 0.00001) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);
}

function controllerAt(part, parameter, tick) {
  const lane = (part.automation ?? []).filter(point => point.parameter === parameter);
  return valueAt(lane, part.sound?.[parameter] ?? (parameter === 'volume' ? 100 : 0), tick);
}

function exportsOf(project) {
  const before = JSON.stringify(project);
  const midi = parseMidi(exportMidi(project));
  const xml = parseMusicXml(exportMusicXml(project));
  assert.equal(JSON.stringify(project), before, 'File export must not mutate source notes, sections or controls.');
  return { midi, xml };
}

test('MIDI and MusicXML export arranged source windows instead of hidden source notes', () => {
  const { project, track } = fixture();
  track.notes = [
    makeNote(60, PPQ, 4 * PPQ, 81),
    makeNote(64, 5 * PPQ, PPQ, 73),
    makeNote(72, 20 * PPQ, PPQ, 99)
  ];
  track.sections = [{ id: 'moved', name: 'Moved excerpt', start: 12 * PPQ, sourceStart: 2 * PPQ, duration: 4 * PPQ }];
  const expected = [[60, 12 * PPQ, 3 * PPQ], [64, 15 * PPQ, PPQ]];
  const { midi, xml } = exportsOf(project);
  assert.deepEqual(timing(arrangedNotes(track)), expected);
  assert.deepEqual(timing(midi.parts.flatMap(part => part.notes)), expected);
  assert.deepEqual(timing(xml.parts.flatMap(part => part.notes)), expected);
  assert.equal(track.notes[0].duration, 4 * PPQ);
  assert.equal(track.notes[2].key, 72);
});

test('splitting a sustained source note produces identical playback and file note timing', () => {
  const { project, track } = fixture();
  track.notes = [makeNote(60, 0, 4 * PPQ, 85)];
  track.sections = [{ id: 'phrase', name: 'Phrase', start: 4 * PPQ, sourceStart: 0, duration: 4 * PPQ }];
  const beforePlan = buildPlan(project);
  const beforeMidi = exportMidi(project);
  const split = splitSection(track, track.sections, 'phrase', 6 * PPQ);
  const changed = { ...project, tracks: [split] };
  assert.equal(split.notes, track.notes);
  assert.deepEqual(buildPlan(changed).events, beforePlan.events);
  assert.deepEqual(exportMidi(changed), beforeMidi);
  const { midi, xml } = exportsOf(changed);
  assert.deepEqual(timing(midi.parts.flatMap(part => part.notes)), [[60, 4 * PPQ, 4 * PPQ]]);
  assert.deepEqual(timing(xml.parts.flatMap(part => part.notes)), [[60, 4 * PPQ, 4 * PPQ]]);
  assert.equal(buildPlan(changed).events.filter(event => event.on).length, 1);
});

test('section A/B/A mixer settings return at every placement in MIDI and MusicXML', () => {
  const { project, track } = fixture();
  track.sound = { ...track.sound, volume: 80, pan: -30 };
  track.notes = [makeNote(60, 0, PPQ, 90)];
  const local = { ...structuredClone(track.sound), volume: 20, pan: 55 };
  track.sections = [
    { id: 'a', name: 'A', start: 0, sourceStart: 0, duration: PPQ },
    { id: 'b', name: 'B', start: 4 * PPQ, sourceStart: 0, duration: PPQ, sound: local },
    { id: 'c', name: 'A again', start: 8 * PPQ, sourceStart: 0, duration: PPQ }
  ];
  const runs = renderTrackSections(track);
  assert.equal(runs.length, 2);
  assert.equal(buildPlan(project).lanes.length, 2);
  const { midi, xml } = exportsOf(project);
  assert.deepEqual(timing(midi.parts.flatMap(part => part.notes)), [[60, 0, PPQ], [60, 4 * PPQ, PPQ], [60, 8 * PPQ, PPQ]]);
  assert.equal(xml.parts.length, 1);
  for (const [tick, sound] of [[0, track.sound], [4 * PPQ, local], [8 * PPQ, track.sound]]) {
    const midiPart = midi.parts.find(part => part.notes.some(note => note.start === tick));
    assert.ok(midiPart);
    near(controllerAt(midiPart, 'volume', tick), exportMidiVolume(sound));
    near(controllerAt(midiPart, 'pan', tick), sound.pan, 1);
    near(controllerAt(xml.parts[0], 'volume', tick), exportMidiVolume(sound));
    near(controllerAt(xml.parts[0], 'pan', tick), sound.pan);
  }
});

test('section-local source automation chases its excerpt start and shifts into arrangement time in both formats', () => {
  const { project, track } = fixture();
  track.notes = [makeNote(60, 0, 8 * PPQ)];
  track.automation = [
    { parameter: 'pan', tick: 0, value: -100, curve: 'step' },
    { parameter: 'pan', tick: 8 * PPQ, value: 100, curve: 'linear' }
  ];
  track.sections = [{
    id: 'local', name: 'Local automation', start: 8 * PPQ, sourceStart: 2 * PPQ, duration: 2 * PPQ,
    automation: [
      { parameter: 'pan', tick: 0, value: 0, curve: 'step' },
      { parameter: 'pan', tick: 4 * PPQ, value: 80, curve: 'linear' }
    ]
  }];
  const { midi, xml } = exportsOf(project);
  for (const [score, tolerance] of [[midi, 1.5], [xml, .7]]) {
    const part = score.parts[0];
    near(controllerAt(part, 'pan', 8 * PPQ), 40, tolerance);
    near(controllerAt(part, 'pan', 9 * PPQ), 60, tolerance);
    assert.deepEqual(timing(part.notes), [[60, 8 * PPQ, 2 * PPQ]]);
    assert.ok(part.automation.filter(point => point.parameter === 'pan').every(point => point.tick < 10 * PPQ));
  }
  assert.equal(track.automation[0].value, -100);
});

test('zero source fader remains silent through shifted section automation in both file formats', () => {
  const { project, track } = fixture();
  track.sound.volume = 0;
  track.notes = [makeNote(60, 0, 4 * PPQ)];
  track.automation = [
    { parameter: 'volume', tick: 0, value: 100, curve: 'step' },
    { parameter: 'volume', tick: 2 * PPQ, value: 50, curve: 'step' }
  ];
  track.sections = [{ id: 'silent', name: 'Silent', start: 4 * PPQ, sourceStart: PPQ, duration: 2 * PPQ }];
  const { midi, xml } = exportsOf(project);
  for (const score of [midi, xml]) {
    const volume = score.parts[0].automation.filter(point => point.parameter === 'volume');
    assert.ok(volume.length > 0);
    assert.ok(volume.every(point => point.value === 0));
    assert.deepEqual(timing(score.parts[0].notes), [[60, 4 * PPQ, 2 * PPQ]]);
  }
});

test('source mute gates all section sound overrides in MIDI and playback', () => {
  const { project, track } = fixture();
  track.muted = true;
  track.notes = [makeNote(60, 0, PPQ)];
  track.sections = [{ id: 'local', name: 'Local', start: 4 * PPQ, sourceStart: 0, duration: PPQ,
    sound: { ...structuredClone(track.sound), volume: 100 },
    automation: [{ parameter: 'volume', tick: 0, value: 100, curve: 'step' }] }];
  assert.deepEqual(buildPlan(project).events, []);
  const midi = parseMidi(exportMidi(project));
  const volumes = midi.parts[0].automation.filter(point => point.parameter === 'volume');
  assert.ok(volumes.length > 0);
  assert.ok(volumes.every(point => point.value === 0));
});

test('removing all placements keeps the source in native data and exports no sounding notes', () => {
  const { project, track } = fixture();
  track.notes = [makeNote(60, 0, PPQ)];
  track.sections = [];
  assert.deepEqual(buildPlan(project).events, []);
  // MIDI has only the conductor when no instrument has a placed note.
  const bytes = exportMidi(project);
  assert.equal(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(10), 1);
  const xml = exportMusicXml(project);
  assert.equal(xml.includes('<pitch>'), false);
  assert.equal(track.notes.length, 1);
});
