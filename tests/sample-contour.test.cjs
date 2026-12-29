const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {existsSync}=require('node:fs');
const load=name=>require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'),name));
const {installSampleContours}=load('audio/sample-contour');
const {ContourVoice}=load('audio/contour-voice');
const {BassModel}=load('audio/bass-model');
const {StruckModel}=load('audio/struck-model');
const {SustainedModel}=load('audio/sustained-model');
const {withContour}=load('audio/feel');
const {DEFAULT_ARTICULATION}=load('core/articulation');
const {defaultStruck}=load('core/struck');
const {defaultSustained}=load('core/sustained');
const {newStringModel}=load('core/modelling');
const rate=44100;
const active={key:43,settings:{strike:11,ring:7,gain2:7}};

test('sample contours are local to pooled voices and reset on reuse across interpolation modes',()=>{
  function oscillator(level) {
    return {level,process(count,ratio,buffer) {
      this.ratio=ratio;
      for(let i=0;i<count;i++) buffer[i]=this.level*(i%2===0 ? -1 : 1);
      return count===64;
    }};
  }
  const first={oscillators:{a:oscillator(.3),b:oscillator(.1)}};
  const second={oscillators:[oscillator(.4)]};
  const source={voice:first,assignVoice(){return this.voice;}};
  let current=active;
  installSampleContours(source,rate,()=>current);
  const old=source.assignVoice().oscillators;
  const wrapped=old.a.process;
  source.voice=second;
  const right=source.assignVoice().oscillators[0];
  const clock=()=>new ContourVoice(rate,active.key,active.settings);
  function render(osc,contour,count,ratio) {
    const data=new Float32Array(128).fill(5);
    const expected=data.slice();
    assert.equal(osc.process(count,ratio,data),count===64);
    assert.equal(osc.ratio,ratio);
    for(let i=0;i<count;i++) {
      const sample=Math.fround(osc.level*(i%2===0?-1:1));
      expected[i]=contour ? contour.process(sample) : sample;
    }
    assert.deepEqual(data,expected);
  }
  const leftClock=clock(), rightClock=clock();
  render(old.a,leftClock,64,.75);
  render(right,rightClock,33,1.375);
  render(old.b,leftClock,61,1.25);
  source.voice=first;
  current=undefined;
  source.assignVoice();
  render(old.a,undefined,64,1);
  render(right,rightClock,63,1.3);
  current=active;
  source.assignVoice();
  assert.equal(old.a.process,wrapped);
  render(old.a,clock(),64,1);
});

test('installed SpessaSynth applies the contour after interpolation and leaves cached samples intact',{
  skip:!existsSync(path.resolve('node_modules/spessasynth_core/package.json')) && 'Requires installed spessasynth_core'
},async()=>{
  const {SpessaSynthProcessor}=await import('spessasynth_core');
  const synth=new SpessaSynthProcessor(rate,{eventsEnabled:false,effectsEnabled:false});
  await synth.ready;
  let current;
  installSampleContours(synth,rate,()=>current);
  const signal=Float32Array.from({length:1024},(_,i)=>.3*Math.sin(.53*i)+.1*Math.sin(.029*i));
  const saved=signal.slice();
  function sample(index) {
    const voice=synth.assignVoice();
    voice.setup(0,0,43,0);
    const oscillator=voice.oscillators[index];
    Object.assign(oscillator,{sampleData:signal,isLooping:false,cursor:128,end:signal.length,playbackStep:1});
    const buffer=new Float32Array(128);
    assert.equal(oscillator.process(128,1.06,buffer),true);
    voice.isActive=false;
    return buffer;
  }
  for(const index of [0,1,2,3,4]) {
    const dry=sample(index);
    current=active;
    const wet=sample(index);
    const expected=new ContourVoice(rate,active.key,active.settings);
    assert.deepEqual(wet,dry.map(x=>expected.process(x)));
    assert.ok(wet.some((x,i)=>x!==dry[i]));
    current=undefined;
    assert.deepEqual(sample(index),dry);
  }
  assert.deepEqual(signal,saved);
});

test('bass, struck and sustained voices use the same per-note contour in split and continuous renders',()=>{
  const cc=new Int16Array(128);
  cc[7]=12800; cc[10]=8192; cc[11]=16256; cc[74]=9600;
  const ch={midiControllers:cc,systemParameters:{gain:1,isMuted:false,fineTune:0},
    midiParameters:{pitchWheel:8192,pitchWheelRange:48,pressure:0}};
  for (const [Model,settings] of [
    [BassModel,{settings:{...DEFAULT_ARTICULATION,physical:newStringModel('bass')}}],
    [StruckModel,{struck:defaultStruck('piano')}],
    [SustainedModel,{sustained:defaultSustained('brass')}]
  ]) {
    const stroke={kind:'pop',open:43,fret:0,stringId:'a/0/0',seed:214,duration:.3,...settings};
    const render=(contour,block)=>{
      const engine=new Model(rate);
      engine.press(0,43,102,stroke,withContour(undefined,contour));
      const frames=2048, output=[[new Float32Array(frames),new Float32Array(frames)]];
      for(let i=0;i<frames;i+=block) engine.render([ch],1,new Map(),output,i,Math.min(block,frames-i));
      return output[0][0];
    };
    const dry=render(undefined,128);
    const wet=render(active.settings,128);
    assert.ok(wet.every(Number.isFinite));
    assert.deepEqual(render(active.settings,47),wet);
    assert.ok(wet.some((x,i)=>x!==dry[i]),Model.name);
  }
});

test('drum clarity sharpens only the kick and snare transient and scales the shared send once per voice',()=>{
  const {drumHit,drumClarity}=load('audio/drum-clarity');
  assert.deepEqual(Array.from({length:128},(_,i)=>i).filter(drumHit),[35,36,38,40]);
  const frames=2048;
  function play(key,frequency,value,block) {
    const drums=drumClarity(value,.1);
    let at=0;
    const oscillator={process(n,ratio,data){
      for (let i=0;i<n;i++) data[i]=.2*Math.sin(2*Math.PI*frequency*at++/rate);
      return true;
    }};
    const voice={oscillators:[oscillator]},pool={assignVoice:()=>voice};
    let current={key,drums};
    installSampleContours(pool,rate,()=>current);
    const render=()=>{
      pool.assignVoice();
      voice.reverbGain=.6;
      at=0;
      const out=new Float32Array(frames);
      for (let i=0;i<frames;i+=block) {
        const part=out.subarray(i,i+block);
        oscillator.process(part.length,1,part);
      }
      return out;
    };
    const changed=render();
    assert.equal(voice.reverbGain,.6*drums.send);
    current=undefined;
    const dry=render();
    assert.equal(voice.reverbGain,.6);
    assert.deepEqual(changed.subarray(1300),dry.subarray(1300));
    const energy=x=>x.subarray(0,160).reduce((sum,v)=>sum+v*v,0);
    return {changed,dry,lift:energy(changed)/energy(dry)};
  }
  for(const key of [35,36,38,40]) {
    const bypass=play(key,4300,0,128);
    assert.deepEqual(bypass.changed,bypass.dry);
    const hit=play(key,4300,65,128);
    assert.ok(hit.lift>1.5);
    assert.ok(Math.abs(play(key,60,65,128).lift-1)<.025);
    assert.deepEqual(play(key,4300,65,53).changed,hit.changed);
  }
  assert.equal(drumClarity(0,0).send,1);
  assert.ok(drumClarity(65,.1).send>0 && drumClarity(65,.1).send<.1);
});

test('drum routing follows live room and knob changes, then clears on channel reuse',()=>{
  const {InstrumentRoutes}=load('audio/instrument-routes');
  const sent=[];
  const routes=new InstrumentRoutes({port:{postMessage:m=>sent.push(m)}},{});
  routes.assign(5,'kit');
  routes.kit(5,65);
  routes.setDrumClarity('another',40);
  routes.setDrumDistance(5,.12);
  assert.equal(sent.length,2);
  assert.ok(sent[1].settings.send<sent[0].settings.send);
  routes.setDrumClarity('kit',0);
  assert.equal(sent.at(-1).settings,undefined);
  routes.setDrumClarity('kit',90);
  assert.equal(sent.at(-1).settings.amount,.9);
  routes.assign(5,'piano');
  assert.equal(sent.at(-1).settings,undefined);
  routes.setDrumClarity('kit',100);
  assert.equal(sent.length,5);
});

test('hybrid drums can recover the sampled attack without overriding a deliberately slow envelope',()=>{
  const {shapeVoices}=load('audio/voice-touch');
  const generators=new Int16Array(64);
  const attack=(family,value)=>shapeVoices([{generators}],{
    stroke:{struck:defaultStruck(family)},attenuation:0
  },64,value)[0].generators[34];
  generators[34]=-12000;
  assert.ok(attack('drums',0)>attack('drums',.65));
  assert.equal(attack('drums',1),-12000);
  assert.equal(attack('piano',0),attack('piano',1));
  assert.equal(generators[34],-12000);
  generators[34]=-3500;
  assert.equal(attack('drums',.65),-3500);
});
