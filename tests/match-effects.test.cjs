const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = name => require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'), name));
const { createProject, makeNote, parseProject, PPQ } = load('core/project');
const { defaultProcessing, slapEq, slapCompressor } = load('core/processing');
const { cleanMix } = load('core/mix');
const { effectControls } = load('audio/match-effects');

function fields(track) {
  const list = effectControls(track);
  const byId = Object.fromEntries(list.map(f => [f.id, f]));
  assert.equal(Object.keys(byId).length, list.length);
  for (const f of list) {
    assert.equal(f.note, false, f.id);
    assert.ok(f.min <= f.value && f.value <= f.max && f.step > 0, f.id);
    if (f.log) assert.ok(f.min > 0, f.id);
  }
  return byId;
}

test('matching respects automation, Clean and disabled processors on a new instrument', () => {
  const [track] = createProject().tracks;
  const fresh = fields(track);
  assert.equal(fresh.tone.panel, 'Shaping');
  assert.equal(fresh['sound.attack'].min, -100);
  assert.equal(fresh['sound.reverb'].panel, 'Sound');
  assert.equal(fresh['effects.brightness'].value, 50);
  assert.equal(fresh['effects.tail'].value, 50);
  const room = fresh['effects.room'].set(track, 23);
  assert.deepEqual(room.mixEffects, {...cleanMix, room: 23});
  assert.equal(track.mixEffects, undefined);
  room.mixEffects.processing = defaultProcessing();
  room.automation = ['tone','attack','reverb'].map(parameter => ({parameter, tick:0, value:20, curve:'linear'}));
  const controls = fields(room);
  for (const id of ['tone','sound.attack','sound.reverb','effects.drive','effects.blend']) {
    assert.ok(!(id in controls), id);
  }
  assert.ok(controls['sound.release'] && controls['effects.cabinet'] && controls['effects.body']);
  assert.ok(Object.values(controls).every(f => ['Sound','Shaping','Effects'].includes(f.panel)));
});

test('each EQ band and active processor has independent controls and keeps its mode', () => {
  const [track] = createProject().tracks;
  const processing = {eq:slapEq(), compressor:slapCompressor()};
  processing.eq.bands[1].enabled = false;
  processing.eq.bands[2].type = 'notch';
  processing.eq.bands[3].type = 'lowpass';
  processing.eq.bands[4].type = 'highshelf';
  track.mixEffects = {...cleanMix, model:'tape', processing};
  const before = structuredClone(track);
  const f = fields(track);
  assert.equal(f['eq.1.q'].value, .707);
  for (const n of [1,3,4]) {
    assert.ok(f['eq.'+n+'.frequency'].log);
    assert.ok(!f['eq.'+n+'.gain']);
  }
  assert.ok(!Object.keys(f).some(id => id.startsWith('eq.2.')));
  assert.ok(f['eq.5.gain'] && f['eq.6.gain']);
  let next = f['eq.5.gain'].set(track, -2.5);
  next = f['compressor.attack'].set(next, 1.2);
  next = f['effects.drive'].set(next, 65);
  next = f['eq.5.frequency'].set(next, 5200);
  assert.equal(next.mixEffects.processing.eq.bands[4].gain, -2.5);
  assert.equal(next.mixEffects.processing.eq.bands[4].frequency, 5200);
  assert.equal(next.mixEffects.processing.compressor.attack, 1.2);
  assert.equal(next.mixEffects.model, 'tape');
  assert.equal(next.mixEffects.drive, 65);
  assert.deepEqual(track, before);
});

test('all shared match ranges survive project saves without editing score, levels or routing', () => {
  const score = createProject();
  const [track] = score.tracks;
  track.notes = [makeNote(43, 0, PPQ)];
  track.mixEffects = {...cleanMix, model:'amp', profile:'pick', processing:{eq:slapEq(), compressor:slapCompressor()}};
  const controls = fields(track);
  assert.ok(controls['effects.blend'] && controls['effects.harmonics'] && controls['effects.noise']);
  for (const bound of ['min','max']) {
    const next = Object.values(controls).reduce((t,f) => f.set(t, f[bound]), track);
    const [saved] = parseProject(JSON.stringify({...score, tracks:[next]})).tracks;
    const after = fields(saved);
    for (const f of Object.values(controls)) assert.equal(after[f.id].value, f[bound], f.id);
    for (const key of ['volume','pan','pitch']) assert.equal(saved.sound[key], track.sound[key]);
    assert.deepEqual(saved.notes, track.notes);
    assert.deepEqual(saved.instrument, track.instrument);
    assert.equal(saved.mixEffects.profile, 'pick');
    assert.equal(saved.mixEffects.model, 'amp');
    assert.equal(saved.mixEffects.processing.compressor.makeup, 0);
  }
});
