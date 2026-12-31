const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {describeMotion,compareMotion,attackWindow}=load('audio/attack-motion');
const {harmonicPlans,bindHarmonics}=load('audio/harmonic-fit');
const {PartialPath}=load('audio/partial-path');
const {describeRing,compareRing}=load('audio/ring-analysis');
const {BridgeVoice}=load('audio/bridge-voice');
const {bridgePlans}=load('audio/bridge-fit');

test('neutral, out-of-range and undriven bridge voices are silent or bypassed',()=>{
  const opts={bridgeMotion:75,bridgeRatio:16,gapRatio:29,gapWidth:.42,gapDepth:-12};
  assert.equal(BridgeVoice.create(48000,110,{}),undefined);
  assert.equal(BridgeVoice.create(48000,110,{...opts,bridgeMotion:0,gapDepth:0}),undefined);
  assert.equal(BridgeVoice.create(22050,880,opts),undefined);
  const a=BridgeVoice.create(48000,110,opts),b=BridgeVoice.create(48000,110,opts);
  for(let i=0;i<12000;i++){
    assert.equal(a.process(0,i),0);
    const x=Math.sin(i*.27)*.1,y=b.process(x,i);
    if(i<=960)assert.equal(y,x);
    assert.ok(Number.isFinite(y));
  }
});

test('the sustain valley follows pitch and spares both adjacent lines',()=>{
  for(const [root,rate] of [[85,44100],[160,48000],[235,96000]]){
    const gain=ratio=>{
      const v=new BridgeVoice(rate,root,{gapDepth:-12,gapRatio:19,gapWidth:.5});
      let dry=0,wet=0;
      for(let i=0;i<rate*.25;i++){
        const x=Math.cos(2*Math.PI*ratio*root*i/rate);
        const y=v.process(x,i);
        if(i<rate*.04)assert.equal(x,y);
        if(i>rate*.15){dry+=x*x;wet+=y*y;}
      }
      return 10*Math.log10(wet/dry);
    };
    assert.ok(Math.abs(gain(19)+12)<.02);
    assert.ok(gain(18.5)>-1.1&&gain(19.5)>-1.1);
  }
});

test('coupling redistributes the driven partial and scales linearly with excitation',()=>{
  const settings={bridgeMotion:80,bridgeRatio:12};
  const rate=48000,root=140;
  const a=BridgeVoice.create(rate,root,settings),b=BridgeVoice.create(rate,root,settings);
  const omega=2*Math.PI*root/rate;
  let real=0,imag=0,power=0,n=0;
  for(let i=0;i<rate*.155;i++){
    const x=Math.sin(omega*12*i),y=a.process(x,i);
    assert.equal(b.process(.25*x,i),.25*y);
    if(i<rate*.08)continue;
    const theta=omega*(12+1/Math.sqrt(6))*i;
    real+=(y-x)*Math.cos(theta);
    imag+=(y-x)*Math.sin(theta);
    power+=y*y;
    n++;
  }
  assert.ok(2*Math.hypot(real,imag)/n>.2);
  assert.ok(power/n>.3&&power/n<.7);
});

function signature(key,ratio,rate,extra=0,rough=false){
  const root=440*2**((key-69)/12);
  const x=Float32Array.from({length:Math.round(rate*.224)},(_,i)=>{
    const tone=r=>Math.cos(2*Math.PI*root*r*i/rate);
    let v=.4*tone(1)+.14*(tone(ratio-.5)+tone(ratio+.5))+.1*tone(9);
    if(extra) for(let j=-3;j<=3;j++) v+=extra*Math.sin(j*3.4+2)*tone(ratio+j*.1);
    if(rough) for(let j=0;j<20;j++)v+=.01*Math.sin(1+j*.31)*tone(8+j/9);
    return v;
  });
  return describeRing(describeMotion({rate,left:x,right:x},{start:0,end:.224,notes:[{key}]}));
}

test('joint and isolated bridge proposals follow measured peaks across notes and rates',()=>{
  for(const [key,ratio,rate] of [[45,23,44100],[50,19,48000],[57,14,96000]]){
    const a=signature(key,ratio,rate,0,true),b=signature(key,ratio,rate,.029);
    const plans=bridgePlans({ringing:compareRing(a,b)},key);
    assert.ok(Math.abs(plans[0].gapRatio-ratio)<.05);
    assert.ok(plans[0].gapDepth<0&&plans[0].gapDepth>=-18);
    assert.ok(plans[0].bridgeMotion>0&&plans[0].bridgeMotion<=100);
    assert.ok(Math.abs(plans[0].bridgeRatio-9)<=2);
    assert.ok(plans.some(p=>p.bridgeMotion&&!p.gapDepth));
    assert.ok(plans.some(p=>p.gapDepth&&!p.bridgeMotion));
    assert.deepEqual(bridgePlans({ringing:compareRing(a,a)},key),[]);
    for(const frame of b.mid.frames)frame.peaks=[];
    assert.ok(!bridgePlans({ringing:compareRing(a,b)},key).some(p=>p.gapDepth));
  }
  assert.deepEqual(bridgePlans(undefined,50),[]);
});

test('harmonic moves invert a drifting partial at fixed lag, independent of global gain and stereo polarity',()=>{
  const key=52,rate=48000,root=440*2**((key-69)/12),lag=59;
  const window={start:0,end:.23,notes:[{key}]};
  function make(gain,delay,drift){
    const left=Float32Array.from({length:Math.floor(rate*.23)},(_,i)=>{
      if(i<delay)return 0;
      const t=(i-delay)/rate,w=2*Math.PI*root*t;
      const angle=drift?(100-800*t)*Math.PI/180:0;
      return gain*(.4*Math.cos(w)+(drift?.085:.06)*Math.cos(5*w+angle));
    });
    return describeMotion({rate,left,right:left.map(x=>-x)},window);
  }
  const a=make(.5,0,true),b=make(1,lag,false);
  function compare(a,b){
    const report=compareMotion(a,b,lag);
    report.fixed=attackWindow(a,b,lag,lag);
    bindHarmonics(report,a,b);
    return report;
  }
  const report=compare(a,b),plans=harmonicPlans(report,key);
  assert.ok(plans.length<=5);
  assert.ok(Math.abs(plans[0].turnStart5-72)<3);
  assert.ok(Math.abs(plans[0].turnBody5-20)<3);
  assert.ok(Math.abs(plans[0].turnEnd5+44)<3);
  assert.ok(plans[0].arcBody5>1.5&&plans[0].arcBody5<4);
  assert.ok(plans.every(p=>!Object.keys(p).some(k=>/[2346]$/.test(k))));
  const v=PartialPath.create(rate,root,plans[0]);
  const samples=b.clip.left.map((x,i)=>v.process(x,i));
  const corrected=describeMotion({rate,left:samples,right:samples.map(x=>-x)},window);
  const error=x=>a.clip.left.slice(0,-lag).reduce((s,y,i)=>s+(y-.5*x.clip.left[i+lag])**2,0);
  assert.ok(error(corrected)<error(b)*.4);
  assert.deepEqual(harmonicPlans(compare(make(.5,0,false),b),key),[]);
  assert.deepEqual(harmonicPlans(report,key+1),[]);
  assert.deepEqual(harmonicPlans({...report,fixed:undefined},key),[]);
});
