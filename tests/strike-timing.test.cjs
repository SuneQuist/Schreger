const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {AttackShape}=load('audio/attack-shape');
const {describeMotion,compareMotion}=load('audio/attack-motion');
const {readContour,resolvedContour}=load('core/contour');
const rate=48000;
const tone=(i,hz,fs=rate)=>Math.sin(2*Math.PI*hz*i/fs);
function voice(settings,fn,fs=rate,root=98,offset=0){
  const v=AttackShape.create(fs,root,settings,offset);
  return Float64Array.from({length:Math.round(.06*fs)},(_,i)=>v?v.process(fn(i),i):fn(i));
}
const db=(x,a,b)=>10*Math.log10(x.slice(48*a,48*b).reduce((s,v)=>s+v*v,0)/(48*(b-a)));
const close=(v,t,e=1e-6)=>assert.ok(Math.abs(v-t)<=e,v+' vs '+t);
const old={contactShape:100,lowStart:.8,lowBody:-.4,midFront:4,airFront:-1.6};

test('early strike adjustments are opt-in note deltas and low timing requires the release pulse',()=>{
  const delta={midPulse:4.2,airPulse:-2,lowPulseTime:-.24};
  assert.deepEqual(readContour(delta),delta);
  assert.equal(resolvedContour(delta,{midPulse:-4.2,airPulse:2,lowPulseTime:.24}),undefined);
  for(const s of [{midPulse:9.1},{airPulse:-9.1},{lowPulseTime:1.01}])assert.throws(()=>readContour(s));
  assert.equal(AttackShape.create(rate,98,{lowPulseTime:1}),undefined);
  const input=i=>.2*tone(i,98)+.1*tone(i,3170);
  assert.deepEqual(voice(old,input),voice({...old,midPulse:0,airPulse:0,lowPulseTime:0},input));
  assert.deepEqual(voice({lowStart:1},input),voice({lowStart:1,lowPulseTime:.8},input));
  const short=voice({...old,lowPulseTime:-.5},input),long=voice({...old,lowPulseTime:.5},input);
  assert.deepEqual(short.slice(0,80),long.slice(0,80));
  assert.notDeepEqual(short,long);
  assert.deepEqual(short.slice(240),long.slice(240));
});

test('early accents lift the strike then soften development without advancing the note',()=>{
  for(const [key,freq] of [['midPulse',3200],['airPulse',9000]]){
    const fn=i=>tone(i,freq);
    const dry=voice({},fn),wet=voice({[key]:6},fn),cut=voice({[key]:-4},fn);
    assert.deepEqual(wet.slice(0,60),dry.slice(0,60));
    close(db(wet,3,5)-db(dry,3,5),6,.01);
    close(db(cut,3,5)-db(dry,3,5),-4,.01);
    close(db(wet,11,16)-db(dry,11,16),-.6,.01);
    assert.deepEqual(wet.slice(40*48),dry.slice(40*48));
    const delayed=voice({[key]:6},fn,rate,98,8*48);
    close(db(delayed,3,5)-db(dry,3,5),-.6,.01);
    assert.deepEqual(delayed.slice(32*48),dry.slice(32*48));
  }
});

test('attack probes remain causal for quiet and hard inputs across pitches and sample rates',()=>{
  for(const fs of [8000,16000,44100,48000,96000])for(const root of [41,98,220,440]){
    const s={...old,midPulse:9,airPulse:-9,lowPulseTime:-1};
    const input=i=>i<40?0:tone(i,root,fs)*.21+tone(i,3*root,fs)*.09;
    const loud=voice(s,input,fs,root),soft=voice(s,i=>input(i)/8,fs,root);
    assert.ok(loud.every(Number.isFinite));
    assert.ok(loud.slice(0,40).every(v=>v===0));
    assert.deepEqual(soft,loud.map(v=>v/8));
  }
});

test('each crossing measures 5, 10, 20 and 40 ms on its own stereo clock',()=>{
  const left=Float32Array.from({length:4800},(_,i)=>i<48?0:i<96?.02:i<288?.07:i===288?1:.1+.07*tone(i,2500)+.03*tone(i,7400));
  const right=left.map((v,i)=>i<288?.3*v:-.7*v);
  const desc=(scale,duration=.1)=>describeMotion({rate,left:left.map(v=>v*scale),right:right.map(v=>v*scale)},
    {start:0,end:duration,notes:[{key:43}]});
  const a=desc(1),b=desc(.25);
  close(a.timing.mainMs-a.timing.quietMs,5);
  for(const [i,frame] of [48,96,288].entries()){
    const x=a.timing.gates[i],y=b.timing.gates[i];
    close(x.onsetMs,frame/48);
    const energy=n=>left.slice(frame,frame+n*48).reduce((s,v,j)=>s+v*v+right[frame+j]**2,0);
    for(const [key,n] of [['first5',5],['first10',10],['firstHalf',20],['first40',40]]){
      close(x.full[key],100*energy(n)/energy(40));
      for(const band of ['full','low','mid','high'])close(x[band][key],y[band][key]);
    }
    close(x.full.level40Db,10*Math.log10(energy(40)/3840));
    close(x.mid.level40Db-y.mid.level40Db,20*Math.log10(4));
  }
  assert.ok(compareMotion(a,b,0).onsets.every(r=>r.correlation>.999999));
  assert.equal(desc(1,.044).timing.gates[2].mid,null);
});
