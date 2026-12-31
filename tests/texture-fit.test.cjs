const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,makeTrack}=load('core/project');
const {resolvedContour,readContour}=load('core/contour');
const {matchFields}=load('audio/match-fields');
const {textureFit,textureSafe,textureBalance}=load('audio/texture-fit');
const {ContourVoice}=load('audio/contour-voice');
const {textureMeter}=load('audio/match-objectives');
const settings={sampleRise:6,samplePress:7,sampleShoulder:12,sampleGrip:55,sampleOpen:1};
const fields=matchFields({...makeTrack(gm(33,'Finger Bass')),contour:settings},'deep','instrument');
const open=(...keys)=>fields.filter(f=>keys.some(k=>f.id==='contour.'+k));
const signal=new AbortController().signal;
const make=(rate,s,layer='sample')=>new ContourVoice(rate,45,s,undefined,84,undefined,layer);

test('treble bleed is an opt-in sample tap, confined to light contact',()=>{
  assert.equal(resolvedContour({sampleLeak:2}),undefined);
  assert.deepEqual(readContour({sampleLeak:2.4}),{sampleLeak:2.4});
  for(const rate of [22050,44100,48000,96000]){
    const s={...settings,sampleLeak:2.1,sampleSettle:-6};
    const a=make(rate,s),base=make(rate,{...s,sampleLeak:0}),b=make(rate,s);
    const model=make(rate,s,'model'),silent=make(rate,s);
    const dry=new Float64Array(128),data=new Float64Array(128);
    let at=0,changed=false;
    const input=i=>Math.sin(.7*i)+.1*Math.cos(.11*i);
    while(at<rate*.025){
      const size=at%2?128:57;
      for(let j=0;j<size;j++)data[j]=input(at+j);
      b.processBlock({dry,data},size);
      for(let j=0;j<size;j++,at++){
        const v=input(at),actual=a.process(v),old=base.process(v);
        assert.equal(data[j],actual);
        assert.equal(model.process(v),v);
        assert.equal(silent.process(0),0);
        if(at>=s.samplePress*rate/1000||at===0)assert.equal(actual,old);
        else if(Math.abs(actual-old)>.001)changed=true;
      }
    }
    assert(changed);
  }
});

test('missing pressure, damping or rise bypasses the tap exactly',()=>{
  for(const key of ['sampleGrip','samplePress','sampleRise']){
    const s={...settings,[key]:0},a=make(24000,s),b=make(24000,{...s,sampleLeak:3});
    for(let i=0;i<640;i++)assert.equal(a.process(Math.cos(i)),b.process(Math.cos(i)));
  }
});

function pair(rate=32000,key=45){
  const n=Math.floor(.24*rate),frame=Math.round(.006*rate);
  const x=Float32Array.from({length:n},(_,i)=>{
    const t=i/rate*2*Math.PI;
    return (i<rate*.013?.22:1)*(.6*Math.cos(110*t)+.18*Math.cos(1540*t)+.15*Math.sin(3150*t)+.05*Math.cos(6100*t));
  });
  const played={left:x,right:x,rate};
  function render(s){
    const voice=new ContourVoice(rate,key,s,undefined,91,undefined,'sample');
    const left=x.map(v=>voice.process(v));
    return {left,right:left,rate};
  }
  const motion={rate,lagFrames:0,fixed:{full:.6,frames:{aFrame:frame,bFrame:frame,count:Math.round(.01*rate)}},
    b:{gates:[8,11,13].map(onsetMs=>({onsetMs}))},onsets:[.6,.7,.5].map(correlation=>({correlation}))};
  const raised=render(settings);
  return {motion,before:{b:{firstFrame:0}},target:render({...settings,sampleLeak:1.6}),played,raised,delay:0,key,render};
}

test('light-contact fit measures missing floor energy and respects headroom, locks and all training takes',()=>{
  for(const rate of [24000,48000]){
    const p=pair(rate),f=open('sampleLeak');
    const move=textureFit([p],f,signal,settings);
    assert(Math.abs(move.sampleLeak-1.6)<.2,JSON.stringify(move));
    const same={...p,target:p.raised};
    assert.deepEqual(textureFit([same],f,signal,settings),{});
    assert.deepEqual(textureFit([p,same],f,signal,settings),{});
    assert.deepEqual(textureFit([p],[],signal,settings),{});
    assert.deepEqual(textureFit([{...p,motion:undefined}],f,signal,settings),{});
    const early=structuredClone(p.motion);early.b.gates[0].onsetMs=5;
    assert.deepEqual(textureFit([{...p,motion:early}],f,signal,settings),{});
    assert.deepEqual(textureFit([{...p,played:{...p.played,rate:44100}}],f,signal,settings),{});
  }
});

test('existing bridge modes follow pitch, respect locked centres and skip a matching floor',()=>{
  for(const key of [40,51]){
    const p=pair(32000,key),locked=open('bridgeMotion');
    p.target=p.render({...settings,bridgeMotion:55,bridgeRatio:15});
    const guess=textureFit([p],locked,signal,{...settings,bridgeRatio:15});
    assert(guess.bridgeMotion>0);
    assert.deepEqual(Object.keys(guess),['bridgeMotion']);
    assert.deepEqual(textureFit([p],open('bridgeRatio'),signal,settings),{});
    const flat={...p,target:p.raised};
    assert.deepEqual(textureFit([flat],fields,signal,settings),{});
    assert.deepEqual(textureBalance([p],locked,signal,settings,guess),{});
    assert.deepEqual(textureFit([],fields,signal),{});
  }
});

test('texture guard rejects an onset shift, a missing gate or a loss of fixed attack',()=>{
  const {motion:a}=pair();
  assert(textureSafe(a,a));
  for(const edit of [m=>m.b.gates[0].onsetMs-=.3,m=>m.onsets[1].correlation=null,
    m=>m.fixed.full-=.01,m=>m.onsets[0].correlation-=.01,m=>m.onsets[2].correlation-=.01]){
    const b=structuredClone(a);edit(b);
    assert(!textureSafe(a,b));
  }
  assert(!textureSafe(a,undefined));
});

test('silent frames give no evidence, cancellation stops fitting before proposals',()=>{
  const p=pair(),x=new Float32Array(1000);
  assert.equal(textureMeter(16000)({rate:16000,left:x,right:x},.02,.012),undefined);
  const c=new AbortController();c.abort();
  assert.throws(()=>textureFit([p],fields,c.signal,settings),{name:'AbortError'});
});
