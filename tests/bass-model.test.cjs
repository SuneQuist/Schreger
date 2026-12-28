const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=name=>require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'),name));
const {buildPlan}=load('audio/plan');
const {BassModel}=load('audio/bass-model');
const {createProject,makeNote,PPQ}=load('core/project');
const {DEFAULT_ARTICULATION,ARTICULATIONS}=load('core/articulation');
const {activeStroke,replacesSample}=load('audio/articulation');
const {shapeVoices}=load('audio/voice-touch');
const {windowEvents}=load('audio/transport');
const rate=44100;
function controls() {
  const cc=new Int16Array(128);
  cc[7]=12800; cc[10]=8192; cc[11]=16256; cc[74]=9600;
  return {midiControllers:cc,systemParameters:{gain:1,isMuted:false,fineTune:0},
    midiParameters:{pitchWheel:8192,pitchWheelRange:48,pressure:0}};
}
function gesture(kind='slap',params={}) {
  return {kind,open:33,fret:12,seed:1234,duration:.5,stringId:'a',
    settings:{...DEFAULT_ARTICULATION,blend:100,...params}};
}
function render(model,n=22050,ch=controls(),block=128) {
  const slots=new Map();
  const out=[[new Float32Array(n),new Float32Array(n)]];
  for(let i=0;i<n;i+=block) model.render([ch],1,slots,out,i,Math.min(block,n-i));
  return out[0][0];
}
function sample(stroke,velocity=100,ch=controls(),block=128){
  const model=new BassModel(rate);
  model.press(0,45,velocity,stroke);
  return render(model,22050,ch,block);
}
function power(data,start=0,end=data.length){
  let sum=0;
  for(let i=start;i<end;i++) sum+=data[i]*data[i];
  return Math.sqrt(sum/(end-start));
}
function hz(data,lo=0,hi=data.length){
  const xs=[];
  for(let i=lo+1;i<hi;i++) if(data[i-1]<0&&data[i]>=0)xs.push(i);
  return rate*(xs.length-1)/(xs.at(-1)-xs[0]);
}
test('Every gesture has a distinct finite signal. Normal, bypass, zero blend and zero velocity are silent on the model bus',()=>{
  const energies=new Set();
  for(const {id} of ARTICULATIONS){
    const signal=sample(gesture(id));
    const energy=power(signal);
    assert.ok(Number.isFinite(energy)&&energy<.15,id);
    if(id==='normal')assert.equal(energy,0);
    else {assert.ok(energy>.0005,id);energies.add(energy);}
  }
  assert.equal(energies.size,10);
  for(const g of [gesture('tap',{enabled:false}),gesture('dead',{blend:0}),{...gesture(),sampleOnly:true}]){
    assert.equal(power(sample(g)),0);
  }
  assert.equal(power(sample(gesture(),0)),0);
});
test('Strikes are invariant to processing block size and use deterministic variation',()=>{
  const s=gesture();
  assert.deepEqual(sample(s),sample(s,100,controls(),73));
  assert.notDeepEqual(sample(s),sample({...s,seed:987}));
  const fixed=gesture('pick',{variation:0});
  assert.deepEqual(sample(fixed),sample({...fixed,seed:9}));
  assert.notDeepEqual(sample(fixed),sample({...fixed,open:43,fret:2}));
  assert.ok(power(sample(s,120))>2*power(sample(s,36)));
});
test('Dead strikes decay rapidly, palm mute damps the sustain and position changes the spectrum',()=>{
  const dead=sample(gesture('dead')),mute=sample(gesture('palmMute')),finger=sample(gesture('finger'));
  assert.ok(power(dead,0,1800)>.005 && power(dead,9000)<.00001);
  assert.ok(power(mute,13000)<power(finger,13000)*.2);
  assert.ok(power(sample(gesture('finger',{damping:95})),13000)<power(finger,13000));
  assert.notDeepEqual(sample(gesture('finger',{position:80})),finger);
});
test('Model follows track gain, expression, pan and wheel without altering channel controls',()=>{
  const s=gesture('finger',{contact:0,buzz:0,friction:0});
  const ch=controls();
  const dry=sample(s,110,ch);
  assert.ok(Math.abs(hz(dry,6800)-110)<1);
  ch.midiParameters.pitchWheel=10240;
  assert.ok(Math.abs(hz(sample(s,110,ch),6800)-220)<1);
  for(const k of [7,11]){const silent=controls();silent.midiControllers[k]=0;assert.equal(power(sample(s,110,silent)),0);}
  ch.systemParameters.gain=0;assert.equal(power(sample(s,110,ch)),0);
  ch.systemParameters.gain=1;ch.midiControllers[10]=16256;
  assert.ok(power(sample(s,110,ch))<1e-10);
  assert.equal(ch.midiParameters.pitchWheel,10240);
});
test('A slide carries modal energy between pitches while an independent string keeps ringing',()=>{
  const model=new BassModel(rate);
  model.press(0,45,110,gesture('finger'));
  render(model,4700);
  model.lift(0,45);
  model.press(0,57,100,{...gesture('slide',{friction:0,legato:100,buzz:0}),from:45});
  assert.equal(model.size,1);
  const x=render(model,15435);
  const early=hz(x,200,3300), late=hz(x,9000);
  assert.ok(early>109&&early<170&&Math.abs(late-220)<2, String([early,late]));
  model.press(1,57,110,{...gesture('pop'),stringId:'b'});
  assert.equal(model.size,2);
  model.clear(1); assert.equal(model.size,1);
  model.lift(0,57); render(model,21000); assert.equal(model.size,0);
});
test('SoundFont shaping is per-voice. Dead notes and valid legato replace the sample and bypass leaves it untouched',()=>{
  const source={generators:new Int16Array(60)};
  source.generators[8]=13000;
  const g=gesture('palmMute',{blend:52});
  const [shaped]=shapeVoices([source],{stroke:g,attenuation:0});
  assert.ok(shaped.generators[8]<source.generators[8]&&shaped.generators[48]>0);
  assert.equal(source.generators[48],0);
  assert.ok(replacesSample(gesture('dead',{blend:5})));
  assert.ok(replacesSample({...gesture('hammer',{blend:65}),from:41}));
  assert.ok(!replacesSample(g));
  g.settings.enabled=false;
  assert.deepEqual(shapeVoices([source],{stroke:g,attenuation:0}),[source]);
});
test('Sixteenth triplets keep exact tick times through playback, editable velocity layers and windowing',()=>{
  const p=createProject(),t=p.tracks[0];p.bpm=137;
  t.notes=Array.from({length:24},(_,i)=>({...makeNote(40,i*PPQ/6,PPQ/6,99),articulation:'dead'}));
  const live=buildPlan(p,true), offline=buildPlan(p);
  assert.deepEqual(live.events.map(e=>e.stroke),offline.events.map(e=>e.stroke));
  const on=live.events.filter(e=>e.on);
  assert.equal(on.length,24);
  for(const [i,e] of on.entries()) assert.ok(Math.abs(e.time-i*10/137)<1e-12);
  const seek=windowEvents(live.events,on[5].time+.001,on[10].time);
  assert.equal(seek[0].stroke.seed,on[5].stroke.seed);
  live.articulations.get(t.id).enabled=false;
  assert.equal(activeStroke(on[0].stroke),false);
  assert.ok(activeStroke(offline.events[0].stroke));
  assert.equal(t.articulation,undefined);
});
test('Reusing a string damps an overlapping note without editing the score or truncating a different string',()=>{
  const p=createProject(),t=p.tracks[0];p.bpm=120;
  t.notes=[[40,0,2],[48,0,0],[44,480,2]].map(([key,start,string],i)=>({
    ...makeNote(key,start,960,90),fingering:{string},articulation:i===2?'hammer':'finger'}));
  const plan=buildPlan(p);
  assert.equal(plan.events.find(e=>e.key===40&&!e.on).time,.25);
  assert.equal(plan.events.find(e=>e.key===48&&!e.on).time,.5);
  assert.equal(plan.events.find(e=>e.key===44&&e.on).stroke.from,40);
  assert.equal(t.notes[0].duration,960);
  t.articulation={...DEFAULT_ARTICULATION,enabled:false};
  assert.equal(buildPlan(p).events.find(e=>e.key===40&&!e.on).time,.5);
  t.instrument.isDrum=true;
  assert.ok(buildPlan(p).events.every(e=>!e.stroke));
});
