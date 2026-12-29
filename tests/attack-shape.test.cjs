const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {ContourVoice}=load('audio/contour-voice');
const {AttackShape}=load('audio/attack-shape');
const {readContour,resolvedContour,setContour,contourKnobs}=load('core/contour');
const {createProject,makeNote,parseProject}=load('core/project');
const {BassModel}=load('audio/bass-model');
const {newStringModel}=load('core/modelling');
const {DEFAULT_ARTICULATION}=load('core/articulation');

const rate=48000;
const settings={lowStart:.8,lowBody:-.3,midFront:3.5,airFront:-2};
const tone=(i,hz)=>Math.cos(2*Math.PI*hz*i/rate);
const signal=i=>.1*tone(i,100)+.04*tone(i,200)+.02*tone(i,3200)+.015*tone(i,9000);
function voice(s,fn=signal,layer='model',offset=0,fs=rate,key=43) {
  const v=new ContourVoice(fs,key,s,undefined,89,undefined,layer,key,offset);
  return Float64Array.from({length:Math.ceil(.25*fs)},(_,i)=>v.process(fn(i)));
}
function level(x,start,end) {
  const seg=x.subarray(start*48,end*48);
  return 10*Math.log10(seg.reduce((a,b)=>a+b*b,0)/seg.length);
}

test('phase-only offsets survive project loading, cancellation and range checks',()=>{
  const song=createProject(),t=song.tracks[0],n=makeNote(43,0,240,92);
  t.notes=[n];
  t.contour={lowBody:.5};
  const knob=contourKnobs.find(k=>k.key==='lowBody');
  n.contour=setContour(undefined,knob,-.4,.5);
  assert.deepEqual(n.contour,{lowBody:-.9});
  const track=parseProject(JSON.stringify(song)).tracks[0];
  assert.deepEqual(resolvedContour(track.contour,track.notes[0].contour),{lowBody:-.4});
  assert.equal(resolvedContour({lowStart:.1},{lowStart:-.1}),undefined);
  assert.throws(()=>readContour({lowStart:1.01}));
  assert.throws(()=>readContour({lowBody:Infinity}));
  assert.throws(()=>readContour({airFront:-7}));
  assert.throws(()=>readContour({midFront:13},true));
});

test('legacy contour bypass is exact, phase starts causally and every correction expires',()=>{
  const legacy={h2Body:2,h2Late:-1,strike:2,phase1:16,settle2:3};
  const zero={lowStart:0,lowBody:0,midFront:0,airFront:0};
  assert.equal(AttackShape.create(rate,98,{...legacy,...zero}),undefined);
  const old=voice(legacy);
  assert.deepEqual(old,voice({...legacy,...zero}));
  assert.deepEqual(old.subarray(240*48),voice({...legacy,...settings}).subarray(240*48));
  assert.deepEqual(voice(settings),voice(settings,signal,'sample'));
  const pulse=voice(settings,i=>i===143?.23:0);
  assert.ok(pulse.subarray(0,143).every(x=>x===0));
  assert.notEqual(pulse[143],0);
  assert.deepEqual(voice({lowBody:.6}).slice(0,40*48),voice({}).slice(0,40*48));
  for (const fs of [8000,16000,44100,48000,96000,192000])for (const key of [0,127]) {
    const max={lowStart:1,lowBody:-.6,midFront:6,airFront:6};
    assert.ok(voice(max,()=>0,'model',0,fs,key).every(x=>x===0));
    assert.ok(voice(max,signal,'model',0,fs,key).every(Number.isFinite));
  }
});

test('mid and treble timing have independent, opposite attack lobes on the delivered clock',()=>{
  for(const [knob,hz,other] of [['midFront',3200,9000],['airFront',9000,3200]]) {
    const dry=voice({},i=>tone(i,hz));
    const wet=voice({[knob]:4},i=>tone(i,hz));
    assert.ok(level(wet,10,15)-level(dry,10,15)>3.94);
    assert.ok(level(wet,27,31)-level(dry,27,31)<-1.94);
    assert.deepEqual(wet.slice(40*48),dry.slice(40*48));
    const bleed=voice({[knob]:4},i=>tone(i,other));
    assert.ok(level(bleed,10,15)-level(voice({},i=>tone(i,other)),10,15)<1);
    const delayed=voice({[knob]:4},i=>tone(i,hz),'model',16*48);
    assert.ok(level(delayed,11,15)-level(dry,11,15)<-1.94);
    assert.deepEqual(delayed.slice(24*48),dry.slice(24*48));
  }
});

test('low body rotates H1 and H2 in proportion to frequency and preserves their settled levels',()=>{
  const root=100;
  for(const ms of [-.35,.35])for(const h of [1,2]) {
    const shape=AttackShape.create(rate,root,{lowBody:ms});
    const hz=root*h;
    let x=0,y=0;
    for(let i=0;i<85*48;i++) {
      const sample=shape.process(tone(i,hz),i);
      if(i>=75*48) {
        x+=sample*tone(i,hz);
        y-=sample*Math.sin(2*Math.PI*hz*i/rate);
      }
    }
    const phase=Math.atan2(y,x);
    assert.ok(Math.abs(phase-2*Math.PI*hz*ms/1000)<.01);
    assert.ok(Math.abs(Math.hypot(x,y)/240-1)<.01);
  }
});

test('evolving strings keep deterministic output across block sizes, positions, pitches and velocities',()=>{
  const cc=new Int16Array(128);
  cc[7]=12800;cc[10]=8192;cc[11]=16256;cc[74]=8192;
  const channels=[{midiControllers:cc,systemParameters:{gain:1,isMuted:false,fineTune:0},
    midiParameters:{pitchWheel:8192,pitchWheelRange:48,pressure:0}}];
  for(const [open,fret,kind,velocity,position,partner] of [
    [28,0,'finger',40,24,false],[33,7,'pick',83,58,true],
    [38,12,'slap',124,76,false],[43,0,'pop',96,42,true]
  ]) {
    const physical=newStringModel('bass');
    physical.companion={...physical.companion,enabled:partner,offset:11.7};
    const stroke={kind,open,fret,electric:true,seed:1234,duration:.25,stringId:'bass/0/'+open,
      settings:{...DEFAULT_ARTICULATION,physical,blend:100,variation:0,position}};
    const render=(contour,block)=>{
      const model=new BassModel(rate),frames=rate/4;
      const pair=[new Float32Array(frames),new Float32Array(frames)],slots=new Map();
      model.press(0,open+fret,velocity,stroke,{contour});
      assert.equal(model.size,partner?2:1);
      for(let i=0;i<frames;i+=block)model.render(channels,1,slots,[pair],i,Math.min(block,frames-i));
      return pair[0];
    };
    const dry=render(undefined,128),next=render(settings,128);
    assert.ok(next.every(Number.isFinite));
    assert.deepEqual(next,render(settings,73));
    assert.notDeepEqual(next.slice(0,40*48),dry.slice(0,40*48));
    assert.deepEqual(next.slice(240*48),dry.slice(240*48));
    const contact={...settings,contactShape:100};
    const spread={...contact,ringSpread:58,ringFocus:-2,ringRatio:32};
    const control=render(contact,128), ringing=render(spread,128);
    assert.ok(ringing.every(Number.isFinite));
    assert.deepEqual(ringing,render(spread,73));
    assert.deepEqual(ringing.slice(0,16*48),control.slice(0,16*48));
    assert.notDeepEqual(ringing.slice(80*48,180*48),control.slice(80*48,180*48));
  }
});

test('alternate SoundFont courses start on the delayed envelope and pooled oscillators reset',()=>{
  const {installSampleContours}=load('audio/sample-contour');
  const osc={process(count,ratio,out){for(let i=0;i<count;i++)out[i]=signal(i*ratio);return true;}};
  const synth={assignVoice:()=>({oscillators:[osc]})};
  // SpessaSynth returns the same pooled voice on a later assignment.
  const pool=synth.assignVoice();
  synth.assignVoice=()=>pool;
  let active;
  installSampleContours(synth,rate,()=>active);
  const input=Float32Array.from({length:1900},(_,i)=>signal(i));
  for (const offsetFrames of [562,0,1920,undefined]) {
    const v=new ContourVoice(rate,43,settings,undefined,89,undefined,'sample',43,offsetFrames);
    active=offsetFrames===undefined?undefined:{key:43,velocity:89,settings,offsetFrames};
    const out=new Float32Array(input.length);
    assert.ok(synth.assignVoice().oscillators[0].process(out.length,1,out));
    assert.deepEqual(out,active?input.map(x=>v.process(x)):input);
  }
});
