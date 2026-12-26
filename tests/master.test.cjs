const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { createProject, makeNote, parseProject, PPQ } = require(path.join(build, 'core/project.js'));
const { ccFromValue, exportMidiVolume } = require(path.join(build, 'core/automation.js'));
const { buildPlan, voiceSettings } = require(path.join(build, 'audio/plan.js'));
const { gainLabel } = require(path.join(build, 'ui/numbers.js'));
const { canApplySoundHistory } = require(path.join(build, 'ui/sound-history.js'));
const { transferCurve } = require(path.join(build, 'audio/master-effects.js'));

function example() {
  const project = createProject();
  const track = project.tracks[0];
  track.variation = { mode: 'roundRobin', threshold: 96,
    alternate: { name: 'Alternate', bankMSB: 0, bankLSB: 0, program: 1 } };
  project.mixEffects = { model: 'tape', drive: 30, blend: 50, body: 15 };
  return { track, project };
}

test('relative gain reports silence, unity and boosts without exceeding the CC7 range', () => {
  assert.deepEqual([0, 50, 100, 150, 200].map(gainLabel), ['−∞ dB', '-6.02 dB', '0 dB', '+3.52 dB', '+6.02 dB']);
  const { track } = example();
  track.sound.volume = 200;
  assert.equal(voiceSettings(track, 0).volume, 200);
  assert.equal(exportMidiVolume(track.sound, 100), 100);
  assert.equal(ccFromValue('volume', exportMidiVolume(track.sound, 50)), 91);
  assert.equal(exportMidiVolume(track.sound, 0), 0);
});

test('native projects preserve boosted sections, master settings and take selection with bounds', () => {
  const { track, project } = example();
  project.masterVolume = 200;
  track.sound.volume = 125;
  track.sections = [{ id: 's1', name: 'Loud', start: 0, duration: PPQ,
    sound: { ...track.sound, volume: 175 } }];
  const saved = parseProject(JSON.stringify(project));
  assert.deepEqual(saved, project);
  for (const [object, field, invalid] of [
    [project, 'masterVolume', 201], [track.sound, 'volume', 201], [track.variation, 'mode', 'invalid'],
    [track.variation, 'threshold', 128], [track.variation.alternate, 'program', -1],
    [project.mixEffects, 'body', 101], [project.mixEffects, 'model', 'invalid']
  ]) {
    const value = object[field];
    object[field] = invalid;
    assert.throws(() => parseProject(JSON.stringify(project)));
    object[field] = value;
  }
  project.mixEffects.model = 'amp';
  assert.equal(canApplySoundHistory(saved, project), true);
  track.variation.mode = 'velocity';
  assert.equal(canApplySoundHistory(saved, project), false);
});

function attacks(project) {
  const { events, lanes } = buildPlan(project);
  return events.filter(event => event.on).map(event => [event.key, event.velocity, lanes[event.lane].track.instrument.program]);
}

test('round robin is ordered per pitch, skips silence and keeps repetition voices together', () => {
  const { track, project } = example();
  track.notes = [[60, 75], [61, 93], [60, 0], [60, 82], [60, 100], [61, 100]]
    .map(([key, velocity], i) => makeNote(key, PPQ * i, PPQ, velocity)).reverse();
  const expected = [[60, 75, 0], [61, 93, 0], [60, 82, 1], [60, 100, 0], [61, 100, 1]];
  assert.deepEqual(attacks(project), expected);
  track.sound.repetition.voices = 2;
  assert.deepEqual(attacks(project), expected.flatMap(hit => [hit, hit]));
  assert.equal(track.instrument.program, 0);
});

test('repeated source windows alternate across coalesced runs and local overrides', () => {
  const { track, project } = example();
  track.notes = [makeNote(60, 0, PPQ, 84)];
  track.sections = [0, 1, 2, 3].map(i => ({
    id: 's' + i, name: 'Take', start: i * PPQ, duration: PPQ, sourceStart: 0,
    sound: i % 2 ? { ...track.sound, volume: 140 } : undefined
  }));
  assert.deepEqual(attacks(project).map(hit => hit[2]), [0, 1, 0, 1]);
});

test('velocity switching keeps original attack velocity, note-off lanes and controller automation', () => {
  const { track, project } = example();
  track.variation.mode = 'velocity';
  track.automation = [{ parameter: 'volume', value: 83, tick: 0, curve: 'step' }];
  track.notes = [95, 96, 127].map((velocity, i) => makeNote(60, PPQ * i, PPQ * 2, velocity));
  assert.deepEqual(attacks(project), [[60, 95, 0], [60, 96, 1], [60, 127, 1]]);
  const { events, lanes } = buildPlan(project);
  assert.equal(lanes.length, 3);
  lanes.forEach((lane, index) => {
    assert.equal(lane.sourceTrackId, track.id);
    const routed = events.filter(event => event.lane === index);
    assert.ok(routed.some(e => e.control?.parameter === 'volume'));
    assert.equal(routed.filter(e => !e.on && !e.control).length, 1);
  });
});

test('colour curves preserve silence, saturate smoothly and differ in symmetry', () => {
  for (const model of ['tape', 'amp']) {
    const curve = transferCurve(model);
    assert.equal(curve[2048], 0);
    assert.ok(curve.every((v, i) => Number.isFinite(v) && (!i || v >= curve[i - 1])));
    assert.ok(curve[4096] - curve[4095] < curve[2049] - curve[2048]);
    assert.equal(curve[1024] === -curve[3072], model === 'tape');
  }
});
