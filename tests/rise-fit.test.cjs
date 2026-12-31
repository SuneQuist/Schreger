const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,makeTrack}=load('core/project');
const {resolvedContour,readContour}=load('core/contour');
const {matchFields}=load('audio/match-fields');
const {risePlans,riseGap,riseKeys}=load('audio/rise-fit');
const {SampleRise}=load('audio/sample-rise');
const {ContourVoice}=load('audio/contour-voice');
const settings={sampleRise:7,samplePress:2,sampleShoulder:13,sampleOpen:3};
const fields=matchFields(makeTrack(gm(33,'Finger Bass')),'deep','instrument');
const signal=new AbortController().signal;

test('rise settings survive contour decoding and only activate with a positive rise',()=>{
  assert.equal(resolvedContour({samplePress:2,sampleShoulder:30,sampleOpen:4}),undefined);
  assert.deepEqual(readContour(settings),settings);
  const a=resolvedContour(settings,{sampleRise:-7});
  assert.equal(a,undefined);
  const b=resolvedContour(settings,{sampleRise:4});
  assert.equal(b.sampleRise,11);
  assert.equal(b.sampleShoulder,13);
});

test('sample opening is causal, unity after release, and identical through scalar and block processing',()=>{
  for(const rate of [22050,44100,48000,96000]){
    const shape=new SampleRise(rate,settings);
    const voice=(layer,s=settings)=>new ContourVoice(rate,50,s,undefined,84,undefined,layer);
    const scalar=voice('sample'),batch=voice('sample'),model=voice('model'),bypass=voice('sample',{...settings,sampleRise:0});
    const dry=new Float64Array(128),data=new Float64Array(128);
    let at=0,previous=0;
    for(const n of [1,37,128,112,...Array(14).fill(93)]){
      for(let j=0;j<n;j++)data[j]=Math.sin((at+j)*.31);
      batch.processBlock({dry,data},n);
      for(let j=0;j<n;j++,at++){
        const gain=shape.gain(at),v=Math.sin(at*.31);
        assert(gain>=previous&&gain<=1);
        assert.equal(model.process(v),v);
        assert.equal(bypass.process(v),v);
        assert.equal(data[j],scalar.process(v));
        assert.equal(data[j],v*gain);
        previous=gain;
      }
    }
    assert.equal(previous,1);
  }
});

function pair(rate){
  const n=Math.floor(.08*rate),delay=Math.round(.004*rate);
  const shape=new SampleRise(rate,settings);
  const clip=apply=>{
    const left=Float32Array.from({length:n},(_,i)=>i<delay?0:
      (.58+.18*Math.cos(2*Math.PI*138*i/rate))*(apply?shape.gain(i-delay):1));
    return {rate,left,right:left.map(x=>-.6*x)};
  };
  const target=clip(true),played=clip(false);
  const gates=c=>[.01,.05,.1].map(t=>({onsetMs:1000*c.left.findIndex(x=>x>=t*Math.max(...c.left))/rate}));
  const motion={a:{gates:gates(target)},b:{gates:gates(played),firstFrame:delay},
    fixed:{frames:{aFrame:delay,bFrame:delay,count:Math.round(.02*rate)}}};
  return {target,played,delay,motion};
}

test('proposals use measured crossings across rates, preserve locks and do not compound an existing rise',()=>{
  const pairs=[pair(32000),pair(48000)];
  const plans=risePlans(pairs,fields,signal);
  assert(plans.length>0&&plans.length<=2);
  assert(plans.every(p=>p.sampleRise>0&&Object.keys(p).every(k=>riseKeys.includes(k))));
  const locked=fields.filter(f=>f.id!=='contour.sampleShoulder');
  const restricted=risePlans(pairs,locked,signal,{sampleShoulder:13});
  assert(restricted.length>0&&restricted.every(p=>!('sampleShoulder' in p)));
  assert.deepEqual(risePlans(pairs,fields,signal,settings),[]);
  assert.deepEqual(risePlans(pairs,fields.filter(f=>f.id!=='contour.sampleRise'),signal),[]);
  assert.throws(()=>risePlans(pairs,fields,AbortSignal.abort()),{name:'AbortError'});
});

test('missing evidence, equal progress, collapsed crossings and unequal rates cannot trigger a new rise',()=>{
  const p=pair(44100),m=p.motion;
  assert(riseGap(m).error>.8);
  assert.equal(riseGap({...m,a:m.b}),undefined);
  assert.deepEqual(risePlans([{...p,motion:{...m,b:m.a}}],fields,signal),[]);
  assert.deepEqual(risePlans([{...p,motion:undefined}],fields,signal),[]);
  assert.deepEqual(risePlans([{...p,target:{...p.target,rate:48000}}],fields,signal),[]);
  assert.deepEqual(risePlans([{...p,motion:{...m,fixed:undefined}}],fields,signal),[]);
});

const {contactRecovery,preservesContact,contactPolish,contactClock}=load('audio/contact-fit');
test('damped contact is causal, velocity-linear and sample-only, with exact release and legacy bypass',()=>{
  const damped={...settings,sampleGrip:80,sampleKnee:70};
  assert.deepEqual(readContour(damped),damped);
  assert.equal(resolvedContour({sampleGrip:80,sampleKnee:70}),undefined);
  for(const rate of [16000,44100,96000]){
    const voice=(s,layer='sample')=>new ContourVoice(rate,64,s,undefined,84,undefined,layer);
    const scalar=voice(damped),block=voice(damped),quiet=voice(damped);
    const early=voice({...damped,sampleKnee:25}),model=voice(damped,'model');
    const off=voice({...damped,sampleRise:0}),legacy=voice({...damped,sampleGrip:0});
    const shape=new SampleRise(rate,settings);
    const dry=new Float64Array(128),data=new Float64Array(128);
    let at=0,different=false;
    const input=i=>i<48?0:Math.cos(i*.13)*.4;
    for(const n of [1,37,48,127,...Array(12).fill(96)]){
      for(let j=0;j<n;j++)data[j]=input(at+j);
      block.processBlock({dry,data},n);
      for(let j=0;j<n;j++,at++){
        const x=input(at),y=scalar.process(x);
        assert.equal(data[j],y);
        assert.equal(quiet.process(x*.5),y*.5);
        assert.equal(model.process(x),x);
        assert.equal(off.process(x),x);
        assert.equal(legacy.process(x),x*shape.gain(at));
        if(at<48||at>=shape.end)assert.equal(y,x);
        if(early.process(x)!==y)different=true;
      }
    }
    assert(at>shape.end&&different);
  }
});

function measureContact(target,delay,count){
  const rate=target.rate;
  const gates=c=>{
    const peak=Math.max(...c.left.map(Math.abs));
    return [.01,.05,.1].map(f=>c.left.findIndex(x=>Math.abs(x)>=f*peak));
  };
  const a=gates(target);
  const measure=c=>{
    const b=gates(c);
    const timing=g=>({gates:g.map(i=>({onsetMs:i*1000/rate})),firstFrame:delay});
    const corr=(i,j)=>{
      let xx=0,yy=0,xy=0;
      for(let n=0;n<count;n++){
        const x=target.left[i+n],y=c.left[j+n];
        xx+=x*x;yy+=y*y;xy+=x*y;
      }
      return xy/Math.sqrt(xx*yy);
    };
    return {lagFrames:0,a:timing(a),b:timing(b),fixed:{full:corr(delay,delay),frames:{aFrame:delay,bFrame:delay,count}},
      onsets:a.map((i,n)=>({correlation:corr(i,b[n])}))};
  };
  return measure;
}

// Render the three input clips independently. Nominal mix delay is 12
// frames shorter than the true onset of this sampled voice.
function contactFixture(){
  const rate=16000,delay=64,count=rate*.01;
  const start={sampleRise:6,samplePress:2.5,sampleShoulder:10.5,sampleOpen:1};
  const render=s=>{
    const v=new ContourVoice(rate,64,s,undefined,89,undefined,'sample');
    const left=Float32Array.from({length:rate*.08},(_,i)=>{
      if(i<delay)return 0;
      const t=(i-delay)/rate,w=2*Math.PI*330*t;
      return v.process(Math.exp(-4*t)*(.32*Math.cos(w)+.09*Math.sin(w*4)+.034*Math.cos(w*9)));
    });
    return {rate,left,right:left.map(x=>-.6*x)};
  };
  const played=render({}),raised=render(start);
  const target=render({...start,samplePress:.8,sampleRise:9.2,sampleGrip:82,sampleKnee:40});
  const measure=measureContact(target,delay,count);
  const p={target,played,raised,delay:delay-12,before:measure(played),motion:measure(raised)};
  const available=matchFields({...makeTrack(gm(33,'Finger Bass')),contour:start},'deep','instrument');
  return {p,start,render,measure,available};
}

test('recovery preview finds a shared playable correction with a locked release position',()=>{
  const {p,start,render,measure,available}=contactFixture();
  const open=available.filter(f=>f.id!=='contour.sampleKnee');
  const move=contactRecovery([p],open,signal,start);
  assert(move.sampleGrip>0);
  assert(!('sampleKnee' in move));
  const controls={...start};
  for(const [key,d] of Object.entries(move)){
    const field=open.find(f=>f.id==='contour.'+key);
    assert(field&&riseKeys.includes(key));
    controls[key]=field.value+d;
    assert(controls[key]>=field.min&&controls[key]<=field.max);
  }
  const after=measure(render(controls));
  assert(p.before.fixed.full>p.motion.fixed.full+.1);
  assert(after.fixed.full>p.motion.fixed.full+.1);
  assert(after.onsets[1].correlation>p.motion.onsets[1].correlation);
  assert(preservesContact(p.motion,after));
});

test('contact recovery respects locks, existing damping, missing evidence, mixed rates and abort',()=>{
  const {p,start,available}=contactFixture();
  for(const id of ['sampleGrip','sampleRise'])
    assert.deepEqual(contactRecovery([p],available.filter(f=>f.id!=='contour.'+id),signal,start),{});
  const active={...start,sampleGrip:35};
  const current=matchFields({...makeTrack(gm(33,'Finger Bass')),contour:active},'deep','instrument');
  assert.deepEqual(contactRecovery([p],current,signal,active),{});
  assert.deepEqual(contactRecovery([p],fields,signal),{});
  assert.deepEqual(contactRecovery([{...p,before:p.motion}],available,signal,start),{});
  for(const bad of [{before:undefined},{motion:undefined},{raised:{...p.raised,rate:48000}}])
    assert.deepEqual(contactRecovery([p,{...p,...bad}],available,signal,start),{});
  assert.throws(()=>contactRecovery([p],available,AbortSignal.abort(),start),{name:'AbortError'});
});

test('a later fit must retain its fixed attack, lead duration and each observed gate',()=>{
  const {p:{motion:m}}=contactFixture();
  assert(preservesContact(m,m));
  assert(preservesContact(undefined,m));
  assert(!preservesContact(m,undefined));
  assert(!preservesContact(m,{...m,fixed:{...m.fixed,full:m.fixed.full-.1}}));
  const delayed=m.b.gates.map((g,i)=>i===2?{onsetMs:g.onsetMs+4}:g);
  assert(!preservesContact(m,{...m,b:{...m.b,gates:delayed}}));
  for(let i=0;i<3;i++)for(const correlation of [null,m.onsets[i].correlation-.25]){
    const onsets=m.onsets.map((g,j)=>j===i?{correlation}:g);
    assert(!preservesContact(m,{...m,onsets}));
  }
});

test('release damping only adjusts the rebound, with a smooth return to the original sample',()=>{
  const base={...settings,sampleGrip:80};
  const damped={...base,sampleSettle:-8,sampleSettleWidth:5.2};
  assert.deepEqual(readContour(damped),damped);
  assert.equal(resolvedContour({sampleSettle:-8,sampleSettleWidth:5.2}),undefined);
  for(const rate of [16000,44100,96000]){
    const voice=s=>new ContourVoice(rate,64,s,undefined,84,undefined,'sample');
    const original=voice(base),scalar=voice(damped),block=voice(damped),quiet=voice(damped);
    const bypass=voice({...damped,sampleSettle:0});
    const dry=new Float64Array(128),data=new Float64Array(128);
    const begin=(base.samplePress+base.sampleRise)*rate/1000;
    const end=begin+damped.sampleSettleWidth*rate/1000;
    let changed=false;
    for(let i=0;i<end+128;i+=128){
      const input=Float64Array.from({length:128},(_,j)=>.3*Math.cos(.1*(i+j)));
      data.set(input);
      block.processBlock({dry,data},128);
      for(let j=0;j<128;j++){
        const x=input[j],old=original.process(x),now=scalar.process(x);
        assert.equal(data[j],now);
        assert.equal(bypass.process(x),old);
        assert.equal(quiet.process(x*.5),now*.5);
        if(i+j<=begin||i+j>=end)assert.equal(now,old);
        if(i+j>=end)assert.equal(now,x);
        assert(Math.abs(now)<=Math.abs(old));
        if(now!==old)changed=true;
      }
    }
    assert(changed);
  }
});

function settlingFixture(rate,key){
  const count=Math.round(rate*.01),delay=Math.round(rate*.006);
  const c={sampleRise:6.5,samplePress:1.5,sampleShoulder:22,sampleOpen:.5,sampleGrip:55,sampleKnee:55};
  const tone=440*2**((key-69)/12);
  const render=s=>{
    const v=new ContourVoice(rate,key,s,undefined,89,undefined,'sample');
    const left=Float32Array.from({length:rate*.08},(_,i)=>{
      if(i<delay)return 0;
      const t=(i-delay)/rate,w=2*Math.PI*tone*t;
      return v.process((.3+.2*Math.min(1,t/.045))*(Math.cos(w)+.2*Math.sin(w*4)+.09*Math.cos(w*9)));
    });
    return {rate,left,right:left.map(x=>-.6*x)};
  };
  const played=render({}),raised=render(c);
  const target=render({...c,sampleSettle:-8,sampleSettleWidth:5});
  const measure=measureContact(target,delay,count);
  const p={target,played,raised,delay:delay-Math.round(.0008*rate),before:measure(played),motion:measure(raised)};
  const available=matchFields({...makeTrack(gm(33,'Finger Bass')),contour:c},'deep','instrument');
  return {p,c,render,available,delay};
}

test('rebound fit recovers a shared damping across pitches and rates while the duration is locked',()=>{
  const jobs=[[16000,43],[44100,52],[48000,64]].map(([r,k])=>settlingFixture(r,k));
  const {available,c}=jobs[0];
  const open=available.filter(f=>f.id!=='contour.sampleSettleWidth');
  const move=contactPolish(jobs.map(j=>j.p),open,signal,c);
  assert.deepEqual(move,{sampleSettle:-8});
  for(const {p,render,delay} of jobs){
    assert.equal(contactClock(p,c),delay);
    assert.deepEqual(p.motion.a.gates,p.motion.b.gates);
    assert.deepEqual(render({...c,...move}),p.target);
  }
});

test('rebound fit preserves existing controls and checks every take for loss, evidence and cancellation',()=>{
  const {p,available,c}=settlingFixture(16000,43);
  const locked=available.filter(f=>f.id!=='contour.sampleSettle');
  assert.deepEqual(contactPolish([p],locked,signal,c),{});
  const current=matchFields({...makeTrack(gm(33,'Finger Bass')),contour:{...c,sampleSettle:-4}},'deep','instrument');
  assert.deepEqual(contactPolish([p],current,signal,c),{});
  assert.deepEqual(contactPolish([p],available,signal,c),{sampleSettle:-8});
  const zero=p.raised.left.map(()=>0);
  for(const bad of [{before:undefined},{motion:undefined},{raised:{...p.raised,rate:44100}},
    {raised:{...p.raised,left:zero,right:zero}},{target:p.raised},
    {motion:{...p.motion,lagFrames:null}},{delay:NaN}]){
    assert.deepEqual(contactPolish([p,{...p,...bad}],available,signal,c),{});
  }
  assert.throws(()=>contactPolish([p],available,AbortSignal.abort(),c),{name:'AbortError'});
});
