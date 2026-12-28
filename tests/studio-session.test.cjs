const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'),id+'.js'));
const {createProject,PPQ,makeTrack,makeNote,gm,parseProject}=load('core/project');
const {musicianPreset,defaultEnsemble}=load('core/musicians');
const {spacePreset,withPerspective}=load('core/space');
const {stagePositions}=load('core/stage');
const {texture,backgrounds}=load('audio/ambience');
const {canApplySoundHistory}=load('ui/sound-history');
const {buildPlan}=load('audio/plan');
const {exportMidi}=load('export/midi');
const {parseMidi}=load('core/import/midi');
const {parseMusicXml}=load('core/import/musicxml');
const {exportMusicXml}=load('export/musicxml');
global.DOMParser = require('@xmldom/xmldom').DOMParser;

function fixture(){
  const p=createProject(),t=p.tracks[0];
  const kit=makeTrack(gm(0,'Test kit',true));
  kit.notes=[makeNote(36,0,PPQ,115)];
  t.notes=[makeNote(60,0,PPQ,102),makeNote(60,PPQ*2,PPQ,84)];
  t.notes[0].protected=true;
  t.musician=musicianPreset('jazz');
  p.tracks.push(kit);
  p.ensemble={...defaultEnsemble(4521),leader:kit.id,kick:true};
  p.space=stagePositions(p,withPerspective(spacePreset('jazz'),'rear'));
  p.space.micBlend=33;
  p.space.ambience={kind:'wind',level:5};
  return p;
}
test('stage follows IDs through reorders and removals, clone has an independent position',()=>{
  const p=fixture();
  const id=p.tracks[0].id;
  p.tracks.reverse();
  const initial=structuredClone(p.space);
  assert.deepEqual(stagePositions(p,p.space),initial);
  p.tracks.push({...p.tracks[1],id:'copy'});
  const next=stagePositions(p,p.space,[id,'copy']);
  assert.equal(next.sources.copy.x,next.sources[id].x+6);
  assert.deepEqual(next.sources[id],initial.sources[id]);
  p.tracks.pop();
  assert.deepEqual(stagePositions(p,next),initial);
  assert.deepEqual(p.space,initial);
});
test('native, embedded MusicXML and baked MIDI keep the editable score, clock, profiles and microphone setup',()=>{
  const p=fixture(), before=JSON.stringify(p);
  assert.deepEqual(parseProject(before),p);
  const old=structuredClone(p);
  delete old.space;
  delete old.ensemble;
  delete old.tracks[0].musician;
  assert.deepEqual(exportMidi(p),exportMidi(old));
  assert.deepEqual(exportMusicXml(p),exportMusicXml(old));
  assert.deepEqual(parseMidi(exportMidi(p,true,true)).embeddedProject,p);
  assert.deepEqual(parseMusicXml(exportMusicXml(p,true)).embeddedProject,p);
  assert.equal(JSON.stringify(p),before);
});
test('an embedded score never includes a removed audio source identifier or placement',()=>{
  const p=fixture();
  const id='private-take';
  p.audioTracks=[{id,name:'Private take',clips:[{id:'one',tick:0,offset:0,length:1}],sourceSeconds:1,muted:false,solo:false,volume:80}];
  p.space=stagePositions(p,p.space);
  const clean=parseMidi(exportMidi(p,true)).embeddedProject;
  assert.equal(clean.audioTracks,undefined);
  assert.equal(clean.space.sources[id],undefined);
  assert.equal(Object.keys(clean.space.sources).length,2);
});
test('room controls are live sound edits independent from the planned performance',()=>{
  const p=fixture(), other=structuredClone(p);
  other.space=spacePreset('hall',p.space);
  assert.ok(canApplySoundHistory(p,other));
  const times=s=>buildPlan(s).events.map(e=>[e.on,e.time,e.key,e.touch?.velocity]);
  assert.deepEqual(times(p),times(other));
  other.ensemble.seed++;
  assert.equal(canApplySoundHistory(p,other),false);
  assert.notDeepEqual(times(p),times(other));
});
test('all generated ambience types are deterministic, finite and decorrelated across channels',()=>{
  const make=(kind,c)=>{const a=new Float32Array(66150);texture(kind,72,c,a,22050);return a};
  const seen=new Set();
  for(const {id} of backgrounds){
    const l=make(id,0);
    assert.ok(l.every(v=>Number.isFinite(v) && Math.abs(v)<2));
    assert.deepEqual(l,make(id,0));
    assert.notDeepEqual(l,make(id,1));
    const energy=l.reduce((sum,v)=>sum+v*v,0);
    assert.ok(energy>1);
    seen.add(energy);
  }
  assert.equal(seen.size,9);
});
