'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),'core',id));
const {controllerMidi}=require('./controller-fixture.cjs');
const {parseMidi}=load('import/midi');
const {openImportedScore}=load('import/placement');
const {gm,parseProject}=load('project');
const {performanceControls}=load('performance-controls');
const {reconstructScore,naturalOptions}=load('reconstruct-score');
const {approveReconstruction,withoutReconstruction,bakeReconstruction}=load('reconstruction');
function fixture(kind,settings){
  const score=parseMidi(controllerMidi(kind,settings));
  return openImportedScore(score,[{part:score.parts[0],instrument:gm(0,'Piano')}]).project;
}
const plan=(p,extra={},scope)=>reconstructScore(p,{...naturalOptions,strength:82,...extra},scope)[0];
const option=(t,v)=>({controllerVelocity:{[t.id]:v}});
const onlyVelocity=row=>assert.deepEqual(Object.keys(row).sort(),['id','reason','velocity']);
test('63 attacks at 126, Natural at 82% — setup, pressure, expression, reset and duplicate faders behave like plain MIDI',()=>{
  const plain=plan(fixture('plain')).notes.map(r=>r.velocity);
  assert.equal(plain.length,63);
  assert.ok(new Set(plain).size>5&&Math.max(...plain)<126);
  for(const kind of ['setup','modulation','pressure','expression','reset','volume']){
    const p=fixture(kind),t=p.tracks[0],snapshot=structuredClone(p);
    assert.ok(t.automation.length);
    assert.ok(t.notes.every(n=>!n.writtenControl),kind);
    const result=plan(p);
    assert.match(result.diagnosis,/MIDI setup only/);
    assert.deepEqual(result.notes.map(r=>r.velocity),plain,kind);
    assert.deepEqual(p,snapshot);
  }
});
test('RC64 blanket stamps can be recovered in place, isolated control and dynamic marks remain protected',()=>{
  const p=fixture('setup'),t=p.tracks[0];
  for(const n of t.notes)n.writtenControl=true;
  const legacy=parseProject(JSON.stringify(p));
  assert.equal(plan(legacy).notes.length,63);
  delete t.notes[0].writtenControl;
  t.notes[0].writtenDynamic=true;
  assert.equal(plan(p).notes.length,0);
  for(const n of t.notes.slice(2))delete n.writtenControl;
  assert.deepEqual(plan(p).notes.map(d=>d.id),t.notes.slice(2).map(n=>n.id));
});
test('active expression and fixed CC11 can coexist with a long uniform grid without competing shapes or geometry',()=>{
  for(const kind of ['fixed','moving']){
    const p=fixture(kind),t=p.tracks[0],original=structuredClone(t.automation);
    const proposal=plan(p,{timing:true,length:true});
    assert.equal(proposal.controllerVelocity,true);
    assert.equal(proposal.notes.length,63);
    proposal.notes.forEach(onlyVelocity);
    const applied=approveReconstruction(p,[proposal]);
    const round=parseProject(JSON.stringify(applied));
    assert.deepEqual(round.tracks[0].automation,original);
    assert.deepEqual(round.tracks[0].reconstruction.notes.map(d=>d.velocity),proposal.notes.map(d=>d.velocity));
    assert.deepEqual(withoutReconstruction(round).tracks[0].notes.map(n=>n.velocity),Array(63).fill(126));
    assert.deepEqual(bakeReconstruction(round).tracks[0].automation,original);
    assert.deepEqual(plan(p,option(t,false)).notes,[]);
    assert.equal(plan(p,{velocity:false}).notes.length,0);
  }
});
test('short, varied and chord-only performances do not automatically override controllers',()=>{
  const p=fixture('short'),t=p.tracks[0];
  assert.equal(plan(p).controllerVelocity,false);
  assert.deepEqual(plan(p).notes,[]);
  const manual=plan(p,option(t,true));
  assert.equal(manual.notes.length,7);
  manual.notes.forEach(onlyVelocity);
  const expressive=fixture('expressive');
  assert.equal(plan(expressive,option(expressive.tracks[0],true)).notes.length,0);
  const chord=fixture('moving');
  for(const n of chord.tracks[0].notes)n.start=0;
  assert.equal(plan(chord).notes.length,0);
});
test('controller review respects individual locks, notation and owners even on manual opt-in',()=>{
  const p=fixture('moving'),t=p.tracks[0];
  Object.assign(t.notes[0],{protected:true});
  Object.assign(t.notes[1],{writtenDynamic:true});
  Object.assign(t.notes[2],{notation:{articulation:'accent'}});
  t.intelligence={version:1,mode:'natural',decisions:[{id:t.notes[3].id,choice:'written'}]};
  assert.deepEqual(plan(p,option(t,true)).notes.map(d=>d.id),t.notes.slice(4).map(n=>n.id));
  t.musician={};
  assert.deepEqual(plan(p,option(t,true)).notes,[]);
});
test('selection evidence is local and does not emit proposals for other instruments or notes',()=>{
  const p=fixture('moving',{velocities:[...Array(12).fill(126),...Array.from({length:51},(_,i)=>45+i)]});
  const t=p.tracks[0];
  p.tracks.push(fixture('plain').tracks[0]);
  const ids=new Set(t.notes.slice(0,12).map(n=>n.id)),scope=new Map([[t.id,ids]]);
  assert.equal(plan(p).notes.length,0);
  const parts=reconstructScore(p,naturalOptions,scope);
  assert.equal(parts.length,1);
  assert.deepEqual(parts[0].notes.map(n=>n.id),[...ids]);
  assert.match(parts[0].diagnosis,/Uniform velocity 126/);
  assert.deepEqual(reconstructScore(p,naturalOptions,new Map()),[]);
});
test('ignore changes outside the sounding window while detecting crossing ramps and a single mid-note CC7 step',()=>{
  const t=fixture('plain').tracks[0],notes=t.notes.slice(0,8),last=notes.at(-1),end=last.start+last.duration;
  const state=(parameter,value,tick,curve='step')=>performanceControls({...t,automation:[{parameter,value,tick,curve}]},notes);
  assert.equal(state('expression',42,end).guarded.size,0);
  assert.equal(state('expression',42,end+50,'linear').moving,true);
  assert.equal(state('volume',20,0).guarded.size,0);
  assert.equal(state('volume',20,end-1).moving,true);
  assert.equal(state('pressure',0,4,'smooth').guarded.size,0);
  assert.equal(state('modulation',40,4).moving,true);
});
test('section overrides protect only their source window, including repeated placements',()=>{
  const p=fixture('plain'),t=p.tracks[0],start=t.notes[4].start;
  const cc=[{parameter:'expression',value:38,tick:0,curve:'step'}];
  t.sections=[{id:'a',start:0,duration:start},{id:'b',start,sourceStart:0,duration:start,automation:cc},
    {id:'c',start:start*2,sourceStart:start,duration:start}];
  const r=plan(p);
  assert.deepEqual(r.notes.map(d=>d.id),t.notes.slice(4).map(n=>n.id));
  assert.equal(r.controllerVelocity,false);
});

test('a selected legacy import inside a mixed track can be reviewed without changing the rest',()=>{
  const p=fixture('setup'),t=p.tracks[0];
  const passage=t.notes.slice(4,51);
  for(const n of passage)n.writtenControl=true;
  const scoped=notes=>plan(p,{},new Map([[t.id,new Set(notes.map(n=>n.id))]]));
  assert.deepEqual(scoped(passage).notes.map(n=>n.id),passage.map(n=>n.id));
  assert.deepEqual(scoped([passage[0]]).notes,[]);
  delete t.automation;
  assert.equal(scoped(passage).notes.length,passage.length);
  scoped(passage).notes.forEach(onlyVelocity);
});
