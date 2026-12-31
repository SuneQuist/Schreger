const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=name=>require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'),name));
const {ContourVoice,ContourBlock}=load('audio/contour-voice');
const {BassModel}=load('audio/bass-model');
const {installSampleContours}=load('audio/sample-contour');
const {withContour}=load('audio/feel');
const {DEFAULT_ARTICULATION}=load('core/articulation');
const {frettedPreset}=load('core/modelling');
const motion={
  sampleAttack:2,sampleSustain:-1,modelAttack:-1,modelSustain:1,
  strike:3,ring:4,air:-2,phase1:9,gain2:2,transfer:39,bloom3:-2,settle4:13,tail5:1,tune6:-3,
  h2Body:-1,h2Late:2,h2Time:70,impactTrim:-2.5,attackPresence:1,ridgeGain:1,peakGain:-1,
  arcStart1:2,arcBody1:1,turnStart2:11,turnBody2:-20,arcEnd4:-3,turnEnd4:5,
  midPulse:4,midAngle:23,airPulse:3,lowPunch:-1.5,lowAngle:-8,contactShape:58,
  tip:1,woodTip:1,wireTurn:15,bridgeMotion:55,gapDepth:-8,ringSpread:65,
  strikeLift:3,strikeTime:14,recovery:-1,presenceEarly:1,brillianceLate:-1,
  touchReturn0:11,freeReturn8:-9
};
const fingerprint={blend:77,modes:[220,1630,3100,7600].map((hz,i)=>({
  hz,key:43,follow:80,db:i%2?5:-3,q:3+i,decay:150,sensitivity:20
}))};
const excitation={blend:64,pull:50,stiffness:48,speed:45,width:54,grip:58,residual:31,friction:48,angle:55};
const sample=i=>.2*Math.sin(.11*i)+.1*Math.cos(.53*i)+((i*1297)%311)/2000-.08;

test('a shared 128-frame workspace preserves scalar contour output and exact filter clocks',()=>{
  const scratch=new ContourBlock();
  const lengths=[0,5,16,128,127,37,13,1,80,89];
  assert.equal(scratch.data.length,128);
  assert.equal(scratch.data.byteLength+scratch.dry.byteLength,2048);
  for(const [rate,key] of [[8000,37],[44100,56],[48000,43],[96000,82]]){
    const voices=[motion,{phase1:-43,gain3:2,arcBody2:1},{air:-3},{}].map((settings,i)=>{
      const create=()=>new ContourVoice(rate,key+i,settings,i<2?fingerprint:undefined,112-i*20,
        i===0?excitation:undefined,i===0?'sample':'model',key-12,31);
      return [create(),create()];
    });
    let at=0;
    for(let step=0;at<.32*rate;step++){
      const n=lengths[step%lengths.length];
      for(const [i,[scalar,batched]] of voices.entries()){
        scratch.data.fill(NaN);
        for(let j=0;j<n;j++)scratch.data[j]=sample(at+j+i);
        const expected=scratch.data.slice();
        for(let j=0;j<n;j++)expected[j]=scalar.process(expected[j]);
        if(step%5===1) {
          for(let j=0;j<n;j++)scratch.data[j]=batched.process(scratch.data[j]);
        } else batched.processBlock(scratch,n);
        assert.deepEqual(scratch.data,expected);
        for(let j=0;j<n;j++)assert.ok(Number.isFinite(scratch.data[j]));
      }
      at+=n;
    }
  }
});

test('sample contours preserve interpolation, end flags and sentinels through oversized and short spans',()=>{
  const rate=48000, key=36, offsetFrames=23, velocity=93;
  const scalar=new ContourVoice(rate,key,motion,fingerprint,velocity,excitation,'sample',key,offsetFrames);
  let frame=0;
  const oscillator={process(n,ratio,data){
    for(let i=0;i<n;i++)data[i]=ratio*sample(frame+i);
    return n>15;
  }};
  const pool={assignVoice:()=>({oscillators:[oscillator]})};
  installSampleContours(pool,rate,()=>({settings:motion,key,offsetFrames,velocity,fingerprint,excitation}));
  pool.assignVoice();
  for(const n of [1,128,129,333,0,9,16,2049,15,37]){
    const data=new Float32Array(n+9).fill(17);
    const expected=data.slice();
    for(let i=0;i<n;i++)expected[i]=scalar.process(Math.fround(.97*sample(frame+i)));
    assert.equal(oscillator.process(n,.97,data),n>15);
    assert.deepEqual(data,expected);
    frame+=n;
  }
});

test('delayed companion and string release retire on the same samples in scalar and batched bass renders',()=>{
  const rate=24000;
  const cc=new Int16Array(128);
  cc[7]=12800; cc[10]=8192; cc[11]=16256; cc[74]=9600;
  const ch={midiControllers:cc,systemParameters:{gain:1,isMuted:false,fineTune:0},
    midiParameters:{pitchWheel:8192,pitchWheelRange:48,pressure:0}};
  const physical=frettedPreset('bass');
  Object.assign(physical.companion,{enabled:true,offset:2.9,duration:62,release:19,pan:19});
  const settings={...DEFAULT_ARTICULATION,physical};
  const stroke={kind:'pop',open:43,fret:0,stringId:'a/0/0',seed:214,duration:.051,settings};
  const slots=new Map(),lift=1237,frames=8192;
  const render=span=>{
    const engine=new BassModel(rate);
    engine.press(0,43,102,stroke,{...withContour(undefined,motion),fingerprint});
    assert.equal(engine.size,2);
    const output=[[new Float32Array(frames),new Float32Array(frames)]];
    let start=0;
    for(const end of [lift,frames]){
      if(start===lift)engine.lift(0,43);
      while(start<end){
        const n=Math.min(span,end-start);
        engine.render([ch],1,slots,output,start,n);
        start+=n;
      }
    }
    assert.equal(engine.size,0);
    return output[0];
  };
  const expected=render(7);
  for(const ch of expected){
    assert.ok(ch.every(Number.isFinite));
    assert.ok(ch.some(x=>x!==0));
    assert.ok(ch.subarray(-128).every(x=>x===0));
  }
  for(const span of [16,37,128,319])assert.deepEqual(render(span),expected);
});
