const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = name => require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'), name + '.js'));
const { createProject, makeNote, parseProject, gm, PPQ } = load('core/project');
const { DEFAULT_ARTICULATION, quickActions, fallbackTechnique, actionLabel } = load('core/articulation');
const { eightStringBass } = load('core/physical');
const { cleanMix } = load('core/mix');
const { slapEq, slapCompressor, defaultProcessing } = load('core/processing');
const { buildPlan, attackVelocity } = load('audio/plan');
const { shapeVoices } = load('audio/voice-touch');
const { activeStroke, replacesSample } = load('audio/articulation');
const { exportMidi } = load('export/midi');
const { exportMusicXml } = load('export/musicxml');
const { parseMidi } = load('core/import/midi');
const { parseMusicXml } = load('core/import/musicxml');
global.DOMParser = require('@xmldom/xmldom').DOMParser;

const alternate = { name:'Pick',program:34,bankMSB:0,bankLSB:0 };
function fixture() {
  const song = createProject(), t = song.tracks[0];
  song.bpm = 120;
  t.instrument = gm(33,'Finger');
  t.articulation = { ...DEFAULT_ARTICULATION, physical:eightStringBass() };
  t.mixEffects = { ...cleanMix, processing:{eq:slapEq(), compressor:slapCompressor()} };
  song.mixEffects = { ...cleanMix, processing:defaultProcessing(true) };
  song.mixEffects.processing.limiter.enabled = true;
  t.notes = ['palm','dead','none'].map((mute,i)=>{
    const actions = { ...quickActions('slap'), mute, transition:i === 2 ? 'bend' : 'normal', bend:-1.5 };
    return { ...makeNote(40, i*PPQ/6, PPQ/6, 95), articulation:fallbackTechnique(actions), actions };
  });
  return {song,t,c:t.articulation.physical.companion};
}
test('compound gestures and processing round-trip through native, embedded MIDI and embedded XML', () => {
  const {song,c} = fixture();
  c.alternate = alternate;
  assert.deepEqual(parseProject(JSON.stringify(song)),song);
  const plain = structuredClone(song);
  delete plain.mixEffects;
  for (const t of plain.tracks) {
    delete t.articulation;
    delete t.mixEffects;
    for (const n of t.notes) { delete n.articulation; delete n.actions; }
  }
  for (const [write, read] of [[exportMidi, parseMidi], [exportMusicXml, parseMusicXml]]) {
    assert.deepEqual(read(write(song,true)).embeddedProject, song);
    assert.deepEqual(write(song),write(plain));
  }
});
test('muted slap, dead strike and bend retain the same velocity and fractional triplet timing', () => {
  const {song,t} = fixture();
  const events = buildPlan(song).events.filter(e=>e.on);
  assert.deepEqual(events.map(e=>e.time),[0,1/12,1/6]);
  assert.deepEqual(events.map(e=>attackVelocity(e)),[95,95,95]);
  assert.deepEqual(events.map(e=>replacesSample(e.stroke)), [false,true,true]);
  assert.equal(actionLabel(t.notes[0].actions,true),'S·PM');
  assert.equal(events[2].stroke.bend,-1.5);
  t.articulation.enabled = false;
  assert.ok(buildPlan(song).events.filter(e=>e.on).every(e=>!activeStroke(e.stroke)));
});
test('alternate partners share the attack cell, retain the insert and follow live edits across velocity splits', () => {
  const {song,c,t} = fixture();
  c.alternate = alternate;
  t.variation = { mode:'velocity',threshold:96,fade:12,alternate:{...alternate,program:36} };
  const plan = buildPlan(song,true);
  const partners = plan.events.filter(e=>e.on && e.companion);
  assert.equal(partners.length,1);
  const a = partners[0], lane = plan.lanes[a.lane];
  assert.equal(a.key,52);
  assert.equal(a.time,.0025);
  assert.equal(lane.track.instrument.program,34);
  assert.equal(lane.sourceTrackId,t.id);
  assert.equal(lane.track.mixEffects,t.mixEffects);
  assert.equal(a.companion.parent.companionSample,true);
  assert.equal(attackVelocity(a),95);
  plan.attacks.get(t.id).get(t.notes[0].id).value = 0;
  assert.equal(attackVelocity(a),0);
  assert.equal(plan.events.filter(e=>e.companion && !e.on).length,1);
  const original = new Int16Array(60);
  const [voice] = shapeVoices([{ generators:original }], { companion:a.companion, attenuation:0 });
  assert.equal(voice.generators[52],3);
  assert.ok(voice.generators[48]>0);
  assert.deepEqual(original,new Int16Array(60));
});
test('three sample partners spread in time, never extend past string reuse and bypass cleanly', () => {
  const {song,c,t} = fixture();
  Object.assign(c,{ alternate,count:3,duration:100 });
  const a = buildPlan(song).events.filter(e=>e.companion);
  assert.equal(a.length,6);
  assert.equal(new Set(a.filter(e=>e.on).map(e=>e.time)).size,3);
  assert.ok(a.every(e=>e.time<=1/12));
  t.articulation.blend = 0;
  assert.equal(buildPlan(song).lanes.length,1);
  t.articulation.blend = 65;
  t.notes[0].key = 122;
  assert.equal(buildPlan(song).events.filter(e=>e.companion).length,0);
});
test('strict validation catches physically incompatible data and out-of-range controls', () => {
  for (const change of [({t})=>t.notes[1].actions.transition='slide', ({t})=>t.notes[0].actions.bend=22,
    ({c})=>c.count=8, ({c})=>c.offset=-1, ({c})=>c.alternate={...alternate,program:128},
    ({t})=>t.mixEffects.processing.eq.bands[0].q=0, ({song})=>song.mixEffects.processing.limiter.ceiling=3]) {
    const f = fixture();
    change(f);
    assert.throws(()=>parseProject(JSON.stringify(f.song)));
  }
});
test('live history pauses when sampled course timing or string allocation needs a new plan', () => {
  const { canApplySoundHistory } = load('ui/sound-history');
  const {song,c} = fixture();
  const next = structuredClone(song);
  next.tracks[0].articulation.physical.contact.impact = 90;
  assert.equal(canApplySoundHistory(song,next),true);
  c.alternate = alternate;
  assert.equal(canApplySoundHistory(song,next),false);
  next.tracks[0].articulation.physical.companion.alternate = alternate;
  c.offset = 15;
  assert.equal(canApplySoundHistory(song,next),false);
  next.tracks[0].articulation.physical.enabled = false;
  assert.equal(canApplySoundHistory(song,next),false);
});
