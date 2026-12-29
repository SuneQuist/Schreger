const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {BassModel}=load('audio/bass-model');
const {DEFAULT_ARTICULATION}=load('core/articulation');
const {newStringModel}=load('core/modelling');
const {readContour,resolvedContour}=load('core/contour');
const controls=new Int16Array(128);
controls[7]=12800;controls[10]=8192;controls[11]=16256;controls[74]=9600;
const channel={midiControllers:controls,systemParameters:{gain:1,isMuted:false,fineTune:0},
  midiParameters:{pitchWheel:8192,pitchWheelRange:48,pressure:0}};
function instrument(contour,opts={}) {
  const {rate=48000,velocity=91,open=38,fret=3,position=52,kind='pick',quality='high',
    partner=true,evolving=true,interval=12}=opts;
  const model=new BassModel(rate),physical=newStringModel('bass');
  physical.quality=quality;
  physical.vibration={...physical.vibration,enabled:evolving};
  physical.companion={...physical.companion,enabled:partner,count:1,interval,volume:62,offset:2.5};
  const stroke={kind,open,fret,electric:true,seed:1234,duration:.4,stringId:'bass/0/'+open,
    settings:{...DEFAULT_ARTICULATION,physical,blend:100,variation:0,position}};
  model.press(0,open+fret,velocity,stroke,contour?{contour}:undefined);
  return model;
}
function render(model,n=9600,block=128){
  const outputs=[[new Float32Array(n),new Float32Array(n)]],slots=new Map();
  for(let i=0;i<n;i+=block)model.render([channel],1,slots,outputs,i,Math.min(block,n-i));
  return outputs[0][0];
}
function close(a,b){assert.ok(Math.abs(a-b)<1e-10,`${a} vs ${b}`);}
const shape={modeRatio:12,mainTune:-27,partnerTune:36,mainLevel:6,partnerLevel:-4,
  mainDecay:50,partnerDecay:-40,lateRatio:18,mainLate:9,partnerLate:-6,lateTune:22};

test('mode changes act on the played harmonic independently by course and preserve the root',()=>{
  const models=[instrument(),instrument(shape)];
  for(const [course,slot,ct,db,decay] of [[0,11,-27,6,50],[1,5,36,-4,-40]]) {
    const [dry,wet]=models.map(m=>m.voices[course]);
    assert.equal(dry.fundamental,wet.fundamental);
    close(wet.ratios[slot]/dry.ratios[slot],2**(ct/1200));
    close(wet.pickup[slot]/dry.pickup[slot],10**(db/20));
    close(Math.log(wet.decay[slot])/Math.log(dry.decay[slot]),1/(1+decay/100));
    for(let i=0;i<dry.modes;i++)if(i!==slot){
      for(const field of ['ratios','pickup','decay'])assert.equal(dry[field][i],wet[field][i]);
    }
  }
  for(const k of ['mainTune','mainLevel','mainDecay']){
    const a=instrument({[k]:shape[k]}).voices[1],b=instrument().voices[1];
    for(const field of ['ratios','decay','pickup'])assert.deepEqual(a[field],b[field]);
  }
});

test('missing modes, fundamental, inactive companions and classic strings retain original PCM',()=>{
  const check=(s,opts)=>assert.deepEqual(render(instrument(s,opts)),render(instrument(undefined,opts)));
  check({modeRatio:13,lateRatio:18,mainTune:0,partnerLevel:0,mainLate:0});
  check({...shape,modeRatio:128,lateRatio:128},{quality:'eco'});
  check({...shape,modeRatio:1,lateRatio:1});
  check({partnerTune:33,partnerLevel:5,partnerDecay:30,partnerLate:8},{partner:false});
  check(shape,{evolving:false});
  assert.equal(resolvedContour({modeRatio:19,lateRatio:13}),undefined);
  assert.throws(()=>readContour({partnerDecay:-61}));
  assert.throws(()=>readContour({mainTune:61}));
  assert.throws(()=>readContour({lateTune:NaN}));
});

test('late mode leaves the first 100 ms intact and preserves ascending frequencies at adjacent extremes',()=>{
  const dry=render(instrument());
  for(const key of ['mainLate','partnerLate','lateTune']){
    const wet=render(instrument({lateRatio:18,[key]:shape[key]}));
    assert.deepEqual(wet.slice(0,4800),dry.slice(0,4800));
    assert.notDeepEqual(wet.slice(7600),dry.slice(7600));
  }
  const both=instrument({modeRatio:45,lateRatio:46,mainTune:60,lateTune:-60});
  render(both);
  const a=both.voices[0];
  for(let i=1;i<a.modes;i++)assert.ok(a.ratios[i]>a.ratios[i-1]);
  const same=instrument({modeRatio:14,lateRatio:14,mainTune:-35,lateTune:60,mainLevel:12,mainLate:16});
  const prior=same.voices[0].ratios[13];
  render(same);
  assert.equal(same.voices[0].ratios[13],prior);
  close(1+same.voices[0].lateChange,10**(6/20));
});

test('tuned strings remain deterministic across block sizes, softer strokes and pitch ranges',()=>{
  for(const [open,fret,kind,velocity,position,rate] of [
    [28,5,'finger',28,18,44100],[33,12,'pick',52,32,48000],
    [38,0,'slap',113,60,32000],[43,8,'pop',98,78,24000]
  ]){
    const opts={open,fret,kind,velocity,position,rate},frames=rate/5;
    const wet=render(instrument(shape,opts),frames);
    assert.ok(wet.every(Number.isFinite));
    assert.notDeepEqual(wet,render(instrument(undefined,opts),frames));
    assert.deepEqual(wet,render(instrument(shape,opts),frames,73));
  }
});

test('pickup level changes preserve the initial strike on both courses',()=>{
  const dry=render(instrument());
  for(const key of ['mainLevel','partnerLevel']){
    const wet=render(instrument({modeRatio:12,[key]:10}));
    for(let i=0;i<576;i++)assert.ok(Math.abs(dry[i]-wet[i])<1e-7);
    assert.notDeepEqual(wet.slice(1800),dry.slice(1800));
  }
});
