const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),'audio',id));
const {describeMotion,compareMotion,attackSlices}=load('attack-motion');
const {AttackShape}=load('attack-shape');
const {evolutionPlan}=load('evolution-fit');
const near=(x,y,tol=1e-8)=>assert.ok(Math.abs(x-y)<tol,x+' vs '+y);
function render(settings,signal=()=>1,offset=0,rate=48000){
  const voice=AttackShape.create(rate,110,settings,offset);
  return Float64Array.from({length:Math.round(.05*rate)},(_,i)=>voice?voice.process(signal(i),i):signal(i));
}
const db=(x,start,end)=>10*Math.log10(x.slice(48*start,48*end).reduce((s,v)=>s+v*v,0)/(48*(end-start)));
test('RC41 profiles are unchanged at default values. Timing controls alone never activate a filter',()=>{
  const defaults={strikeLift:0,strikeTime:13.5,strikeWidth:6,recovery:0,recoveryTime:24,
    midSecond:0,airSecond:0,midReturn:18,airReturn:18};
  const old={midPulse:6,airPulse:-2,lowPunch:-3,lowBody:-.1,midFront:3,airFront:2,midAngle:10};
  assert.equal(AttackShape.create(48000,110,{...defaults,midReturn:12,strikeTime:21,recoveryTime:31}),undefined);
  const x=i=>Math.sin(.21*i)+Math.sin(1.14*i);
  for(const offset of [0,233])
    assert.deepEqual(render({...old,...defaults},x,offset),render(old,x,offset));
});
test('second accent and late recovery have distinct clocks shared across delayed courses',()=>{
  const second={strikeLift:4,strikeTime:12,strikeWidth:8},late={recovery:-2,recoveryTime:22};
  const a=render(second),b=render(late),c=render({...second,...late});
  assert.deepEqual(c.slice(0,22*48),a.slice(0,22*48));
  assert.deepEqual(c.slice(17*48),b.slice(17*48));
  near(db(c,10,14),4);
  near(db(c,25,36),-2);
  near(db(c,0,8),0);
  near(db(c,40,49),0);
  const delayed=render({...second,...late},undefined,10*48);
  for(let i=0;i<36*48;i++)near(delayed[i],c[i+10*48]);
  for(const rate of [8000,44100,96000]){
    const wet=render({strikeLift:6,strikeTime:25,strikeWidth:16,recovery:6,recoveryTime:14},undefined,0,rate);
    assert.ok(wet.every(v=>Number.isFinite(v)&&v>=.9999&&v<2));
    near(wet[Math.ceil(rate*.04)],1);
  }
});
test('band-specific second accents work independently of the first pulse and its return time',()=>{
  for(const [band,hz] of [['mid',3200],['air',9000]]){
    const x=i=>Math.sin(i*2*Math.PI*hz/48000);
    const dry=render({},x);
    const second=render({[band+'Second']:-4,strikeTime:17,strikeWidth:10},x);
    near(db(second,15,19)-db(dry,15,19),-4,.001);
    assert.deepEqual(second.slice(0,11*48),dry.slice(0,11*48));
    const s={[band+'Pulse']:6,[band+'Comp']:25};
    const early=render({...s,[band+'Return']:11},x),late=render({...s,[band+'Return']:30},x);
    near(db(early,21,26)-db(dry,21,26),0);
    near(db(late,21,26)-db(dry,21,26),-1.5,.001);
    assert.deepEqual(early.slice(40*48),late.slice(40*48));
  }
});
const clip=(power,rate=48000)=>{
  const left=Float64Array.from({length:Math.round(rate*.05)},(_,i)=>Math.sqrt(power[Math.floor(i*200/rate)]??1));
  return {left,right:left.map(v=>-v),rate};
};
const read=x=>describeMotion(x,{start:0,end:.05,notes:[{key:43}]});
test('eight absolute 5 ms windows avoid 44.1 kHz drift and respond to redistribution inside formerly combined intervals',()=>{
  const x=read(clip([],44100));
  for(const gate of x.timing.gates){
    const shares=attackSlices(gate.full);
    for(let i=0;i<8;i++)near(shares[i],100*(Math.round((i+1)*220.5)-Math.round(i*220.5))/1764);
    near(shares.reduce((a,b)=>a+b),100);
  }
  const a=read(clip([1,1,1.5,.5,1.3,1,.7,1])),b=read(clip([]));
  for(const key of ['first5','first10','firstHalf','first40'])
    near(a.timing.gates[2].full[key],b.timing.gates[2].full[key]);
  assert.ok(compareMotion(a,b,0).attackProfile.slices>.02);
});
test('residuals reverse with source and take, isolate each band, and respect existing clocks',()=>{
  const z=clip([]),curve=bins=>read(clip(bins)).timing.gates[2].full;
  const flat=curve([]),rise=curve([1,1,1.6,1,.85,.85,.85,.85]);
  const gate=(full,mid,high,low)=>({quietMs:0,mainMs:0,gates:[{percent:10,full,mid,high,low}]});
  const fit=(a,b,current={})=>evolutionPlan(z,z,43,{a,b,lagFrames:0,polarity:1},current).attack;
  const a=gate(rise),b=gate(flat);
  const up=fit(a,b),down=fit(b,a);
  assert.ok(up.strikeLift>0&&down.strikeLift<0&&up.recovery<0&&down.recovery>0);
  near(up.strikeLift,-down.strikeLift);
  const later=fit(a,b,{'contour.strikeTime':22,'contour.recoveryTime':27});
  near(later.strikeTime+22,up.strikeTime+13.5);
  near(later.recoveryTime+27,up.recoveryTime+24);
  const local=fit(gate(flat,rise,flat,rise),gate(flat,flat,rise,flat),{midPulse:3,airPulse:3});
  assert.ok(local.midSecond>0&&local.airSecond<0&&local.lowPunch<0);
  assert.ok(local.midReturn<0&&local.airReturn>0);
  assert.ok(!local.recovery&&!local.strikeLift);
  const tail=fit(gate(curve([1,1,1,1,1,1,.5,1.5])),b);
  assert.ok(tail.recoveryTime>5&&tail.recovery>0);
  assert.deepEqual(fit(gate(null),b),{});
});
