const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,createProject,makeNote,PPQ}=load('core/project');
const {quickActions}=load('core/articulation');
const {withSustained,defaultSustained}=load('core/sustained');
const {buildPlan,expressionTail}=load('audio/plan');
const {bareProject,normalSoundFont}=load('audio/soundfont-comparison');
const {auditionStroke,replacesSample}=load('audio/articulation');
const {gesturePhase,gestureDepth}=load('audio/gesture-voice');
const {installSampleContours}=load('audio/sample-contour');
const {shapeVoices}=load('audio/voice-touch');
const {SustainedModel}=load('audio/sustained-model');

function phrase(program=73,instrument='Flute'){
  const p=createProject();
  p.bars=1;p.bpm=120;
  const t=p.tracks[0];
  t.instrument=gm(program,instrument);
  t.notes=[60,62,64,69].map((key,i)=>({
    ...makeNote(key,i*PPQ,PPQ,87),inferredAction:'Carry the line',
    actions:{...quickActions(),expression:{family:'flute',attack:i===2?'Tongue':'Breath',legato:i>0,
      vibrato:12,tremolo:9,onset:70,span:420,rate:5.2,curve:'smooth',
      ...(i===3&&{release:'gradual',releaseMs:215})}}
  }));
  return p;
}
const attacks=p=>buildPlan(p).events.filter(e=>e.on);
test('The phrase has a shared modulation clock and an audible sample release with models off',()=>{
  const p=phrase(),before=JSON.stringify(p),plan=buildPlan(p);
  const hits=plan.events.filter(e=>e.on);
  assert.equal(hits.length,4);
  const motion=hits.map(e=>e.touch.gesture);
  assert.deepEqual(motion.map(g=>g.from),[undefined,60,62,64]);
  assert.ok(motion[2].carry>motion[1].carry&&motion[1].carry>motion[0].carry);
  assert.ok(hits.every(e=>!e.stroke));
  assert.equal(gestureDepth(motion[0],.06),0);
  assert.ok(gestureDepth(motion[0],.12)<gestureDepth(motion[0],.31));
  assert.ok(gestureDepth(motion[0],.47)<gestureDepth(motion[0],.31));
  assert.ok(Math.abs(gesturePhase(motion[1],0)-gesturePhase(motion[0],.5))<1e-10);
  assert.ok(Math.abs(expressionTail(plan)-.215)<1e-9);
  const g=new Int16Array(60);
  g[6]=2;g[13]=3;
  const voice={generators:g,loopStart:0,sample:{sampleRate:44100}};
  const shaped=shapeVoices([voice],{touch:hits[3].touch,attenuation:0})[0].generators;
  assert.equal(shaped[38],Math.round(1200*Math.log2(.215)));
  assert.equal(shaped[6],2);assert.equal(shaped[13],3);
  assert.equal(g[38],0);
  assert.ok(normalSoundFont(plan).events.every(e=>!e.touch?.gesture&&!e.sampleTail&&!e.stroke));
  assert.ok(attacks(bareProject(p)).every(e=>!e.touch?.gesture&&!e.stroke));
  assert.equal(JSON.stringify(p),before);
});
test('Humanized starts advance the clock by the time the player actually spent on the preceding note',()=>{
  const p=phrase();
  p.tracks[0].feel={timing:18,velocity:0,pitch:0,tone:0,start:0,attack:0,decay:0,release:0};
  const events=attacks(p);
  for(let i=1;i<events.length;i++){
    const a=events[i-1],b=events[i];
    assert.ok(Math.abs(gesturePhase(a.touch.gesture,b.time-a.time)-gesturePhase(b.touch.gesture,0))<1e-10);
  }
});
test('A rest, protected predecessor, simultaneous attack or changed family cannot become an inferred slide',()=>{
  for(const change of [
    t=>t.notes[0].duration=PPQ/2,
    t=>t.notes[0].protected=true,
    t=>t.notes.push(makeNote(57,0,PPQ,87)),
    t=>t.instrument=gm(0,'Piano')
  ]){
    const p=phrase(),t=p.tracks[0];
    t.notes[1].actions.transition='slide';
    change(t);
    const e=attacks(p).find(e=>e.key===62);
    assert.equal(e.touch?.gesture?.from,undefined);
    assert.ok(!e.touch?.gesture?.phase);
  }
});
test('Inferred fret actions do not start a model. A written action keeps its existing route',()=>{
  const p=phrase(33,'Finger Bass'),t=p.tracks[0];
  for(const [i,n] of t.notes.entries()) {
    n.key-=24;
    n.actions=quickActions(i%2?'slide':'finger');
  }
  const inferred=attacks(p),n=t.notes[1];
  assert.ok(inferred.every(e=>!e.stroke&&e.touch?.gesture));
  assert.equal(inferred[1].touch.gesture.from,t.notes[0].key);
  assert.equal(auditionStroke(t,n.key,n.velocity,undefined,undefined,n.actions,n),undefined);
  for(const hit of t.notes)delete hit.inferredAction;
  assert.ok(replacesSample(attacks(p)[1].stroke));
  assert.ok(auditionStroke(t,n.key,n.velocity,undefined,undefined,n.actions,n));
});
function oscillator(gesture,block){
  let angle=0,active={key:62,gesture},min=Infinity,max=0;
  const osc={process(count,ratio,out){
    min=Math.min(min,ratio);max=Math.max(max,ratio);
    for(let i=0;i<count;i++){out[i]=Math.sin(angle);angle+=ratio*.15;}
    return true;
  }};
  const voice={oscillators:{linear:osc,cubic:osc}};
  const pool={assignVoice:()=>voice};
  installSampleContours(pool,16000,()=>active);
  const render=()=>{
    angle=0;
    const o=pool.assignVoice().oscillators.linear;
    const data=new Float32Array(8000);
    for(let i=0;i<data.length;i+=block){
      const samples=data.subarray(i,i+block);
      assert.ok(o.process(samples.length,1,samples));
    }
    return data;
  };
  const data=render();active=undefined;
  const clean=render();
  return {data,clean,min,max};
}
const energy=x=>x.reduce((s,v)=>s+v*v,0);
test('Sample vibrato and tremolo develop inside the gate, remain block-independent and leave reused voices clean',()=>{
  const g=attacks(phrase())[1].touch.gesture;
  const a=oscillator(g,128),b=oscillator(g,97);
  assert.deepEqual(a.data,b.data);
  assert.ok(a.min<.997&&a.max>1.003&&a.data.every(Number.isFinite));
  assert.ok(energy(a.data)>.65*energy(a.clean)&&energy(a.data)<energy(a.clean));
  assert.deepEqual(a.clean,oscillator(undefined,256).data);
  const slide=oscillator({...g,actions:{...quickActions('slide'),expression:{span:90}}},63);
  assert.ok(Math.abs(slide.min-2**(-2/12))<1e-10&&slide.max===1);
  const muted=oscillator({...g,actions:{...quickActions(),mute:'light',expression:{delay:290,fade:110}}},127);
  assert.ok(energy(muted.data.slice(-800))<.4*energy(muted.clean.slice(-800)));
});
test('An enabled sustained model retains the bank through linked notes, with predictable rendering across block sizes',()=>{
  const p=phrase();
  p.tracks[0]=withSustained(p.tracks[0],{...defaultSustained('flute'),blend:31});
  const events=attacks(p);
  assert.ok(events.every(e=>e.stroke.inferred&&!replacesSample(e.stroke)));
  assert.ok(replacesSample({...events[1].stroke,inferred:undefined}));
  assert.ok(replacesSample({...events[1].stroke,sustained:{...events[1].stroke.sustained,blend:100}}));
  const ch={midiControllers:new Int16Array(128),systemParameters:{gain:1,isMuted:false,fineTune:0},
    midiParameters:{pressure:0,pitchWheel:8192,pitchWheelRange:12}};
  const cc=ch.midiControllers;
  cc[7]=12800;cc[11]=16256;cc[10]=8192;cc[74]=9600;
  const render=block=>{
    const model=new SustainedModel(16000),slots=new Map();
    const out=[[new Float32Array(32000),new Float32Array(32000)]];
    let frame=0;
    for(const e of events){
      model.press(0,e.key,e.velocity,e.stroke,e.touch);
      const end=frame+8000;
      while(frame<end){
        const n=Math.min(block,end-frame);
        model.render([ch],1,slots,out,frame,n);frame+=n;
      }
      model.lift(0,e.key);
    }
    return out[0][0];
  };
  const wave=render(128);
  assert.ok(wave.every(Number.isFinite)&&energy(wave)>.01);
  assert.deepEqual(wave,render(113));
});
