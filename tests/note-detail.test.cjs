const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=name=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),name));
const {ContourVoice}=load('audio/contour-voice');
const {readContour,resolvedContour}=load('core/contour');
const {createProject,makeNote,parseProject,PPQ}=load('core/project');
const {matchReference,applyMatch}=load('audio/match-reference');
const {matchFields,panelLock,isLocked}=load('audio/match-fields');
const {describeObjectives,compareObjectives,objectiveKeys}=load('audio/match-objectives');

const rate=48000,seconds=.24;
const tone=(key=57)=>440*2**((key-69)/12);
const wave=(hz,t)=>Math.cos(2*Math.PI*hz*t);
const controls={h2Body:-2,h2Late:3,h2Time:146,attackPresence:3,impactTrim:-3,impactAir:-2,ridgeRatio:11.2,ridgeGain:-5,peakRatio:12,peakGain:3};
function generate(settings,fn,key=57,layer='model',detailKey=key){
  const voice=new ContourVoice(rate,key,settings,undefined,96,undefined,layer,detailKey);
  const left=Float32Array.from({length:rate*seconds},(_,i)=>voice.process(fn(i/rate)));
  return {left,right:left,rate};
}
function db(clip,start,end){
  const x=clip.left.subarray(start*48,end*48);
  return 10*Math.log10(x.reduce((s,v)=>s+v*v,0)/x.length);
}

test('new timing and ratio knobs alone are inert, with zero latency and no energy in silence',()=>{
  const inert={h2Time:105,ridgeRatio:32,peakRatio:9.5};
  assert.equal(resolvedContour(inert),undefined);
  assert.throws(()=>readContour({h2Time:Infinity}));
  assert.throws(()=>readContour({peakRatio:161}));
  const signal=t=>wave(2100,t)*.3+wave(440,t)*.1;
  assert.deepEqual(generate({strike:2},signal),generate({strike:2,...inert},signal));
  const rendered=generate(controls,t=>t===0?.1:0);
  assert.notEqual(rendered.left[0],0);
  assert.ok(generate(controls,()=>0).left.every(x=>x===0));
  assert.deepEqual(rendered,generate(controls,t=>t===0?.1:0,57,'sample'));
});

test('second harmonic follows pitch, retains attack and hands the body off to the late level',()=>{
  for(const key of [38,57,69]){
    const f=tone(key)*2,fn=t=>.1*wave(f,t);
    const dry=generate({},fn,key), next=generate({h2Body:-3,h2Late:4},fn,key);
    assert.deepEqual(next.left.slice(0,960),dry.left.slice(0,960));
    assert.ok(Math.abs(db(next,80,115)-db(dry,80,115)+3)<.03);
    assert.ok(Math.abs(db(next,205,235)-db(dry,205,235)-4)<.03);
    assert.deepEqual(next,generate({h2Body:-3,h2Late:4},fn,key+12,'model',key));
  }
});

test('contact can soften the first instant and lift the following presence without changing the ring',()=>{
  const fn=t=>.1*wave(3200,t);
  const dry=generate({},fn), processed=generate({impactTrim:-4,attackPresence:4},fn);
  assert.ok(db(processed,0,3)-db(dry,0,3)<-3.98);
  assert.ok(db(processed,15,20)-db(dry,15,20)>3.96);
  assert.deepEqual(processed.left.slice(40*48),dry.left.slice(40*48));
});

test('nearby sustain peaks can move in opposite directions and share the played note pitch',()=>{
  const settings={ridgeRatio:12,ridgeGain:-6,peakRatio:14,peakGain:5};
  for(const [ratio,sign] of [[12,-1],[14,1]]){
    const fn=t=>.08*wave(tone()*ratio,t);
    const dry=generate({},fn),wet=generate(settings,fn);
    assert.deepEqual(dry.left.slice(0,960),wet.left.slice(0,960));
    assert.ok(sign*(db(wet,95,190)-db(dry,95,190))>4);
  }
});
function song(){
  const s=createProject(),t=s.tracks[0];
  t.notes=[makeNote(57,0,PPQ,90)];
  return s;
}
test('Deep only, per-note offsets, panel locks and project round trip',()=>{
  const s=song(),t=s.tracks[0];
  t.notes[0].contour=controls;
  assert.deepEqual(parseProject(JSON.stringify(s)).tracks[0].notes[0].contour,controls);
  const ids=new Set(Object.keys(controls).map(k=>'contour.'+k));
  for(const depth of ['quick','detailed','deep']){
    const fields=matchFields(t,depth,'notes').filter(f=>ids.has(f.id));
    assert.equal(fields.length,depth==='deep'?ids.size:0);
    assert.ok(fields.every(f=>f.note&&isLocked(f,[panelLock('Shaping')])));
  }
  t.instrument.isDrum=true;
  const drum=matchFields(t,'deep','notes').map(f=>f.id);
  assert.ok(drum.includes('contour.impactAir')&&!drum.includes('contour.h2Late')&&!drum.includes('contour.peakGain'));
});
const sound=t=>.1*wave(tone(),t)+.08*wave(2*tone(),t)+.026*wave(2840,t)+.012*wave(3200,t)+.01*wave(7600,t);
const window={start:0,end:seconds,notes:[{key:57}]};
test('detail scores separate mid-note H2, adjacent power and contact, and remain finite on chords',()=>{
  const dry=generate({},sound);
  for(const part of [window,{...window,notes:[{key:57},{key:60}]}]){
    const a=describeObjectives(dry,[part]);
    assert.equal(compareObjectives(a,a).error,0);
    const b=describeObjectives(generate(controls,sound),[part]);
    const v=compareObjectives(a,b);
    assert.ok(v.components.contact>0&&v.components.peaks>0);
    assert.ok(part===window?v.components.body>0:v.components.body===0);
    assert.ok(Object.values(v.components).every(Number.isFinite));
  }
});

test('detail-only matching distinguishes absent evidence from a perfect match and excludes check-only takes',async()=>{
  const session=song();
  const full=generate({},sound);
  const trim=(clip,n)=>({rate,left:clip.left.slice(0,n),right:clip.right.slice(0,n)});
  const short=trim(full,rate*.06);
  const different=trim(generate({impactTrim:-3},sound),rate*.06);
  const only=(...keys)=>Object.fromEntries(objectiveKeys.map(k=>[k,keys.includes(k)?100:0]));
  const opts={session,scope:'instrument',depth:'deep',seconds:.06,signal:new AbortController().signal,
    reference:short,before:different,render:async()=>assert.fail('Unnecessary render')};
  const long={label:'Long',session,reference:full,before:full,seconds};
  await assert.rejects(matchReference({...opts,priorities:only('body')}),/H2 evolution/);
  await assert.rejects(matchReference({...opts,priorities:only('peaks')}),/Upper peaks/);
  await assert.rejects(matchReference({...opts,priorities:only('body','peaks'),
    examples:[{...long,validation:true}]}),/no measurable intervals/);
  for(const [priorities,examples] of [
    [only('body'),[long]],[only('contact','body'),[]],[only('balance','peaks'),[]]
  ]) {
    const result=await matchReference({...opts,before:short,priorities,examples});
    assert.equal(result.initialError,0);
    assert.equal(result.trials,0);
  }
});

test('H2 joint search renders a simultaneous dip and recovery while preserving locked controls',async()=>{
  const s=song(),t=s.tracks[0],n=t.notes[0];
  n.contour={air:1};
  const render=c=>generate(c,sound);
  const opts={session:s,scope:'notes',depth:'deep',seconds,signal:new AbortController().signal,
    reference:render({air:1,h2Body:-2,h2Late:2}),before:render(n.contour),
    priorities:Object.fromEntries(objectiveKeys.map(k=>[k,k==='body'?100:0])),
    locked:matchFields(t,'deep','notes').map(f=>f.id).filter(k=>!['contour.h2Body','contour.h2Late'].includes(k))};
  let joint=false;
  const result=await matchReference({...opts,render:async(p,i,total)=>{
    assert.ok(i<=total);
    const v=p.tracks[0].notes[0].contour;
    assert.equal(v.air,1);assert.equal(v.h2Time,undefined);
    if(v.h2Body<0&&v.h2Late>0)joint=true;
    return render(v);
  }});
  assert.ok(joint&&result.diagnostics.coordinated>0);
  assert.ok(result.error<result.initialError*.35);
  assert.deepEqual(render(applyMatch(t,result.patch).notes[0].contour),result.clip);
  assert.deepEqual(n.contour,{air:1});
});

test('pitch follow fits an existing resonance locally without changing another band or the source profile',async()=>{
  const s=song(),t=s.tracks[0],n=t.notes[0];
  const mode={hz:2600,q:8,db:4,decay:30,sensitivity:0,follow:30,key:57};
  const fp=t.fingerprint={keys:[57],count:1,blend:100,modes:[mode,{...mode,hz:3100}]};
  const locked=matchFields(t,'deep','notes').map(f=>f.id).filter(k=>k!=='fingerprint.follow1');
  const before=generate({},sound), reference=generate({attackPresence:6},sound);
  const result=await matchReference({session:s,before,reference,scope:'notes',depth:'deep',locked,
    signal:new AbortController().signal,seconds,render:async(p,i,max)=>{
      assert.ok(i<=max);
      const local=p.tracks[0].notes[0].fingerprint;
      assert.deepEqual(local.modes[0],mode);assert.equal(local.modes[1].db,4);
      return local.modes[1].follow<30?reference:before;
    }});
  const kept=applyMatch(t,result.patch);
  assert.deepEqual(kept.fingerprint,fp);
  assert.equal(n.fingerprint,undefined);
  assert.ok(kept.notes[0].fingerprint.modes[1].follow<30);
  assert.deepEqual(parseProject(JSON.stringify({...s,tracks:[kept]})).tracks[0].notes[0].fingerprint,kept.notes[0].fingerprint);
});

