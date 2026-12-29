const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = name => require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'), name));
const { createProject, makeNote, parseProject, PPQ } = load('core/project');
const { FAMILIES } = load('core/families');
const { readContour, resolvedContour, contourKnobs, contourValue, setContour } = load('core/contour');
const { ContourVoice } = load('audio/contour-voice');
const { matchFields, panelLock, isLocked } = load('audio/match-fields');
const { matchReference, applyMatch, clearNoteAdjustments } = load('audio/match-reference');
const { buildPlan } = load('audio/plan');
const { objectiveKeys } = load('audio/match-objectives');

function fixture() {
  const song=createProject(), t=song.tracks[0];
  t.notes=[makeNote(69,0,PPQ,80),makeNote(69,PPQ,PPQ,86)];
  return song;
}
test('all instrument families offer the same sample-compatible shaping offsets when no model is active',()=>{
  for (const {id} of FAMILIES) {
    const [t]=fixture().tracks;
    t.modelling={override:id};
    for (const scope of ['notes','instrument','combined']) {
      const fields=matchFields(t,'deep',scope).filter(f=>f.id.startsWith('contour.'));
      assert.deepEqual(fields.map(f=>f.id),contourKnobs.filter(k=>!k.key.startsWith('model') &&
        !['String modes','Late modes'].includes(k.group) && !['ringMotion','ringSidebands'].includes(k.key))
        .map(k=>'contour.'+k.key),id);
      assert.ok(fields.every(f=>f.note && isLocked(f,[panelLock('Shaping')])));
    }
    assert.ok(!matchFields(t,'quick','instrument').some(f=>f.id.startsWith('contour.')));
  }
});
test('absolute time controls and per-note time offsets round trip separately',()=>{
  const song=fixture(),t=song.tracks[0];
  const k=contourKnobs.find(k=>k.key==='transition');
  t.contour=setContour({air:6},k,45);
  t.notes[0].contour=setContour({air:3},k,13,contourValue(k,t.contour));
  assert.deepEqual(t.notes[0].contour,{air:3,transition:-32});
  const [u]=parseProject(JSON.stringify(song)).tracks;
  assert.deepEqual(resolvedContour(u.contour,u.notes[0].contour),{air:9,transition:13});
  assert.equal(contourValue(k,{transition:20},u.notes[0].contour),k.min);
  assert.equal(setContour(undefined,k,29,29),undefined);
  assert.equal(readContour({air:0,transition:29,unknown:1}),undefined);
  assert.equal(resolvedContour({transition:99}),undefined);
  assert.throws(()=>readContour({air:21}));
  assert.throws(()=>readContour({gain2:Infinity},true));
  assert.throws(()=>readContour({transition:-200},true));
});
test('repeated pitch lookahead reserves a neutral first attack and local edits never touch protected notes',()=>{
  const song=fixture(),t=song.tracks[0];
  t.notes[1].contour={air:6};
  const notes=buildPlan(song,true).events.filter(e=>e.on);
  assert.equal(notes.length,2);
  assert.ok(notes[0].touch);
  assert.equal(notes[0].touch.contour,undefined);
  assert.equal(notes[1].touch.contour.air,6);
  t.notes[0].protected=true; t.notes[0].contour={air:1};
  const u=clearNoteAdjustments(t,t.notes.map(n=>n.id));
  assert.equal(u.notes[0],t.notes[0]);
  assert.equal(u.notes[1].contour,undefined);
});

const rate=48000;
function samples(settings,hz=7500,key=69,fs=rate) {
  const v=new ContourVoice(fs,key,settings);
  return Float64Array.from({length:fs/2},(_,i)=>v.process(.1*Math.sin(2*Math.PI*hz*i/fs)));
}
function energy(x,ms,end) {
  return x.subarray(ms*48,end*48).reduce((a,b)=>a+b*b,0);
}
test('layer trims follow a smooth 40 to 80 ms handoff independently at every rate',()=>{
  const gains={sampleAttack:5,sampleSustain:-8,modelAttack:-7,modelSustain:3};
  for(const fs of [8000,44100,48000,96000]) for(const layer of ['sample','model']) {
    const v=new ContourVoice(fs,43,gains,undefined,90,undefined,layer);
    const a=10**(gains[layer+'Attack']/20),b=10**(gains[layer+'Sustain']/20);
    const values=Float64Array.from({length:fs/10},()=>v.process(1));
    assert.equal(values[0],a);
    assert.ok(Math.abs(values[fs*.04]-a)<1e-10);
    assert.ok(Math.abs(values[fs*.06]-(a+b)/2)<1e-10);
    assert.ok(Math.abs(values[fs*.08]-b)<1e-10);
    assert.equal(values.at(-1),b);
  }
  assert.equal(new ContourVoice(rate,43,{sampleAttack:9}).process(.1),.1);
  assert.equal(new ContourVoice(rate,43,{modelAttack:9},undefined,90,undefined,'sample').process(.1),.1);
});
test('layer trims round-trip instrument and note offsets with neutral defaults',()=>{
  const song=fixture(),t=song.tracks[0];
  const k=contourKnobs.find(k=>k.key==='sampleAttack');
  t.contour={sampleAttack:7,modelSustain:-2};
  t.notes[0].contour=setContour({modelSustain:6},k,-7,t.contour.sampleAttack);
  const loaded=parseProject(JSON.stringify(song));
  const [a,b]=buildPlan(loaded,true).events.filter(e=>e.on).map(e=>e.touch.contour);
  assert.deepEqual(a,{sampleAttack:-7,modelSustain:4});
  assert.deepEqual(b,{sampleAttack:7,modelSustain:-2});
  assert.equal(readContour({modelAttack:0,sampleAttack:0}),undefined);
  assert.throws(()=>readContour({sampleSustain:9.1}));
});
test('two brightness stages separate initial contact from sustained treble',()=>{
  const dry=samples({}),hit=samples({strike:12,fast:10}),body=samples({air:12,transition:37,slow:140});
  assert.ok(energy(hit,0,4)>4*energy(dry,0,4));
  assert.ok(energy(hit,80,120)<1.02*energy(dry,80,120));
  assert.ok(energy(body,0,4)<1.05*energy(dry,0,4));
  assert.ok(energy(body,60,100)>3*energy(dry,60,100));
  assert.ok(energy(body,400,440)<1.2*energy(dry,400,440));
});
test('individual partial shifts, damping and energy transfer follow the input',()=>{
  const dry=samples({},440), muted=samples({bloom1:-12},440),boost=samples({gain1:8},440);
  assert.ok(energy(muted,80,130)<.12*energy(dry,80,130));
  assert.ok(energy(boost,80,130)>5*energy(dry,80,130));
  const power=(x,f)=>{
    let a=0,b=0;
    for(let i=4800;i<x.length;i++){
      a+=x[i]*Math.cos(2*Math.PI*f*i/rate);
      b+=x[i]*Math.sin(2*Math.PI*f*i/rate);
    }
    return Math.hypot(a,b);
  };
  const detuned=samples({tune1:10},440);
  assert.ok(power(detuned,440*2**(10/1200))>5*power(detuned,440));
  assert.ok(power(samples({transfer:80},440),880)>.4*power(dry,440));
  for (const fs of [8000,44100,48000,96000]) {
    const max=Object.fromEntries(contourKnobs.map(k=>[k.key,k.max]));
    assert.ok(samples(max,0,36,fs).every(x=>x===0));
    assert.ok(samples(max,1340,88,fs).every(Number.isFinite));
  }
});
test('Deep can isolate a single contour, respect other locks and preserve the original project',async()=>{
  const song=fixture(), t=song.tracks[0];
  t.notes.length=1;
  t.notes[0].contour={gain2:1,air:2};
  const original=structuredClone(song);
  const clip=air=>{
    const v=new ContourVoice(rate,69,{air});
    const left=Float32Array.from({length:7200},(_,i)=>v.process(.22*Math.sin(2*Math.PI*440*i/rate)+.05*Math.sin(2*Math.PI*6800*i/rate)));
    return {left,right:left,rate};
  };
  const scope='notes', depth='deep';
  const locked=matchFields(t,depth,scope).filter(f=>f.id!=='contour.air').map(f=>f.id);
  const base={scope,depth,locked,session:song,seconds:.15,signal:new AbortController().signal,
    before:clip(2),reference:clip(11),render:async s=>clip(s.tracks[0].notes[0].contour.air)};
  const off=Object.fromEntries(objectiveKeys.map(k=>[k,0]));
  await assert.rejects(matchReference({...base,priorities:off}),/priority/);
  const r=await matchReference({...base,priorities:{...off,brightness:100}});
  assert.equal(r.error,r.components.brightness);
  assert.ok(r.error<r.initialError);
  const next=applyMatch(t,r.patch);
  assert.equal(next.notes[0].contour.gain2,1);
  assert.equal(next.notes[0].contour.air,11);
  assert.equal(next.contour,undefined);
  assert.equal(next.notes[0].noteColour,undefined);
  assert.deepEqual(song,original);
  const old={profile:'bass:material',offsets:{hardness:3}};
  t.notes[0].noteColour=old;
  const again=await matchReference({...base,priorities:{...off,brightness:100}});
  const moved=applyMatch(t,again.patch);
  assert.deepEqual(moved.notes[0].noteColour,old);
  assert.equal(moved.notes[0].contour.air,11);
});
