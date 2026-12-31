const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {contactMoves,contactVector}=load('audio/strike-search');
const {PartialPath,ContactEdge}=load('audio/partial-path');
const {scoreMotion}=load('audio/motion-score');

test('joint steps use correlated derivatives, skip incomplete readings and respect the trust region',()=>{
  const base=[.5,-1];
  for(const plan of contactMoves(base,[
    {id:'a',delta:2,vector:[1.5,-1]},
    {id:'b',delta:1,vector:[1.5,0]},
    {id:'c',delta:1,vector:[0]}
  ])){
    assert.ok(Math.abs(plan.a+3)<.03);
    assert.ok(Math.abs(plan.b-1)<.02);
    assert.equal(plan.c,undefined);
  }
  for(const p of contactMoves([500],[{id:'a',delta:-.5,vector:[501]}]))assert.equal(p.a,1.5);
  assert.deepEqual(contactMoves([0],[]),[]);
});
test('probes measure fixed contact frames even when the candidate changes gates',()=>{
  const a=Float32Array.from({length:400},(_,i)=>Math.sin(i*.15));
  const x={left:a,right:a,rate:32000};
  const base={a:{mainMs:1,gates:[]},b:{mainMs:1,gates:[]},fixed:{frames:{aFrame:20,bFrame:20,count:320}},polarity:1};
  const trial={...base,b:{mainMs:10,gates:[]}};
  const w={energyTiming:100,contactWave:100};
  assert.ok(contactVector(x,x,base,trial,w).every(v=>v===0));
  assert.equal(contactVector(x,{...x,rate:48000},base,trial,w),undefined);
  assert.equal(contactVector(x,x,trial,base,w),undefined);
});
test('stable audible and threshold windows improve contact cost while quiet gates remain represented',()=>{
  function read(fixed,soft,main){
    const r={a:{mainMs:6,quietMs:0},b:{mainMs:1,quietMs:0},fixed:{full:fixed},polarity:1,
      errors:{energyTiming:0,contactWave:.1},onsets:[1,5,10].map(percent=>{
        const correlation=percent===10?main:soft;
        return {percent,correlation,jitter:[correlation,null,correlation,null,correlation]};
      })};
    scoreMotion(r);
    return r.errors.contactWave;
  }
  const match={a:{},b:{},fixed:{full:1},polarity:1,errors:{contactWave:0},
    onsets:[{percent:10,correlation:1,jitter:[.7,.9,1,.9,.7]}]};
  scoreMotion(match);
  assert.equal(match.errors.contactWave,0);
  assert.ok(read(.9,0,.8)<read(.4,.1,.8));
  assert.ok(read(.9,.2,.8)<read(.9,0,.8));
  assert.ok(read(.9,0,.8)<read(.9,0,.6));
});
test('partial paths follow the played pitch and rotate an existing mode with no excitation',()=>{
  for(const rate of [32000,44100,48000,96000])for(const root of [65.4,147,330]){
    const s={turnStart5:90,turnBody5:90,turnEnd5:90,pickTurn:30,tip:1};
    const p=PartialPath.create(rate,root,s),edge=ContactEdge.create(rate,root,s);
    assert.equal(PartialPath.create(rate,root,{}),undefined);
    assert.equal(ContactEdge.create(rate,root,{}),undefined);
    let dot=0,power=0;
    for(let i=0;i<.33*rate;i++){
      const arg=2*Math.PI*root*5*i/rate,x=i<rate*.02?0:Math.sin(arg);
      const y=p.process(edge.process(x,i),i);
      assert.ok(Number.isFinite(y));
      if(!x||i>=.3*rate)assert.equal(y,x);
      if(i>.08*rate&&i<.18*rate){dot+=y*Math.cos(arg);power+=y*y;}
    }
    assert.ok(Math.abs(dot/power-1)<.04);
  }
});
const {ContactReturn}=load('audio/contact-return');
const {returnPlans}=load('audio/return-fit');
test('short contact returns change delay with pitch and leave sustain and silence alone',()=>{
  for(const root of [125,250,375]){
    const voice=ContactReturn.create(48000,root,{touchReturn3:20});
    const y=Array.from({length:2000},(_,i)=>voice.process([48,630].includes(i)?1:0,i));
    const peak=48+48000/(32*root);
    assert.ok(Math.abs(y[Math.floor(peak)]-.2*(1-peak%1))<1e-8);
    assert.ok(y.slice(0,48).every(v=>v===0)&&y.slice(631).every(v=>v===0));
  }
  assert.equal(ContactReturn.create(48000,110,{}),undefined);
});
test('reflected contact suggestions respect locks, polarity, and absent frames',()=>{
  const x=Float32Array.from({length:1600},(_,i)=>Math.sin(i*.15));
  const y=Float32Array.from(x,(v,i)=>v+.25*(x[i-8]||0));
  const clip=left=>({rate:48000,left,right:left});
  const data={mainMs:1,quietMs:0,gates:[]};
  const r={a:data,b:data,fixed:{frames:{aFrame:20,bFrame:20,count:480}},polarity:1};
  const open=new Set(['touchReturn3','freeReturn1']);
  const moves=returnPlans(clip(y),clip(x),r,60,open);
  assert.ok(moves.length&&moves.every(m=>Object.keys(m).every(k=>open.has(k))));
  assert.ok(moves.some(m=>m.touchReturn3>0));
  assert.deepEqual(returnPlans(clip(y),clip(x),r,60,new Set()),[]);
  assert.deepEqual(returnPlans(clip(y),clip(x),{...r,fixed:null},60,open),[]);
  for(const m of returnPlans(clip(x),clip(x.map(v=>-v)),{...r,polarity:-1},60,open))
    assert.ok(Object.values(m).every(v=>!v));
});
