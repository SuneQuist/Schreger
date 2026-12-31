const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {describeMotion,compareMotion,gateWeight,attackWindow}=load('audio/attack-motion');
const {scoreMotion}=load('audio/motion-score');
const {detailScores}=load('audio/detail-fit');
const {contactVector}=load('audio/strike-search');
function clip(signal,rate=48000,ms=90){
  const left=Float32Array.from({length:Math.round(rate*ms/1000)},(_,i)=>signal(i));
  return {rate,left,right:left.map(x=>-x)};
}
const desc=(c,enabled=true)=>describeMotion(c,{start:0,end:c.left.length/c.rate,notes:[{key:43}]},enabled);
function precursor(level,rate=48000){
  const main=Math.round(.01*rate);
  return clip(i=>{
    const t=(i-main)/rate;
    if(i===main-Math.round(.002*rate))return level;
    if(i<main)return t>=-.006?.02:0;
    return .6+.2*Math.cos(2400*2*Math.PI*t)+.2*Math.cos(8000*2*Math.PI*t);
  },rate);
}

test('sustained timing separates a barely sub-threshold peak and records both sweep clocks',()=>{
  for(const fs of [8000,44100,48000,96000]){
    const a=desc(precursor(.099,fs)),b=desc(precursor(.101,fs));
    const r=compareMotion(a,b,0);
    assert.deepEqual(r.sweep.map(x=>x.percent),[9,9.5,9.8,10,10.2,10.5,11]);
    assert.ok(r.sweep.every(s=>s.aFrame===s.bFrame&&s.correlation>.99999));
    assert.ok(r.sweep[3].rawAFrame>r.sweep[3].rawBFrame);
    assert.ok(r.sameEvent.full>.99999);
    assert.equal(r.a.strike.rangeMs,0);
    assert.ok(r.a.strike.rawRangeMs>1.9);
    assert.ok(r.a.lead.durationMs>5.9&&r.a.lead.durationMs<6.1);
    assert.equal(r.a.lead.occupancy,1);
    assert.equal(r.a.lead.shape.length,4);
    assert.ok(Math.abs(r.a.lead.shape.reduce((s,n)=>s+n,0)-1)<1e-8);
    assert.ok(gateWeight(r.a,1)<gateWeight(r.a,5)&&gateWeight(r.a,5)<gateWeight(r.a,10));
    assert.ok(!desc(precursor(.101,fs),false).timing.strike);
    assert.ok(desc(precursor(.101,fs),false).timing.mainMs<r.b.mainMs);
  }
});

test('half-window support is inclusive, sparse events fall back and silence stays unmeasured',()=>{
  const front=n=>desc(clip(i=>i<2*n&&i%2===0?.125:i===48?1:0));
  assert.equal(front(12).timing.strike.fallback,false);
  assert.equal(front(11).timing.strike.fallback,true);
  const x=desc(clip(i=>i===6?1:0,48000,.2));
  assert.equal(x.timing.strike.frame,6);
  assert.ok(x.timing.strike.confidence<.2);
  assert.equal(x.timing.lead.occupancy,null);
  assert.equal(compareMotion(x,x,0).sameEvent,undefined);
  assert.equal(desc(clip(()=>1e-10)).timing.strike,undefined);
});

test('event identity survives global scaling and lead evidence never borrows the fixed window',()=>{
  const a=desc(precursor(.099)),c=precursor(.099);
  const b=desc({...c,left:c.left.map(x=>x/2),right:c.right.map(x=>x/2)});
  const r=compareMotion(a,b,0);
  r.fixed=attackWindow(a,b,0,480);
  scoreMotion(r);
  assert.ok(r.leadError<1e-8);
  assert.ok(r.errors.contactWave<1e-8&&r.errors.energyTiming<1e-8);
  assert.ok(detailScores({rows:[],thresholds:[],h2:[]},r).contact<1e-8);
  const offset=compareMotion(a,b,0);
  offset.fixed=attackWindow(a,b,8,480);
  scoreMotion(offset);
  assert.ok(offset.errors.contactWave>0);
  assert.ok(offset.sameEvent.full>.99999);
});

test('local slice derivatives keep the anchor until the trial is rescored',()=>{
  const c=precursor(.099),a=desc(c),base=compareMotion(a,a,0);
  base.fixed=attackWindow(a,a,0,480);
  const weights={energyTiming:100,contactWave:100};
  const shifted=desc(clip(i=>i<360?0:.7+.15*Math.cos(.3*i)+.1*Math.cos(i)));
  const trial=compareMotion(a,shifted,0);
  assert.notEqual(trial.b.strike.frame,base.b.strike.frame);
  assert.ok(trial.attackProfile.slices>0);
  // Supply an unrelated measured trial while leaving the actual samples
  // unchanged. A gate jump in the trial report must not affect the vector.
  const v=contactVector(c,c,base,trial,weights);
  assert.ok(v.length>4*480&&v.every(x=>Math.abs(x)<1e-8));
  assert.ok(contactVector(c,shifted.clip,base,trial,weights).some(x=>Math.abs(x)>.01));
});
