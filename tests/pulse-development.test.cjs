const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {AttackShape}=require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),'audio/attack-shape'));
const rate=48000;
const sine=(hz,fs=rate,phase=0)=>i=>Math.sin(2*Math.PI*hz*i/fs+phase);
function render(s,fn,{fs=rate,offset=0,hz=98}={}){
  const voice=AttackShape.create(fs,hz,s,offset);
  return Float64Array.from({length:Math.round(.048*fs)},(_,i)=>voice?voice.process(fn(i),i):fn(i));
}
const rms=(x,start,end)=>Math.sqrt(x.slice(start,end).reduce((s,v)=>s+v*v,0)/(end-start));
const gain=(wet,dry,start,end)=>20*Math.log10(rms(wet,start*48,end*48)/rms(dry,start*48,end*48));
const close=(actual,expected,tol)=>assert.ok(Math.abs(actual-expected)<tol,actual+' vs '+expected);

test('old pulse timings retain the RC40 profile and a clock without a gain or rotation is silent',()=>{
  const base={midPulse:7,airPulse:-1.2,lowPulseTime:-.42,lowStart:1,midFront:5,airFront:-2.4,lowBody:-.55,contactShape:100};
  const defaults={lowAngle:0,lowPunch:0};
  for(const band of ['mid','air'])
    for(const [name,value] of Object.entries({Onset:1.5,Rise:1.2,Hold:2.8,Fall:1.5,Comp:10,Angle:0}))
      defaults[band+name]=value;
  for(const offset of [0,275]){
    const x=i=>.1*Math.sin(i*.11)+.13*Math.sin(i*.43)+.2*Math.sin(i*1.1);
    assert.deepEqual(render({...base,...defaults},x,{offset}),render(base,x,{offset}));
  }
  assert.equal(AttackShape.create(rate,98,{midRise:2,airOnset:4,midHold:5,airComp:25}),undefined);
});

test('each accent can extend through 10 ms and repay a fraction of its gain after contact',()=>{
  for(const [key,freq] of [['mid',3200],['air',9000]]){
    const settings={[key+'Onset']:2,[key+'Rise']:2,[key+'Hold']:6,[key+'Fall']:2,
      [key+'Pulse']:6,[key+'Comp']:25};
    const input=sine(freq),dry=render({},input),wet=render(settings,input);
    assert.deepEqual(wet.slice(0,2*48),dry.slice(0,2*48));
    close(gain(wet,dry,5,10),6,.001);
    close(gain(wet,dry,13,17),-1.5,.001);
    close(gain(render({...settings,[key+'Comp']:0},input),dry,13,17),0,.001);
    assert.deepEqual(wet.slice(27*48),dry.slice(27*48));
    // A companion starting 8 ms late should only hear the end of the boost.
    const delayed=render(settings,input,{offset:8*48});
    close(gain(delayed,dry,1,2),6,.008);
    close(gain(delayed,dry,6,9),-1.5,.001);
    assert.deepEqual(wet,render({...settings,[key==='air'?'midHold':'airHold']:1},input));
  }
});

test('center phase follows the requested angle without gain leakage into DC',()=>{
  for(const [key,freq] of [['mid',3200],['air',9000]])for(const degrees of [-90,40,120]){
    const s={[key+'Angle']:degrees,[key+'Hold']:9};
    const actual=render(s,sine(freq)),expected=sine(freq,rate,degrees*Math.PI/180);
    for(let i=5*48;i<10*48;i++)close(actual[i],expected(i),1e-8);
    const constant=render(s,()=>.1);
    for(let i=5*48;i<10*48;i++)close(constant[i],.1,1e-8);
    assert.deepEqual(actual.slice(16*48),render({},sine(freq)).slice(16*48));
  }
});

test('the bass pulse has independent timing, gain and phase even without the old release lead',()=>{
  const s={lowPunch:-3,lowAngle:10};
  const x=sine(170),dry=render({},x),wet=render(s,x);
  assert.notDeepEqual(wet,render({lowPunch:-3},x));
  assert.notDeepEqual(wet,render({lowAngle:10},x));
  const later=render({...s,lowPulseTime:1},x);
  assert.deepEqual(later.slice(0,96),dry.slice(0,96));
  assert.notDeepEqual(later.slice(96,240),wet.slice(96,240));
  assert.deepEqual(later.slice(31*48),dry.slice(31*48));
});

test('extreme widths, rotations and compensation remain causal and linear at multiple sample rates',()=>{
  const settings={midPulse:9,midOnset:10,midRise:8,midHold:12,midFall:10,midComp:50,midAngle:120,
    airPulse:-9,airOnset:0,airRise:.25,airHold:0,airFall:.25,airComp:50,airAngle:-120,
    lowPunch:6,lowAngle:-60,lowPulseTime:-1};
  for(const fs of [8000,16000,22050,36000,44100,48000,96000])for(const hz of [42,98,220,440]){
    const x=i=>i<35?0:.14*Math.sin(i*.05)+.1*Math.cos(i*.6);
    const wet=render(settings,x,{fs,hz}),soft=render(settings,i=>x(i)*.125,{fs,hz});
    assert.ok(wet.every(v=>Number.isFinite(v)&&Math.abs(v)<8));
    assert.ok(wet.slice(0,35).every(v=>v===0));
    assert.deepEqual(wet.slice(Math.ceil(.04*fs)),render({},x,{fs,hz}).slice(Math.ceil(.04*fs)));
    assert.deepEqual(soft,wet.map(v=>v*.125));
  }
});
