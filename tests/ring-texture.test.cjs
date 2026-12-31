const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {createProject,makeNote,parseProject,PPQ}=load('core/project');
const {readContour,resolvedContour}=load('core/contour');
const {RingVoice}=load('audio/ring-voice');
const {ContourVoice}=load('audio/contour-voice');
const {describeMotion}=load('audio/attack-motion');
const {describeRing,compareRing}=load('audio/ring-analysis');
const {mainStrike,losesStrike}=load('audio/attack-fit');
const {effectiveWeights}=load('audio/match-policy');
const {objectiveKeys}=load('audio/match-objectives');
const {matchFields}=load('audio/match-fields');
const {matchReference,applyMatch}=load('audio/match-reference');

const rate=48000,seconds=.224,key=45;
const noteWindow={start:0,end:seconds,notes:[{key}]};
const tone=(hz,t)=>Math.cos(2*Math.PI*hz*t);
const signal=t=>(.2*tone(110,t)+.08*tone(3200,t)+.05*tone(8100,t))*Math.exp(-4*t);
const settings={ringSpread:64,ringRatio:29.1,ringFocus:-3};
function clip(fn,fs=rate,duration=seconds) {
  const left=Float32Array.from({length:Math.round(fs*duration)},(_,i)=>fn(i/fs));
  return {left,right:left,rate:fs};
}
function synth(s,layer='model',pitch=key,played=pitch,delay=0) {
  const voice=new ContourVoice(rate,pitch,s,undefined,90,undefined,layer,played,delay);
  return clip(t=>voice.process(signal(t)));
}

test('ring settings round-trip as note offsets and stay out of quick and drum searches',()=>{
  const song=createProject(),track=song.tracks[0],n=makeNote(key,0,PPQ,90);
  track.notes=[n];
  track.contour={ringSpread:20,ringFocus:2};
  n.contour={ringSpread:44,ringRatio:13.1,ringFocus:-5};
  const copy=parseProject(JSON.stringify(song)).tracks[0];
  assert.deepEqual(resolvedContour(copy.contour,copy.notes[0].contour),settings);
  assert.equal(resolvedContour({ringRatio:42}),undefined);
  assert.equal(resolvedContour(track.contour,{ringSpread:-20,ringFocus:-2}),undefined);
  for(const s of [{ringSpread:101},{ringSpread:-1},{ringRatio:0},{ringRatio:161},{ringFocus:-6.01},{ringFocus:NaN}])
    assert.throws(()=>readContour(s));
  assert.throws(()=>readContour({ringFocus:12.1},true));
  const controls=(t,d)=>matchFields(t,d,'notes').filter(f=>/^contour\.ring[A-Z]/.test(f.id));
  assert.deepEqual(controls(track,'deep').map(f=>f.id).sort(),
    ['contour.ringFocus','contour.ringMotion','contour.ringRatio','contour.ringSpread']);
  assert.equal(controls(track,'quick').length,0);
  assert.equal(controls({...track,instrument:{...track.instrument,isDrum:true}},'deep').length,0);
});

test('ring processing is neutral at zero, driven by the voice and leaves first contact untouched',()=>{
  const zero={ringSpread:0,ringFocus:0,ringRatio:30};
  assert.equal(RingVoice.create(rate,110,zero),undefined);
  const old={phase2:-10,ring:4};
  assert.deepEqual(synth(old),synth({...old,...zero}));
  const wet=synth(settings),dry=synth({});
  const change=wet.left.findIndex((v,i)=>v!==dry.left[i]);
  assert.ok(change>=.016*rate&&change<.025*rate);
  const delayed=synth(settings,'model',key,key,.008*rate);
  assert.equal(delayed.left.findIndex((v,i)=>v!==dry.left[i]),change-.008*rate);
  assert.deepEqual(wet,synth(settings,'sample'));
  assert.deepEqual(wet,synth(settings,'model',key+12,key));
  assert.ok(synth(settings,'model',key+12).left.some((v,i)=>v!==wet.left[i]));
  for(const fs of [8000,16000,44100,48000,96000,192000])for(const root of [16,110,12544]) {
    const v=RingVoice.create(fs,root,{ringSpread:100,ringRatio:32,ringFocus:6});
    for(let i=0;i<fs*.15;i++) {
      const silent=i<fs*.08;
      const out=v.process(silent?0:signal(i/fs),i);
      assert.ok(silent?out===0:Number.isFinite(out));
    }
  }
});

test('ring focus tracks a pitch ratio and moves the centre opposite its neighbours',()=>{
  const level=(root,hz,gain)=>{
    const v=RingVoice.create(rate,root,{ringRatio:16,ringFocus:gain});
    let power=0;
    for(let i=0;i<rate*.15;i++) {
      const y=v.process(tone(hz,i/rate),i);
      if(i>=rate*.1)power+=y*y;
    }
    return power;
  };
  for(const root of [110,220]){
    const f=16*root;
    assert.ok(level(root,f,6)>level(root,f,-6));
    assert.ok(level(root,f*1.125,6)<level(root,f*1.125,-6));
  }
});

test('ring evidence follows spectral motion independently of input gain and stays absent without resolved bands',()=>{
  const describe=x=>describeRing(describeMotion(x,noteWindow));
  const steady=describe(clip(signal)),quiet=describe(clip(t=>signal(t)/8));
  assert.ok(Math.abs(steady.mid.peakHz-3200)<5&&Math.abs(steady.high.peakHz-8100)<5);
  assert.ok(steady.mid.overlap>.999&&steady.high.overlap>.999);
  assert.ok(compareRing(steady,quiet).every(r=>r.error<1e-8));
  const sweep=describe(clip(t=>.1*tone(2400+4500*t,t)+.06*tone(7000+9000*t,t)));
  for(const k of ['mid','high']){
    assert.ok(sweep[k].overlap<.5);
    assert.ok(sweep[k].flatnessDb>steady[k].flatnessDb);
  }
  assert.equal(compareRing(steady,sweep).filter(r=>r.error>.4).length,2);
  assert.deepEqual(describe(clip(()=>0)),{});
  assert.deepEqual(describe(clip(t=>tone(110,t))),{});
  assert.deepEqual(describe(clip(signal,rate,.17)),{});
  assert.deepEqual(describe(clip(signal,8000)),{});
  assert.deepEqual(Object.keys(describe(clip(signal,16000))),['mid']);
  assert.deepEqual(compareRing({},steady),[]);
});

test('a saved 19-weight preset retains its objective while new fits can prioritize ring texture',()=>{
  const legacy=Object.fromEntries(objectiveKeys.filter(k=>k!=='ringTexture').map(k=>[k,33]));
  assert.deepEqual(effectiveWeights(legacy,false,1),{...legacy,ringTexture:0});
  assert.ok(effectiveWeights({},false,1).ringTexture>0);
  assert.equal(effectiveWeights({...legacy,ringTexture:80},true,1).ringTexture,28);
});

test('the 10% guard uses global polarity, credible starting evidence and independent crossings',()=>{
  const report=(correlation,polarity=1)=>({polarity,onsets:[{percent:1,correlation:.97},
    {percent:5,correlation:.99},{percent:10,correlation}]});
  assert.equal(mainStrike(),null);
  assert.equal(mainStrike(report(null)),null);
  assert.equal(mainStrike(report(-.74,-1)),.74);
  assert.equal(losesStrike(report(-.74,-1),report(.65)),true);
  assert.equal(losesStrike(report(.74),report(-.75,-1)),false);
  assert.equal(losesStrike(report(.74),report(.74-1e-8)),false);
  assert.equal(losesStrike(report(.5),report(null)),true);
  assert.equal(losesStrike(report(.49),report(.24)),false);
  assert.equal(losesStrike(undefined,report(.24)),false);
});

test('Deep rejects a better sustain with a worse 10% strike before retaining any alternatives',async()=>{
  const session=createProject(),track=session.tracks[0];
  track.notes=[makeNote(key,0,PPQ,90)];
  const before=synth({}),reference=synth({ringSpread:64});
  const run=(contactWave,live=false)=>{
    const priorities=Object.fromEntries(objectiveKeys.map(k=>[k,0]));
    Object.assign(priorities,{contactWave,ringTexture:100});
    return matchReference({session,before,reference,seconds,scope:'instrument',depth:'deep',priorities,live,
      signal:new AbortController().signal,
      locked:matchFields(track,'deep','instrument').map(f=>f.id).filter(k=>!['contour.ringSpread','contour.ringFocus'].includes(k)),
      render:async({tracks:[t]})=>{
        assert.ok(Object.keys(t.contour??{}).every(k=>k==='ringSpread'||k==='ringFocus'));
        const take=synth(t.contour);
        // Model a trial with a new strike but an otherwise accurate sustain.
        for(let i=0;i<.009*rate;i++)take.left[i]+=.15*tone(530,i/rate);
        return take;
      }});
  };
  const safe=await run(1);
  assert.ok(safe.trials>0);
  assert.equal(safe.diagnostics.onsetRejected,safe.trials);
  assert.equal(safe.rows.length,0);
  assert.deepEqual(safe.alternatives,[]);
  assert.equal(safe.clip,before);
  for(const fit of [await run(0),await run(1,true)]) {
    assert.equal(fit.diagnostics.onsetRejected,0);
    assert.ok(fit.error<fit.initialError);
    assert.ok(applyMatch(track,fit.patch).contour.ringSpread>0);
    const {before:a,after:b}=fit.diagnostics.examples[0];
    assert.ok(mainStrike(b.motion)<mainStrike(a.motion));
    assert.ok(b.motion.errors.ringTexture<a.motion.errors.ringTexture);
  }
});

test('required ring evidence cannot disappear to win the remaining band',()=>{
  const {describeObjectives,compareObjectives}=load('audio/match-objectives');
  const a=describeObjectives(clip(signal),[noteWindow]);
  const b={...a,ringing:{mid:a.ringing.mid}};
  const base=compareObjectives(a,a);
  assert.equal(base.motion.ringing.length,2);
  const cost=compareObjectives(a,b,{},undefined,undefined,0,base.motion.errors,base.motion.ringing);
  assert.equal(cost.motion.errors.ringTexture,.5);
});

test('release pulse and later timing are optional, local to the attack, and causal',()=>{
  assert.throws(()=>readContour({contactShape:101}));
  const old={lowStart:.95,midFront:4,airFront:-1,lowBody:-.54};
  const dry=synth(old);
  assert.deepEqual(dry,synth({...old,contactShape:0}));
  assert.deepEqual(synth({}),synth({contactShape:100}));
  const delayed=synth({midFront:4,contactShape:100}),flat=synth({});
  assert.deepEqual(delayed.left.slice(0,350),flat.left.slice(0,350));
  const pulse=synth({...old,contactShape:100});
  assert.notDeepEqual(dry.left.slice(0,480),pulse.left.slice(0,480));
  assert.deepEqual(pulse.left.slice(1920),dry.left.slice(1920));
  for(const fs of [8000,44100,48000,96000])for(const pitch of [30,43,64,100]){
    const voice=new ContourVoice(fs,pitch,{...old,contactShape:100,ringSpread:70},undefined,96);
    for(let i=0;i<fs*.12;i++){
      const v=voice.process(i<20?0:.1*tone(110,i/fs));
      if(i<20)assert.equal(v,0);
      assert.ok(Number.isFinite(v));
    }
  }
});

test('late mode preserves the early focus, ignores silent and out-of-band carriers and retires',()=>{
  for(const fs of [44100,48000,96000]){
    const first={ringRatio:27,ringFocus:4};
    const both={...first,lateRingRatio:40.25,lateRingGain:15};
    assert.deepEqual(readContour(both),both);
    assert.throws(()=>readContour({...both,lateRingGain:15.01}));
    assert.throws(()=>readContour({...both,lateRingRatio:0}));
    assert.equal(RingVoice.create(fs,110,{...both,ringFocus:0}),undefined);
    const voice=s=>RingVoice.create(fs,110,s);
    const a=voice(first),b=voice(both),dry=voice({...both,lateRingGain:0}),silent=voice(both);
    const high=RingVoice.create(fs,700,both),highControl=RingVoice.create(fs,700,first);
    let loss=0;
    for(let i=0;i<fs*.39;i++){
      const x=.2*tone(2970,i/fs)+.02*tone(4427.5,i/fs);
      const old=a.process(x,i),next=b.process(x,i);
      assert.equal(silent.process(0,i),0);
      assert.equal(old,dry.process(x,i));
      if(fs<50000)assert.equal(high.process(x,i),highControl.process(x,i));
      assert.ok(Number.isFinite(next)&&Math.abs(next)<1);
      if(i<fs*.11)assert.equal(old,next);
      if(i>fs*.35)assert.ok(Math.abs(old-next)<1e-10);
      loss+=(old-next)**2;
    }
    assert.ok(loss>1);
  }
});
