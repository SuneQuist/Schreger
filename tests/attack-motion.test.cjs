const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {describeMotion,compareMotion,attackWindow}=require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),'audio/attack-motion'));
const near=(x,y,tol=1e-6)=>assert.ok(Number.isFinite(x)&&Math.abs(x-y)<=tol,x+' differs from '+y);
function fixture(signal,rate=48000,duration=.24) {
  const left=Float32Array.from({length:Math.round(duration*rate)},(_,i)=>signal(i/rate,i));
  return {left,right:left.map(v=>-v),rate};
}
const describe=(clip,opts={})=>describeMotion(clip,{start:0,end:clip.left.length/clip.rate,notes:[{key:45}],...opts});
const tone=(t,hz,phase=0)=>Math.cos(t*2*Math.PI*hz+phase);
const example=t=>.5*tone(t,110)+.2*tone(t,220)+.2*tone(t,330)+.1*tone(t,2800)+.1*tone(t,8900);

test('a digital pad changes the clock but leaves aligned shape and phase intact',()=>{
  const take=(delay,polarity=1)=>describe(fixture((_,i)=>{
    const t=(i-delay)/48000;
    return t<0||t>=.21?0:polarity*example(t);
  }));
  const a=take(600),b=take(956,-1);
  const out=compareMotion(a,b,356,-1);
  assert.equal(out.b.firstFrame,956);
  near(out.b.quietMs-out.a.quietMs,356/48);
  assert.equal(out.legacy,null); // Both leading 10 ms excerpts are silent.
  near(out.audible,-1);
  near(out.low,-1,1e-5);
  near(out.high,-1,1e-5);
  for(const x of out.onsets)near(x.correlation,-1);
  assert.ok(out.partials.length>=9);
  for(const row of out.partials)near(row.degrees,0);
  for(const error of Object.values(out.errors))near(error,0,1e-4);
  const raw=compareMotion(a,b,356);
  assert.ok(raw.errors.contactWave>.5&&raw.errors.lowPhase>.9);
});

test('quiet precursor, audible onset, actual silence and common-lag attack remain distinct',()=>{
  const a=describe(fixture((t,i)=>i===80?.02:i<320?0:example(t)));
  const b=describe(fixture((t,i)=>i<240?0:i===240?.001:i<320?0:example(t)));
  const report=compareMotion(a,b,0);
  assert.equal(report.b.firstFrame,240);
  near(report.b.quietMs,320/48);
  near(report.a.quietMs,80/48);
  near(report.a.mainMs,320/48);
  near(report.audible,1);
  assert.ok(report.legacy<report.audible);
  assert.deepEqual(report.onsets.map(x=>x.percent),[1,5,10]);
  assert.ok(report.onsets[0].correlation<report.onsets[2].correlation);
  assert.equal(compareMotion(a,b,331).audible,null);
});

test('a shared start and a detected onset can differ by one frame without a new lag search',()=>{
  const a=describe(fixture((t,i)=>i<86?0:example(t)));
  const b=describe(fixture((t,i)=>i<293?0:example(t)));
  const report=compareMotion(a,b,-86);
  const fixed=attackWindow(a,b,-86,292,true);
  assert.deepEqual(report.windows.legacy,{aFrame:86,bFrame:0,count:480});
  assert.deepEqual(report.windows.audible,{aFrame:379,bFrame:293,count:480});
  assert.deepEqual(fixed.frames,{aFrame:378,bFrame:292,count:480});
  assert.ok(Number.isFinite(fixed.above550));
  assert.notEqual(fixed.full,report.audible);
  assert.equal(attackWindow(a,b,-86,b.start).full,report.audible);
  assert.equal(attackWindow(a,b,500,292),null);
  assert.throws(()=>attackWindow(a,b,-86,292.5),/integer/);
  assert.equal(b.start,293);
});

test('only consistent reference crossings give the band order a separate vote',()=>{
  const clip=describe(fixture(example));
  const leads=(...ms)=>({...clip,timing:{...clip.timing,
    gates:clip.timing.gates.map((gate,i)=>({...gate,leadMs:ms[i]}))}});
  const later=leads(2,2,2);
  const stable=compareMotion(leads(-2,-1,-1),later,0);
  assert.equal(stable.stableOrder,true);
  assert.ok(stable.errors.energyTiming>0);
  for(const ms of [[-2,-1,1],[-2,-1,null],[0,2,2]]){
    const uncertain=compareMotion(leads(...ms),later,0);
    assert.equal(uncertain.stableOrder,false);
    near(uncertain.errors.energyTiming,0);
  }
});

test('the first half and crossing quantiles expose a reversal of mid and treble energy',()=>{
  const pulse=(t,center)=>Math.exp(-(((t-center)/.003)**2));
  for(const rate of [44100,48000,96000]) {
    const sound=(a,b)=>describe(fixture(t=>.2*tone(t,110)+
      pulse(t,.01)*tone(t,a)+pulse(t,.03)*tone(t,b),rate));
    const early=sound(3100,8700),late=sound(8700,3100);
    const out=compareMotion(early,late,0);
    for(const [x,y] of out.a.gates.map((x,i)=>[x,out.b.gates[i]])) {
      near(x.mid.t50,10,.2);
      near(x.high.t50,30,.2);
      near(x.leadMs,-20,.3);
      near(y.leadMs,20,.3);
      assert.ok(x.mid.firstHalf>99&&y.mid.firstHalf<1);
      assert.ok(x.mid.t10<x.mid.t25&&x.mid.t25<x.mid.t50&&x.mid.t50<x.mid.t75);
    }
    assert.ok(out.errors.energyTiming>.5);
    near(compareMotion(early,early,0).errors.energyTiming,0);
  }
});

test('a moving H2 reports a signed offset, separate from a constant initial phase',()=>{
  const take=phase=>describe(fixture(t=>.3*tone(t,110)+.2*tone(t,220,phase(t))+.2*tone(t,330)));
  const base=take(()=>0);
  const fixed=compareMotion(base,take(()=>Math.PI/3),0);
  const moving=compareMotion(base,take(t=>t<.12?0:Math.PI/3),0);
  for(const row of fixed.partials)near(row.degrees,row.h===2?60:0,1);
  const h2=moving.partials.filter(row=>row.h===2);
  near(h2[0].degrees,0);
  near(h2.at(-1).degrees,60,1);
  assert.ok(fixed.errors.phaseEvolution<.01);
  assert.ok(moving.errors.phaseEvolution>.01);
});

test('missing evidence stays null for a short attack, an unpitched event or unavailable bandwidth',()=>{
  const x=fixture(example);
  const same=arg=>compareMotion(arg,arg,0);
  const allMissing=report=>assert.ok(Object.values(report.errors).every(x=>x===null));
  allMissing(same(describe(fixture(()=>0))));
  allMissing(same(describe(x,{release:.009})));
  allMissing(same(describe(x,{notes:[{key:45},{key:57}]})));
  const brief=same(describe(x,{release:.025}));
  assert.equal(brief.errors.energyTiming,null);
  assert.equal(brief.errors.phaseEvolution,null);
  near(brief.errors.contactWave,0);
  const drum=same(describe(x,{drum:true}));
  assert.equal(drum.partials.length,0);
  assert.equal(drum.errors.phaseEvolution,null);
  const lowRate=describe(fixture(example,8000));
  const result=same(lowRate);
  assert.equal(result.high,null);
  for(const g of result.a.gates)assert.equal(g.mid??g.high??g.leadMs,null);
  const mixed=compareMotion(describe(x),lowRate,0);
  assert.equal(mixed.audible,null);
  assert.equal(mixed.errors.lowPhase,null);
  assert.equal(mixed.errors.contactWave,null);
  assert.equal(mixed.errors.phaseEvolution,null);
  assert.ok(Number.isFinite(mixed.errors.energyTiming));
  assert.throws(()=>compareMotion(lowRate,lowRate,.5),/integer/);
  assert.throws(()=>describe({...x,right:x.right.subarray(1)}),/Invalid/);
  assert.throws(()=>describe(fixture(()=>NaN)),/Invalid/);
});
