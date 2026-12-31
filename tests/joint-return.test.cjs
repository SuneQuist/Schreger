const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {describeMotion,compareMotion,attackWindow}=load('audio/attack-motion');
const {ContactReturn}=load('audio/contact-return');
const {contactVector}=load('audio/strike-search');
const {jointReturns}=load('audio/joint-return');
const weights={energyTiming:100,contactWave:100};

function gesture(rate,key,settings={},pulse=0){
  const hz=440*2**((key-69)/12);
  const channel=phase=>{
    const f=ContactReturn.create(rate,hz,settings);
    const start=Math.round(rate*.006);
    return Float32Array.from({length:Math.round(.09*rate)},(_,i)=>{
      if(i<start)return 0;
      const t=(i-start)/rate;
      const x=.4*Math.cos(2*Math.PI*hz*t)+.25*Math.cos(2*Math.PI*3100*t+phase)
        +.12*Math.cos(2*Math.PI*6500*t);
      const pulseGain=10**(pulse*Math.exp(-((t-.013)**2)/.000006)/20);
      return (f?f.process(x,i-start):x)*pulseGain;
    });
  };
  return {rate,left:channel(0),right:channel(.3)};
}
function report(x,y,key) {
  const shape=c=>describeMotion(c,{start:0,end:c.left.length/c.rate,notes:[{key}]},true);
  const a=shape(x),b=shape(y);
  const r=compareMotion(a,b,0);
  r.fixed=attackWindow(a,b,0,b.timing.strike.frame);
  return r;
}
test('offline joint moves fit direct and pitch-scaled delayed taps alongside measured pulse response',()=>{
  for(const [rate,key] of [[44100,45],[48000,64]]){
    const x=gesture(rate,key,{touchReturn3:17,freeReturn2:-14,touchReturn0:11},-2);
    const y=gesture(rate,key),old=y.left.slice(),r=report(x,y,key);
    const open=new Set(['touchReturn3','freeReturn2','touchReturn0','strikeLift']);
    const vector=c=>contactVector(x,c,r,r,weights);
    const probe=vector(gesture(rate,key,{},1));
    const moves=jointReturns(x,y,r,key,{},open,weights,[
      {id:'strikeLift',delta:1,vector:probe},
      {id:'tip',delta:1,vector:probe}, // locked
      {id:'strikeLift',delta:1,vector:[NaN]}
    ]);
    assert.ok(moves.length>0&&moves.length<=10);
    assert.equal(new Set(moves.map(m=>JSON.stringify(m))).size,moves.length);
    assert.deepEqual(y.left,old);
    assert.ok(moves.every(m=>Object.keys(m).every(id=>open.has(id))));
    assert.ok(moves.some(m=>m.touchReturn3>0&&m.freeReturn2<0&&m.strikeLift<0));
    assert.ok(moves.some(m=>m.touchReturn0>0));
    const first=moves.slice(0,4);
    assert.ok(first.some(m=>!m.touchReturn0));
    assert.ok(first.some(m=>m.strikeLift<0)&&first.some(m=>!m.strikeLift));
    const energy=c=>vector(c).reduce((a,v)=>a+v*v,0);
    assert.ok(moves.some(m=>energy(gesture(rate,key,m,m.strikeLift))<.5*energy(y)));
  }
});
test('joint returns hold locks, honor knob limits and skip unreliable events and exact identity',()=>{
  const key=51,rate=48000;
  const x=gesture(rate,key,{touchReturn2:27}),y=gesture(rate,key);
  const r=report(x,y,key);
  const open=new Set(['touchReturn2','freeReturn7']);
  const fit=(data,o=open,values={},w=weights)=>jointReturns(x,y,data,key,values,o,w,[]);
  assert.deepEqual(fit(r,new Set(['strikeLift','touchReturn8','freeReturn99'])),[]);
  assert.deepEqual(fit({...r,fixed:null}),[]);
  assert.deepEqual(fit({...r,b:{...r.b,quietMs:null}}),[]);
  assert.deepEqual(fit({...r,a:{...r.a,strike:{...r.a.strike,fallback:true}}}),[]);
  assert.deepEqual(fit({...r,b:{...r.b,strike:{...r.b.strike,confidence:.2}}}),[]);
  assert.deepEqual(fit(r,open,{},{energyTiming:0,contactWave:0}),[]);
  assert.deepEqual(jointReturns(y,y,report(y,y,key),key,{},open,weights,[]),[]);
  const bounded=fit(r,new Set(['touchReturn2']),{touchReturn2:36});
  assert.ok(bounded.length>0);
  assert.ok(bounded.every(m=>m.touchReturn2>0&&m.touchReturn2<=2));
});
