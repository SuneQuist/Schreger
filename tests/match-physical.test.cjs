const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = name => require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'), name));
const { createProject, makeTrack, makeNote, parseProject, gm, PPQ } = load('core/project');
const { DEFAULT_ARTICULATION } = load('core/articulation');
const { newStringModel, withImpact, activeImpact, activeSustained } = load('core/modelling');
const { pickupPreset } = load('core/physical');
const { defaultStruck, impactFor, STRUCK_FAMILIES } = load('core/struck');
const { defaultSustained, withSustained, SUSTAINED } = load('core/sustained');
const { readNoteColour } = load('core/note-colour');
const { physicalControls } = load('audio/match-physical');
const { isLocked, panelLock } = load('audio/match-fields');
const { colour } = load('audio/reference');
const { buildPlan } = load('audio/plan');
const { resolveNoteColour } = load('audio/articulation');
const { BassModel } = load('audio/bass-model');

function strings(family='bass') {
  const track=makeTrack(gm(36,'Slap Bass 1'));
  track.modelling={override:family};
  const physical=newStringModel(family);
  physical.electronics=pickupPreset('single');
  physical.companion.enabled=true;
  track.articulation={...DEFAULT_ARTICULATION,physical};
  return track;
}
const byId = track => new Map(physicalControls(track).map(f=>[f.id,f]));

test('physical matching keeps the original Quick IDs and excludes inactive model paths',()=>{
  const bass=strings(), p=bass.articulation.physical;
  const full=byId(bass);
  assert.equal(full.size,physicalControls(bass).length);
  for (const {id,value} of colour(bass).fields) assert.equal(full.get(id).value,value);
  assert.equal(full.get('model.blend').note,false);
  assert.equal(full.get('model.blend').min,1);
  assert.ok(isLocked(full.get('model.blend'),[panelLock('Material')]));
  for (const id of ['articulation.position','articulation.buzz','articulation.damping']) {
    assert.ok(isLocked(full.get(id),[panelLock('Articulation')]));
    assert.ok(isLocked(full.get(id),[panelLock('Strings')]));
  }
  assert.equal(full.get('companion.volume').note,true);
  p.companion.alternate={name:'Bass',program:33,bankMSB:0,bankLSB:0};
  assert.equal(byId(bass).get('companion.volume').note,false);
  p.frets.enabled=false;
  p.companion.enabled=false;
  p.vibration.coupling=0;
  delete p.electronics;
  const reduced=byId(bass);
  for (const id of ['frets.hardness','companion.volume','vibration.body','electronics.angle']) {
    assert.ok(full.has(id));
    assert.ok(!reduced.has(id));
  }
  assert.ok(reduced.has('vibration.coupling'));
  p.enabled=false;
  assert.deepEqual(physicalControls(bass),[]);
  p.enabled=true;
  bass.articulation.blend=0;
  assert.deepEqual(physicalControls(bass),[]);
  const acoustic=byId(strings('acoustic'));
  assert.ok(!acoustic.has('electronics.cable'));
  assert.equal(acoustic.get('pickup').label,'Listening point');
});

test('per-note bounds include signed degrees and pF but reject switches, unknown paths and oversized deltas',()=>{
  const read=offsets=>readNoteColour({profile:'bass:material',offsets});
  assert.equal(read({'electronics.cable':1450}).offsets['electronics.cable'],1450);
  assert.equal(read({'electronics.angle':-60}).offsets['electronics.angle'],-60);
  for (const offsets of [{'strings.scale':21},{'electronics.cable':-1451},{'electronics.angle':61},
    {'model.blend':-1},{'companion.interval':2},{'companion.offset':41},{'vibration.enabled':1},
    {'material.preset':1},{'constructor.name':10},{'articulation.strength':NaN}]) {
    assert.throws(()=>read(offsets),/Invalid note colour/);
  }
  assert.throws(()=>readNoteColour({profile:'nylon:material',offsets:{'electronics.angle':1}}));
});

test('every string knob resolves on one note after save and reload, using the same values as shared edits',()=>{
  const score=createProject(), bass=strings();
  score.tracks=[bass];
  bass.notes=[makeNote(43,0,PPQ),makeNote(38,PPQ,PPQ)];
  bass.notes[0].articulation='pop';
  const original=structuredClone(bass.articulation);
  const offsets={};
  let tuned=bass;
  for (const f of physicalControls(bass).filter(f=>f.note)) {
    const value=f.value+f.step<=f.max ? f.value+f.step : f.value-f.step;
    offsets[f.id]=value-f.value;
    tuned=f.set(tuned,value);
  }
  assert.deepEqual(bass.articulation,original);
  bass.notes[0].noteColour={profile:'bass:material',offsets};
  const saved=parseProject(JSON.stringify(score));
  const resolve=live=>buildPlan(saved,live).events.filter(e=>e.on).map(e=>resolveNoteColour(e.stroke,e.key));
  const [pop,other]=resolve(false);
  assert.deepEqual(resolve(true),[pop,other]);
  assert.deepEqual(other.settings,original);
  assert.deepEqual(pop.settings,tuned.articulation);
  assert.deepEqual(saved.tracks[0].articulation,original);

  const midiControllers=new Int16Array(128);
  midiControllers[7]=12800; midiControllers[10]=8192; midiControllers[11]=16256; midiControllers[74]=8192;
  const channel={midiControllers,systemParameters:{gain:1,isMuted:false,fineTune:0},
    midiParameters:{pitchWheel:8192,pitchWheelRange:48,pressure:0}};
  const render=settings=>{
    const engine=new BassModel(44100), pair=[new Float32Array(2048),new Float32Array(2048)];
    engine.press(0,43,98,{...pop,settings});
    engine.render([channel],1,new Map(),[pair],0,pair[0].length);
    return pair[0];
  };
  const rendered=render(pop.settings);
  assert.ok(rendered.every(Number.isFinite) && rendered.some(x=>x!==0));
  assert.deepEqual(rendered,render(tuned.articulation));
  assert.notDeepEqual(rendered,render(original));
});

test('all sustained and struck families use their own knobs, preserving local drum overrides',()=>{
  for (const family of [...SUSTAINED,...STRUCK_FAMILIES]) {
    const sustained=SUSTAINED.includes(family);
    const track=makeTrack(gm(0,'Test instrument'));
    track.modelling={override:family};
    const settings=sustained ? defaultSustained(family) : defaultStruck(family);
    if (family==='drums') settings.overrides={38:{...impactFor(settings,38),mass:21,technique:'rim'}};
    const t=sustained ? withSustained(track,settings) : withImpact(track,settings);
    const fields=byId(t);
    assert.equal(fields.size,sustained ? 8 : 10);
    for (const {id} of colour(t).fields) assert.ok(fields.has(id));
    const offsets={};
    let updated=t;
    for (const f of fields.values()) {
      if (!f.note) continue;
      offsets[f.id]=1;
      updated=f.set(updated,f.value+1);
    }
    const noteOffsets=readNoteColour({profile:colour(t).id,offsets}).offsets;
    const stroke=sustained ? {sustained:settings,noteOffsets} : {struck:settings,noteOffsets};
    const out=resolveNoteColour(stroke,38);
    if (family==='drums') {
      assert.equal(fields.get('impact.mass').noteBase({key:38}),21);
      assert.equal(out.struck.mass,22);
      assert.equal(out.struck.technique,'rim');
      assert.equal(activeImpact(updated).overrides[38].mass,21);
    } else if (sustained) assert.deepEqual(out.sustained,activeSustained(updated));
    else assert.deepEqual(impactFor(out.struck,38),impactFor(activeImpact(updated),38));
  }
});
