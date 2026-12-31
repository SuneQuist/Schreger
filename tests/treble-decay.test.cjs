const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,makeTrack}=load('core/project');
const {matchFields}=load('audio/match-fields');
const {trebleDecayFit,trebleReading,improvesDecay}=load('audio/treble-decay');
const {StrikeTreble,strikeStages}=load('audio/strike-treble');
const {ContourVoice}=load('audio/contour-voice');
const signal=new AbortController().signal;
const fields=matchFields(makeTrack(gm(33,'Finger Bass')),'deep','instrument');
function render(rate,from={},key=57){
  const voice=new ContourVoice(rate,key,from);
  const left=Float32Array.from({length:Math.round(.28*rate)},(_,i)=>{
    const t=i/rate,w=2*Math.PI*t;
    return voice.process(Math.exp(-4*t)*(.12*Math.sin(210*w)+.035*Math.cos(6190*w)+.011*Math.sin(11341*w)));
  });
  return {left,right:left.map(x=>-x),rate};
}
const curve={trebleQuick:1,brillianceEarly:-5,brillianceBody:4,sheenBody:1,brillianceLate:6,airBandLate:4};
for(const rate of [44100,48000,96000]){
  test('short treble controls protect the contact and time out at '+rate,()=>{
    const a=render(rate).left,b=render(rate,curve).left;
    assert.deepEqual(a.slice(0,Math.floor(rate*.013)),b.slice(0,Math.floor(rate*.013)));
    assert.deepEqual(a.slice(Math.ceil(rate*.224)),b.slice(Math.ceil(rate*.224)));
    assert.notDeepEqual(a,b);
    assert.deepEqual(render(rate,{trebleQuick:1}).left,a);
    assert.deepEqual(render(rate,{...curve,trebleQuick:0}).left,render(rate,{...curve,trebleQuick:undefined}).left);
  });
  test('block spans use the same per-note clock as scalar playback at '+rate,()=>{
    const settings={...curve,sampleRise:4,samplePress:3};
    const voice=new ContourVoice(rate,57,settings);
    const dry=render(rate).left,y=dry.slice(),ref=render(rate,settings).left;
    for(let i=0;i<dry.length;i+=79){
      const data=y.subarray(i,i+79);
      voice.processBlock({data,dry:new Float32Array(128)},data.length);
    }
    assert.ok(y.every((n,i)=>Math.abs(n-ref[i])<2e-6));
  });
  for(const sign of [-1,1])test('predict both signs from stereo power at '+rate+' / '+sign,()=>{
    const target=render(rate,{trebleQuick:1,brillianceEarly:sign*4,brillianceBody:-sign*2,brillianceLate:-sign*5});
    const played=render(rate),pair={target,played,delay:0};
    const move=trebleDecayFit([pair],fields,signal);
    assert.equal(move.trebleQuick,1);
    assert.ok(move.brillianceEarly*sign>0&&move.brillianceLate*sign<0);
    assert.ok(Object.values(move).every(x=>Math.abs(x)<=8));
    assert.ok(improvesDecay(target,played,render(rate,move)));
    assert.ok(!improvesDecay(target,target,played));
    const louder={...played,left:played.left.map(n=>n*2),right:played.right.map(n=>n*2)};
    assert.deepEqual(trebleDecayFit([{...pair,played:louder}],fields,signal),move);
  });
}
test('locks, manual curves, clipped, silent, short and stationary inputs',()=>{
  const target=render(48000,curve),played=render(48000),pair={target,played,delay:0};
  const fit=(x,f=fields,s)=>trebleDecayFit([x],f,signal,s);
  const without=k=>fields.filter(f=>f.id!=='contour.'+k);
  assert.deepEqual(fit(pair,without('trebleQuick')),{});
  assert.equal(fit(pair,without('airBandLate')).airBandLate,undefined);
  assert.deepEqual(fit(pair,without('sheenEarly'),{sheenEarly:1}),{});
  assert.deepEqual(fit({...pair,target:played}),{});
  assert.deepEqual(fit({...pair,target:render(22050)}),{});
  const short=new Float32Array(2400).fill(.25);
  assert.equal(trebleReading({rate:48000,left:short,right:short}),undefined);
  const silent=new Float32Array(16000);
  assert.equal(trebleReading({rate:48000,left:silent,right:silent}),undefined);
  played.left[10]=1;
  assert.deepEqual(fit(pair),{});
  assert.throws(()=>trebleDecayFit([pair],fields,AbortSignal.abort()),{name:'AbortError'});
});
test('short curves are convex and decay smoothly on a sustained input',()=>{
  const voice=StrikeTreble.create(48000,curve);
  for(let i=0;i<24000;i++){
    const weights=strikeStages(i/48);
    assert.ok(weights.every(w=>w>=0&&w<=1)&&weights.reduce((a,b)=>a+b)<=1.000001);
    const v=voice.process(i===2000 ? .5 : 0,i);
    assert.ok(Number.isFinite(v)&&Math.abs(v)<2);
    if(i>4000)assert.ok(Math.abs(v)<1e-12);
  }
});
