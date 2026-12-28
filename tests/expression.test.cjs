const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=name=>require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'),name));
const {gm,createProject,makeNote,parseProject,PPQ}=load('core/project');
const {quickActions,readActions}=load('core/articulation');
const {attacks}=load('core/expression');
const {defaultSustained,SUSTAINED,withSustained,timbreKeys}=load('core/sustained');
const {changeFamily,familyOf,frettedPreset}=load('core/modelling');
const {defaultStruck}=load('core/struck');
const {pickupPreset,defaultVibration}=load('core/physical');
const {DEFAULT_ARTICULATION}=load('core/articulation');
const {SustainedModel}=load('audio/sustained-model');
const {StruckModel}=load('audio/struck-model');
const {buildPlan,expressionTail}=load('audio/plan');
const {replacesSample}=load('audio/articulation');
const {velocityProject}=load('audio/velocity-test');
const {exportMidi}=load('export/midi');
const {parseMidi}=load('core/import/midi');
const {exportMusicXml}=load('export/musicxml');
const {parseMusicXml}=load('core/import/musicxml');
global.DOMParser=require('@xmldom/xmldom').DOMParser;

function fixture(family){
  const p=createProject();
  p.bars=1;p.bpm=120;
  const t=withSustained(changeFamily(p.tracks[0],family),{...defaultSustained(family),blend:100});
  t.notes=[makeNote(57,0,PPQ,97),makeNote(60,PPQ,PPQ,100)];
  t.notes[1].actions={...quickActions(),transition:'slide',expression:{family,attack:attacks[family][0],vibrato:29,tremolo:17,span:167,onset:30,curve:'smooth'}};
  p.tracks=[t];
  return p;
}
function render(stroke,block=128,key=57) {
  const model=stroke.struck?new StruckModel(44100):new SustainedModel(44100);
  const channel={midiControllers:new Int16Array(128),systemParameters:{gain:1,isMuted:false,fineTune:0},
    midiParameters:{pressure:0,pitchWheel:8192,pitchWheelRange:12}};
  const cc=channel.midiControllers;
  cc[7]=12800;cc[11]=16256;cc[10]=8192;cc[74]=9600;
  const out=[[new Float32Array(22050),new Float32Array(22050)]];
  const slots=new Map();
  model.press(0,key,104,stroke);
  let frame=0;
  for(const end of [12200,22050]){
    for(;frame<end;){
      const size=Math.min(block,end-frame);
      model.render([channel],1,slots,out,frame,size); frame+=size;
    }
    model.lift(0,key);
  }
  return out[0][0];
}
function power(data){return data.reduce((v,x)=>v+x*x,0);}
function delta(a,b){return power(a.map((x,i)=>x-b[i]));}

test('sustained family profiles, expression, pickup circuits and delayed mutes round-trip in all editable formats',()=>{
  const p=fixture('brass');
  const bass=changeFamily(createProject().tracks[0],'bass',gm(33,'Finger Bass'));
  bass.articulation={...DEFAULT_ARTICULATION,physical:{...frettedPreset('bass'),vibration:defaultVibration(),electronics:pickupPreset('double')}};
  bass.notes=[{...makeNote(43,0,PPQ,105),articulation:'slap',actions:{...quickActions('slap'),mute:'palm',
    expression:{delay:80,pressure:90,fade:15,curve:'snap',release:'gradual',releaseMs:81}}}];
  p.tracks.push(bass);
  const clean=parseProject(JSON.stringify(p));
  assert.deepEqual(clean.tracks[1].notes,bass.notes);
  for(const [write,read] of [[exportMidi,parseMidi],[exportMusicXml,parseMusicXml]])
    assert.deepEqual(read(write(clean,true)).embeddedProject,clean);
  const invalid=structuredClone(p);invalid.tracks[0].modelling.sustained.brass.noise=999;
  assert.throws(()=>parseProject(JSON.stringify(invalid)));
  for(const field of [{span:Infinity},{vibrato:-2},{rate:99},{release:'stuck'},{attack:'Pick',family:'flute'},{family:'__proto__',attack:'Bow'}])
    assert.throws(()=>readActions({...quickActions(),expression:field}));
  assert.throws(()=>readActions({...quickActions('slap'),expression:{family:'bowed',attack:'Bow'}}));
});
test('all seven continuous exciters are seeded, audible, family-specific and independent of block size',()=>{
  const powers=new Set();
  for(const family of SUSTAINED){
    const p=fixture(family),t=p.tracks[0];
    const [one,two]=buildPlan(p).events.filter(x=>x.on);
    assert.equal(two.stroke.from,57);
    assert.equal(two.stroke.expression.vibrato,29);
    const signal=render(one.stroke),rms=power(signal);
    assert.ok(rms>.001 && rms<3000, family);
    assert.deepEqual(signal,render(one.stroke,71));
    powers.add(rms);
    for(const k of timbreKeys){
      const other=render({...one.stroke,sustained:{...one.stroke.sustained,[k]:93}});
      assert.ok(delta(signal,other)>1e-10,family+' '+k);
    }
    assert.ok(delta(signal,render({...one.stroke,expression:{family,attack:attacks[family][1]}}))>.00001);
    const model=velocityProject(t,57,'normal','model',false,2);
    const sample=velocityProject(t,57,'normal','sample',false,2);
    assert.equal(buildPlan(model).events.find(x=>x.on).stroke.sustained.blend,100);
    assert.equal(buildPlan(sample).events.find(x=>x.on).stroke,undefined);
    assert.equal(familyOf(changeFamily(changeFamily(t,'bass'),family)),family);
  }
  assert.equal(powers.size,SUSTAINED.length);
});
test('changing a cymbal release from ringing to choke affects only audio after the written gate',()=>{
  const s={struck:{...defaultStruck('drums'),blend:100},duration:.3,seed:10,stringId:'kit',expression:{attack:'Strike',family:'drums',release:'ring'}};
  const ring=render(s,128,49);
  const choke=render({...s,expression:{...s.expression,release:'choke'}},128,49);
  assert.deepEqual(ring.slice(0,12200),choke.slice(0,12200));
  assert.ok(power(ring.slice(14000))>1e-7 && power(choke.slice(14000))<1e-8);
});
test('linked notes and a ringing release keep exact gates, output tails and separate note gestures',()=>{
  const p=fixture('bowed');
  const t=p.tracks[0];
  const a=t.notes[1].actions;
  a.expression.release='ring';
  t.modelling.sustained.bowed.blend=35;
  const plan=buildPlan(p);
  assert.equal(plan.end,2); assert.equal(plan.events.at(-1).time,1);
  assert.ok(expressionTail(plan)>=2.5);
  assert.equal(replacesSample(plan.events[0].stroke),false);
  assert.equal(replacesSample(plan.events.at(-1).stroke),true);
  t.modelling.sustained.bowed.enabled=false;
  assert.equal(expressionTail(buildPlan(p)),0);
  assert.ok(buildPlan(p).events.every(e=>!e.stroke));
});
test('64-voice budget stays finite with dense attacks, controller pitch, release and channel clear',()=>{
  const model=new SustainedModel(44100);
  const stroke=buildPlan(fixture('voice')).events[0].stroke;
  const ch={midiControllers:new Int16Array(128).fill(12700),systemParameters:{gain:1,isMuted:false,fineTune:150},
    midiParameters:{pressure:127,pitchWheel:13990,pitchWheelRange:12}};
  const out=[[new Float32Array(1024),new Float32Array(1024)]];
  for(let i=0;i<256;i++)model.press(i%2,i%128,127,{...stroke,seed:i+1,sustained:{...stroke.sustained,drive:100}});
  assert.equal(model.size,64);
  model.render([ch,ch],1,new Map(),out,0,1024);
  assert.ok(out[0].every(side=>side.every(Number.isFinite)&&power(side)>0));
  model.clear(1); assert.equal(model.size,32);
  model.clear(0); assert.equal(model.size,0);
});
test('live player controls update only the planned copy and remain safe to undo',()=>{
  const {canApplySoundHistory}=load('ui/sound-history');
  const p=fixture('flute'),t=p.tracks[0],s=t.modelling.sustained.flute;
  const plan=buildPlan(p,true);
  const target=plan.sustained.get(t.id);
  assert.notEqual(target,s);
  target.noise=13;
  assert.equal(plan.events.find(e=>e.on).stroke.sustained.noise,13);
  assert.notEqual(s.noise,13);
  assert.equal(canApplySoundHistory(p,{...p,tracks:[withSustained(t,target)]}),true);
  assert.equal(canApplySoundHistory(p,{...p,tracks:[withSustained(t,{...target,enabled:false})]}),false);
});
test('a ringing string is left alone where possible, but a pinned string or connected gesture wins',()=>{
  const p=createProject(),t=p.tracks[0];
  t.instrument=gm(33,'Electric Bass (finger)');
  t.notes=[{...makeNote(43,0,PPQ/2,80),actions:{...quickActions('pop'),expression:{release:'ring'}}},
    {...makeNote(45,PPQ/2,PPQ/2,95),articulation:'pick'}];
  const played=()=>buildPlan(p).events.filter(e=>e.on).map(e=>e.stroke);
  let [a,b]=played();
  assert.notEqual(a.stringId,b.stringId);
  t.notes[1].fingering={string:0};
  assert.equal(played()[1].stringId,a.stringId);
  delete t.notes[1].fingering;
  t.notes[1].actions={...quickActions('finger'),expression:{legato:true}};
  assert.equal(played()[1].from,43);
});
test('expression data rejects impossible gestures even when imported directly',()=>{
  for(const a of [
    {...quickActions('dead'),expression:{harmonic:75}},
    {...quickActions('finger'),transition:'bend',expression:{family:'drums',attack:'Brush'}},
    {...quickActions('pop'),expression:{growl:20}},
    {...quickActions('finger'),expression:{family:'brass',attack:'Breath',release:'finger'}}
  ]) assert.throws(()=>readActions(a));
});
