const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=name=>require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'),name));
const {BassModel}=load('audio/bass-model');
const {DEFAULT_ARTICULATION}=load('core/articulation');
const {MATERIALS, materialPreset, DEFAULT_PHYSICAL, eightStringBass, readPhysical}=load('core/physical');
const {createProject, duplicateTrack, parseProject}=load('core/project');
const {physicalResponse}=load('audio/physical-response');
const rate=44100;
const cc=new Int16Array(128);cc[7]=12800;cc[10]=8192;cc[11]=16256;cc[74]=16256;
const ch={midiControllers:cc,systemParameters:{gain:1,isMuted:false,fineTune:0},
  midiParameters:{pitchWheel:8192,pitchWheelRange:48,pressure:0}};
function stroke(kind,physical,settings={},actions={}) {
  return {kind,settings:{...DEFAULT_ARTICULATION,blend:100,variation:0,physical,...settings},
    open:38,fret:7,seed:1234,duration:.6,stringId:'a',...actions};
}
function signal(s,key=45,velocity=107,count=rate,block=128) {
  const model=new BassModel(rate);
  model.press(0,key,velocity,s);
  const out=[[new Float32Array(count),new Float32Array(count)]];
  for(let i=0;i<count;i+=block) model.render([ch],1,new Map(),out,i,Math.min(block,count-i));
  return out[0];
}
function rms(data,lo=0,hi=data.length){let sum=0;for(let i=lo;i<hi;i++)sum+=data[i]**2;return Math.sqrt(sum/(hi-lo));}
function spec(data,frequency,lo=5000,hi=24000){
  let x=0,y=0;
  for(let i=lo;i<hi;i++){
    const angle=i*2*Math.PI*frequency/rate;
    x+=data[i]*Math.cos(angle);
    y+=data[i]*Math.sin(angle);
  }
  return 2*Math.hypot(x,y)/(hi-lo);
}
function diff(data) {
  return data.map((v,i)=>v-(data[i-1]??v));
}
function freqs(data,low,high,step=.2,lo=5000,hi=24000){
  let best=-1,amp=-Infinity;
  for(let f=low;f<high;f+=step){const level=spec(data,f,lo,hi);if(level>amp){best=f;amp=level;}}
  return [best,amp];
}

test('Physical settings round-trip, duplicate independently and reject unbounded course parameters',()=>{
  const project=createProject(), p=eightStringBass();
  p.companion.alternate={program:34,bankMSB:3,bankLSB:5,name:'Bass'};
  p.strings.scale=32.5;
  project.tracks[0].articulation={...DEFAULT_ARTICULATION,physical:p};
  const track=parseProject(JSON.stringify(project)).tracks[0];
  assert.deepEqual(track.articulation.physical,p);
  duplicateTrack(track).articulation.physical.contact.impact=0;
  assert.ok(track.articulation.physical.contact.impact>0);
  assert.throws(()=>readPhysical({...p,quality:'max'}));
  for (const change of [{count:4},{count:1.5},{offset:-1},{pan:101},{detune:NaN},{alternate:{program:129}}])
    assert.throws(()=>readPhysical({...p,companion:{...p.companion,...change}}));
});

test('Disabling extended modelling leaves quick gestures unchanged and Normal sample-only',()=>{
  const p={...eightStringBass(),enabled:false};
  for(const kind of ['slap','palmMute','dead','finger'])
    assert.deepEqual(signal(stroke(kind,p)),signal(stroke(kind)));
  assert.equal(rms(signal(stroke('normal',p))[0]),0);
  p.enabled=true;
  assert.ok(rms(signal(stroke('normal',p))[0])>0);
  assert.equal(rms(signal(stroke('normal',p,{blend:0}))[0]),0);
  assert.equal(rms(signal(stroke('slap',p,{enabled:false}))[0]),0);
  assert.equal(rms(signal(stroke('pop',p),45,0)[0]),0);
});

test('Materials change relative overtone losses without moving the tuned fundamental',()=>{
  const samples={};
  for(const {id} of MATERIALS) {
    const p={...DEFAULT_PHYSICAL,enabled:true,material:materialPreset(id)};
    const [x]=signal(stroke('slap',p));
    assert.ok(x.every(Number.isFinite));
    assert.ok(Math.abs(freqs(x,109,111)[0]-110)<.25,id);
    samples[id]=x;
  }
  assert.ok(rms(samples.steel,22050)>3*rms(samples.nylon,22050));
  assert.ok(rms(diff(samples.steel),22050)>3*rms(diff(samples.nylon),22050));
  assert.equal(rms(samples.rubber,22050),0);
  // With the material held fixed, isolate the independent high-mode loss.
  const tone=decay=>signal(stroke('pick',{...DEFAULT_PHYSICAL,enabled:true,
    material:{...materialPreset('steel'),decay}}))[0];
  const slow=tone(0), fast=tone(100);
  assert.ok(rms(diff(slow),16000)>1.2*rms(diff(fast),16000));
  assert.ok(Math.abs(spec(slow,110)-spec(fast,110))<.0005);
});

test('Paired bass adds a delayed +12 st, +3 cent course and releases ahead of the main string',()=>{
  const p=eightStringBass(), pair=stroke('slap',p);
  const [x]=signal(pair), [single,signalRight]=signal({...pair,companionSample:true});
  const octave=x.map((v,i)=>v-single[i]);
  assert.equal(octave.findIndex(v=>v!==0),Math.round(rate*p.companion.offset/1000));
  assert.ok(Math.abs(freqs(octave,219,222,.1)[0]-220*2**(3/1200))<.11);
  assert.ok(rms(octave,200,6000)>.003);
  assert.ok(rms(octave,33075)<.00001);
  assert.ok(rms(single,33075)>.002);
  p.companion.pan=100;
  const [left,right]=signal(pair);
  assert.deepEqual(left,single);
  assert.ok(rms(right.map((v,i)=>v-signalRight[i]))>0);
});

test('Independent damping preserves a hard attack while dead strikes leave no ringing partner',()=>{
  const p=eightStringBass();
  let previous=Infinity;
  for(const mute of ['light','palm','heavy','dead']) {
    const s=stroke('slap',p,{}, {strike:'slap',mute});
    const [x]=signal(s), tail=rms(x,12000,22000);
    assert.ok(tail<previous);
    previous=tail;
    if(mute==='dead') {
      assert.deepEqual(x,signal({...s,companionSample:true})[0]);
      assert.ok(rms(x,0,500)>3*rms(signal(s,45,24)[0],0,500));
      assert.ok(rms(x,0,500)>100*tail);
    }
  }
});

test('Per-note bend sweeps independently of the pitch wheel',()=>{
  const [x]=signal(stroke('pop',eightStringBass(),{},{transition:'bend',bend:2}));
  assert.ok(Math.abs(freqs(x,122,125,.1,18000,26000)[0]-110*2**(2/12))<.2);
  assert.equal(ch.midiParameters.pitchWheel,8192);
});

test('Slides, hammer-ons and pull-offs carry both modes and delayed samples into the new pitch',()=>{
  const p=eightStringBass();
  const model=new BassModel(rate);
  function advance(key, s, count) {
    model.press(0,key,104,s);
    assert.equal(model.size,2);
    const out=[[new Float32Array(count),new Float32Array(count)]];
    model.render([ch],1,new Map(),out,0,count);
    return out[0][0];
  }
  advance(45,stroke('slap',p),4800);
  for(const [kind,from,key] of [['slide',45,47],['hammer',47,50],['pull',50,45]]) {
    const x=advance(key,stroke(kind,p,{legato:100},{from}),14000);
    const target=440*2**((key-69)/12);
    assert.ok(rms(x,0,100)>.0005);
    assert.ok(spec(x,target,5500,13700)>.001);
    assert.ok(spec(x,target*2,5500,13700)>.0002);
  }
  model.lift(0,45);
  model.render([ch],1,new Map(),[[new Float32Array(rate),new Float32Array(rate)]],0,rate);
  assert.equal(model.size,0);
});

test('Course count, quality, action height and deterministic variation',()=>{
  const p=eightStringBass();
  p.companion.count=3;
  const s=stroke('pop',p,{variation:60,buzz:100}), model=new BassModel(rate);
  model.press(0,45,107,s);
  assert.equal(model.size,4);
  for(const [quality,modes] of [['eco',9],['standard',18],['high',30]]) {
    p.quality=quality;
    assert.equal(physicalResponse(p,0).modes,modes);
    const x=signal(s);
    assert.deepEqual(x,signal(s,45,107,rate,79));
    assert.notDeepEqual(x,signal({...s,seed:55}));
  }
  p.strings.action=0;
  const [low]=signal(s);
  p.strings.action=100;
  const [high]=signal(s);
  assert.ok(rms(low.map((v,i)=>v-high[i]),0,2400)>.0005);
});
