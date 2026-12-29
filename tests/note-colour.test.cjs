const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = name => require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'), name));
const { createProject, makeTrack, makeNote, parseProject, gm, PPQ } = load('core/project');
const { DEFAULT_ARTICULATION } = load('core/articulation');
const { frettedPreset, withImpact } = load('core/modelling');
const { defaultStruck, impactFor } = load('core/struck');
const { defaultSustained, withSustained } = load('core/sustained');
const { natural } = load('core/mix');
const { buildPlan } = load('audio/plan');
const { InstrumentRoutes } = load('audio/instrument-routes');
const { shapeVoices } = load('audio/voice-touch');
const { auditionProject } = load('audio/reference');

function project(track, profile, offsets, key = 60) {
  const score = createProject();
  track.notes = [makeNote(key, 0, PPQ), makeNote(key + 5, 0, PPQ)];
  track.notes[0].noteColour = { profile, offsets };
  score.tracks = [track];
  return score;
}

const attacks = plan => plan.events.filter(e => e.on && !e.companion);
function send(event) {
  let payload;
  const routes = new InstrumentRoutes({ port: { postMessage: m => { payload = m; } } });
  routes.shape(event.lane, event.key, { stroke: event.stroke, touch: event.touch, attenuation: 0 });
  return payload.shape.stroke;
}

test('relative note edits survive native projects, repeated placements and reference windows', () => {
  const score = project(makeTrack(gm(0, 'Grand Piano')), 'piano:sound', { tone: -14.5 });
  const track = score.tracks[0];
  track.sections = [0, 1].map(i => ({ id: 's'+i, name: 'S', duration: PPQ, start: i*PPQ, sourceStart: 0 }));
  const saved = parseProject(JSON.stringify(score));
  assert.deepEqual(saved, score);
  assert.deepEqual(attacks(buildPlan(saved)).map(e => e.touch?.noteTone), [-14.5, undefined, -14.5, undefined]);
  const comparison = auditionProject(saved, saved.tracks[0], {
    mode: 'notes', selection: [track.notes[0].id], seconds: .3
  });
  assert.equal(attacks(buildPlan(comparison))[0].touch.noteTone, -14.5);
  for (const [profile, offsets] of [
    ['piano:sound', {}], ['piano:sound', []], ['piano:sound', { tone: '1' }],
    ['piano:sound', { tone: 101 }], ['piano:sound', { tone: -101 }],
    ['piano:material', { hardness: 1 }], ['bass:material', { velocity: 10 }],
    ['other:impact', { hardness: 5 }], ['piano:impact', { release: 1 }],
    ['piano:sound', JSON.parse('{"__proto__":8}')], ['unknown:sound', { tone: 7 }]
  ]) {
    track.notes[0].noteColour = { profile, offsets };
    assert.throws(() => parseProject(JSON.stringify(score)), /Invalid note colour/);
  }
});

test('one string attack follows live material edits without changing another string or its project', () => {
  const track = makeTrack(gm(36, 'Slap Bass 1'));
  track.articulation = { ...DEFAULT_ARTICULATION, physical: frettedPreset('bass') };
  const score = project(track, 'bass:material', { harmonics: 18, decay: -90, hardness: 100, pickup: 10 }, 38);
  const original = JSON.stringify(score);
  const plan = buildPlan(score, true);
  const [coloured, plain] = attacks(plan);
  assert.deepEqual(send(coloured), send(attacks(buildPlan(score))[0]));
  const cell = plan.articulations.get(track.id);
  cell.physical = { ...cell.physical, material: { ...cell.physical.material, harmonics: 45, decay: 18 } };
  const p = send(coloured).settings.physical;
  assert.equal(p.material.harmonics, 63);
  assert.equal(p.material.decay, 0);
  assert.equal(p.contact.hardness, 100);
  assert.equal(p.strings.pickup, cell.physical.strings.pickup + 10);
  assert.equal(send(plain).settings.physical.material.harmonics, 45);
  assert.equal(send(coloured).settings.physical.material.harmonics, 63);
  assert.equal(JSON.stringify(score), original);
  track.notes[0].noteColour.profile = 'nylon:material';
  assert.equal(attacks(buildPlan(score))[0].stroke.noteOffsets, undefined);
});

test('sustained and drum settings resolve on the requested voice including key overrides', () => {
  const brass = withSustained(makeTrack(gm(56, 'Trumpet')), defaultSustained('brass'));
  const score = project(brass, 'brass:sustained', { release: -20, colour: 27, resonance: -80 });
  const plan = buildPlan(score, true);
  plan.sustained.get(brass.id).release = 65;
  const [a, b] = attacks(plan).map(send);
  assert.equal(a.sustained.release, 45);
  assert.equal(b.sustained.release, 65);
  assert.equal(a.sustained.colour, b.sustained.colour + 27);
  assert.equal(a.sustained.resonance, 0);
  const kit = defaultStruck('drums');
  kit.overrides = { 38: { ...impactFor(kit, 38), hardness: 16, damping: 90, technique: 'rim' } };
  const drums = withImpact(makeTrack({ ...gm(0, 'Drum kit'), isDrum: true }), kit);
  const kitScore = project(drums, 'drums:impact', { hardness: 20, damping: 18 }, 38);
  const [snare, other] = attacks(buildPlan(kitScore)).map(send);
  assert.equal(impactFor(snare.struck, 38).hardness, 36);
  assert.equal(impactFor(snare.struck, 38).damping, 100);
  assert.equal(impactFor(snare.struck, 38).technique, 'rim');
  assert.deepEqual(other.struck, kit);
  assert.equal(kit.overrides[38].hardness, 16);
});

test('private sample tone respects the sounding controller, existing variation and other notes', () => {
  const track = makeTrack(gm(0, 'Grand Piano'));
  const score = project(track, 'piano:sound', { tone: -50 });
  track.notes[0].start = PPQ;
  track.notes.unshift(makeNote(60, 0, PPQ / 2));
  const [plain, other, matched] = attacks(buildPlan(score));
  assert.equal(plain.touch.noteTone, 0); // lookahead must not consume the next same-key offset
  assert.equal(other.touch, undefined);
  const generators = new Int16Array(64);
  generators[8] = 12500;
  const filter = (touch, cc) => shapeVoices([{ generators }], { touch, attenuation: 0 }, cc)[0].generators[8];
  assert.equal(filter(plain.touch, 64), 12500);
  assert.equal(filter(matched.touch, 64), 7700);
  assert.equal(filter(matched.touch, 0), 12500);
  assert.equal(filter({ ...matched.touch, noteTone: 100 }, 127), 12500);
  assert.equal(generators[8], 12500);
  track.feel = natural;
  const { touch } = attacks(buildPlan(score, true)).at(-1);
  const { noteTone, ...variation } = touch;
  assert.equal(noteTone, -50);
  assert.equal(filter(touch, 64), filter(variation, 64) - 4800);
  track.automation = [{ parameter: 'tone', value: 55, tick: 0, curve: 'step' }];
  const automated = buildPlan(score, true);
  assert.deepEqual(attacks(automated).at(-1).touch, variation);
  assert.ok(automated.events.some(e => e.control?.parameter === 'tone'));
  track.automation = undefined;
  delete track.notes.at(-2).noteColour;
  assert.deepEqual(attacks(buildPlan(score)).at(-1).touch, variation);
});
