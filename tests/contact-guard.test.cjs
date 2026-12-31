const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {describeMotion,compareMotion,attackWindow}=load('audio/attack-motion');
const {quietCost,signedSweep,approachIssue,protectsApproach}=load('audio/contact-guard');
const {gm,makeTrack}=load('core/project');
const {matchFields}=load('audio/match-fields');
const {risePlans,riseGap,riseKeys}=load('audio/rise-fit');
const {SampleRise}=load('audio/sample-rise');

const near=(x,y)=>assert(Math.abs(x-y)<1e-6,`${x} differs from ${y}`);
function clip(f,rate=48000){
  const left=Float32Array.from({length:Math.round(.08*rate)},(_,i)=>f(i,rate));
  return {left,right:left.map(x=>-x),rate};
}
const ramp=i=>i<192?0:i<480?.012+.07*(i-192)/288:1;
const describe=(x,event=false,start=0,end=.08)=>describeMotion(x,{start,end,notes:[{key:43}]},event);
function meter(target,take,anchor=480,event=false){
  const a=describe(target,event),b=describe(take,event),m=compareMotion(a,b,0);
  m.fixed=attackWindow(a,b,0,anchor);
  return m;
}

test('the 6 ms approach, final 1 ms and 10 ms anchor are separate from the sustained marker',()=>{
  const x=clip(i=>i<192?0:i<432?.025:i<480?.08:1);
  const a=describe(x).timing,b=describe(x,true).timing;
  assert.equal(a.lead,undefined);
  assert(b.lead);
  assert.deepEqual(a.approach,b.approach);
  const q=a.approach.quiet;
  near(q.gapMs,6);
  near(q.level,Math.sqrt((5*.025**2+.08**2)/6));
  near(q.last,.08);
  assert(q.supported&&q.occupied===6);
  assert.equal(q.bins.length,16);
  for(const z of q.bins.slice(6))near(z,1);
  const scaled=describe(clip(i=>x.left[i]*.125)).timing.approach;
  near(scaled.quiet.level,q.level);
  near(scaled.quiet.last,q.last);
  const onlyLast=describe(clip(i=>i<440?0:i<480?.04:1),true).timing;
  assert(onlyLast.approach.quiet.last>0);
  assert.equal(onlyLast.approach.quiet.supported,false);
  assert.equal(onlyLast.lead.occupancy,0);
});

test('the stereo sweep is signed, uses every quarter percent and respects the measured bounds',()=>{
  const x=clip(ramp),y=clip(i=>-ramp(i));
  const trace=c=>describe(c,false,.002).timing.approach;
  const a=trace(x),b=trace(y);
  assert.equal(a.start,96);
  assert.equal(a.frames.length,37);
  for(const [k,f] of a.frames.entries()){
    assert.equal(f+a.start,x.left.findIndex(z=>z>=(k+4)/400));
  }
  const sweep=signedSweep(x,y,a,b);
  near(sweep.mean,-1);
  assert.equal(sweep.negative,37);
  assert(sweep.values.every(z=>z===-1));
  assert.equal(signedSweep(x,{...y,rate:44100},a,b),undefined);
  const short=describe(x,false,0,.014).timing.approach;
  assert.equal(short.quiet,undefined);
  assert.equal(signedSweep(x,x,short,short),undefined);
  assert.equal(describe(clip(()=>0)).timing.approach,undefined);
  assert.equal(describe(clip(i=>i<50?0:1)).timing.approach.quiet,undefined);
});

test('an isolated 1% click and a false 5% marker cannot trigger a new rise',()=>{
  const dry=clip(i=>i<480?0:1);
  const x=clip(i=>i===80?.02:ramp(i));
  const y=clip(i=>i===230?.07:ramp(i));
  for(const event of [true,false]){
    assert(riseGap(meter(clip(ramp),dry,480,event)));
    for(const target of [x,y]){
      const m=meter(target,dry,480,event);
      assert(!m.a.approach.stable);
      assert.equal(riseGap(m),undefined);
    }
  }
});

test('late fits preserve fixed markers and every measured onset, and reject sound added in silence',()=>{
  const x=clip(ramp),m=meter(x,x);
  assert(protectsApproach(x,x,x,m,m));
  function changes(edit){
    const t=structuredClone(m);
    edit(t);
    return approachIssue(x,x,x,m,t);
  }
  assert.equal(changes(t=>t.fixed.full-=.003),undefined);
  assert.equal(changes(t=>t.fixed.full-=.0031),'fixed attack');
  assert.equal(changes(t=>t.fixed.frames.bFrame++),'fixed attack');
  for(const i of [0,1,2])assert.equal(changes(t=>t.onsets[i].correlation-=.013),'onset');
  assert.equal(changes(t=>t.b.approach.quiet.last*=1.8),'final millisecond');
  assert.equal(changes(t=>t.b.approach.quiet.level*=1.3),'quiet level');
  assert.equal(changes(t=>t.b.approach.quiet.bins[8]*=2),'attack envelope');
  assert.equal(changes(t=>t.b.approach.quiet.bins[3]*=2),'quiet envelope');
  assert.equal(changes(t=>t.b.approach.quiet.supported=false),'lost contact');
  const pre=clip(i=>i===10?.002:ramp(i));
  assert.equal(approachIssue(x,x,pre,m,meter(x,pre)),'shifted start');
  const inverted=clip(i=>-ramp(i));
  assert.equal(approachIssue(x,x,inverted,m,m),'threshold sweep');
  assert(!protectsApproach(x,x,x,m,undefined));
});

test('the existing rise controls recover quieter attacks across rates without advancing the voice',()=>{
  const signal=new AbortController().signal;
  const fields=matchFields(makeTrack(gm(33,'Finger Bass')),'deep','instrument');
  for(const [rate,hz] of [[22050,82.4],[44100,146.8],[48000,196],[96000,247]]){
    const delay=Math.round(.006*rate);
    const play=s=>{
      const shape=s?new SampleRise(rate,s):undefined;
      return clip(i=>i<delay?0:(.58+.18*Math.cos(2*Math.PI*hz*(i-delay)/rate))*(shape?shape.gain(i-delay):1),rate);
    };
    const target=play({sampleRise:7,samplePress:2,sampleShoulder:13,sampleOpen:3}),played=play();
    const motion=meter(target,played,delay),pair={target,played,delay,motion};
    assert(motion.a.approach.quiet.supported);
    const cost=m=>quietCost(m.a.approach.quiet,m.b.approach.quiet);
    const plans=risePlans([pair],fields,signal);
    assert(plans.length>0&&plans.length<=2);
    assert(plans.some(delta=>{
      const contour={};
      for(const field of fields){
        const id=field.id.slice(8);
        if(riseKeys.includes(id))contour[id]=field.value+(delta[id]??0);
      }
      const after=play(contour),fit=meter(target,after,delay);
      assert(after.left.slice(0,delay).every(z=>z===0));
      return cost(fit)<cost(motion)*.25&&fit.fixed.full>motion.fixed.full&&
        protectsApproach(target,played,after,motion,fit);
    }),`rate ${rate}`);
  }
});
