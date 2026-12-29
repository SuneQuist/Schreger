const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {createProject,makeNote,PPQ}=load('core/project');
const {describeObjectives,compareObjectives,objectiveKeys,motionKeys}=load('audio/match-objectives');
const {matchReference,applyMatch}=load('audio/match-reference');
const {matchFields}=load('audio/match-fields');
const {effectiveWeights}=load('audio/match-policy');
const {ContourVoice}=load('audio/contour-voice');
const {developmentMoves,followTowards,attackSimilarity}=load('audio/attack-fit');
const rate=48000,seconds=.224;
const window={start:0,end:seconds,notes:[{key:45}]};
const only=(...keys)=>Object.fromEntries(objectiveKeys.map(k=>[k,keys.includes(k)?100:0]));
function synth(s={},offset=0,key=45){
  const voice=new ContourVoice(rate,key,s,undefined,90,undefined,'sample');
  const freq=440*2**((key-69)/12);
  const left=Float32Array.from({length:Math.round(seconds*rate)},(_,i)=>{
    if(i<offset)return 0;
    const t=(i-offset)/rate;
    const p=f=>Math.cos(2*Math.PI*f*t);
    return voice.process((.22*p(freq)+.1*p(2*freq)+.09*p(3200)+.07*p(8100))*Math.exp(-5*t));
  });
  return {rate,left,right:left};
}
test('legacy weights, live reductions and lag compensation stay separate from the audio',()=>{
  const legacy=only('attack');
  for(const k of motionKeys)delete legacy[k];
  assert.deepEqual(effectiveWeights(legacy,false,1),only('attack'));
  const live=effectiveWeights({},true,.2);
  assert.ok(motionKeys.every(k=>live[k]>0&&live[k]<50));
  const a=synth(),b=synth({},288),c=synth({},336);
  const desc=x=>describeObjectives(x,[window]);
  const compare=x=>compareObjectives(desc(a),desc(x),only('timing'),undefined,undefined,288);
  const result=compare(b);
  assert.equal(result.phases.perWindow[0].onsetDeltaMs,6);
  assert.equal(result.motion.b.firstFrame,288);
  assert.equal(result.latencyMs,6);
  assert.equal(result.correctedMs,0);
  assert.equal(result.error,0);
  assert.equal(compare(c).error,1/20);
  assert.equal(compare(synth({},48)).latencyMs,0);
  const common=compareObjectives(desc(b),desc(b),only('timing'),undefined,undefined,288);
  assert.equal(common.error,0);
  assert.equal(common.correctedMs,0);
  assert.equal(attackSimilarity(a,b),1);
  assert.ok(attackSimilarity(a,synth({lowStart:1}))<.998);
});
test('proposals follow the supplied direction and the actual resonance key and course',()=>{
  const brief=(x,y)=>({report:{a:{gates:[{mid:{firstHalf:x}}]},b:{gates:[{mid:{firstHalf:y}}]},partials:[]},key:45});
  assert.ok(developmentMoves([brief(65,40)]).midFront>0);
  assert.ok(developmentMoves([brief(40,65)]).midFront<0);
  assert.ok(Math.abs(developmentMoves([brief(65,40),brief(40,65)]).midFront)<1e-8);
  const mode={hz:1800,db:5,q:24,key:50,follow:30};
  assert.equal(followTowards(mode,50,0,1800),undefined);
  assert.equal(followTowards(mode,50,12,4400),undefined);
  const desired=1800*2**.4, fit=followTowards(mode,50,12,desired);
  assert.ok(Math.abs(fit.follow-40)<1e-8&&fit.width>0);
  assert.ok(Math.abs(followTowards(mode,62,0,desired).follow-40)<1e-8);
});
function example(key,settings) {
  const session=createProject(),t=session.tracks[0];
  t.id='same';
  t.notes=[makeNote(key,0,PPQ,90)];
  return {session,seconds,before:synth({},0,key),reference:synth(settings,0,key),label:String(key)};
}
test('Deep uses measured energy, respects locks and keeps check-only audio out of all trials',async()=>{
  const main=example(45,{midFront:4,lowStart:.6}),track=main.session.tracks[0];
  const options={...main,scope:'instrument',depth:'deep',naturalness:10,signal:new AbortController().signal,
    locked:matchFields(track,'deep','instrument').map(f=>f.id).filter(k=>!['contour.midFront','contour.lowStart'].includes(k)),
    priorities:only('energyTiming','lowPhase','contactWave')};
  const trial=async(held)=>{
    const seen=[];
    const result=await matchReference({...options,examples:[example(49,{midFront:3,lowStart:.55}),
      {...example(57,held),validation:true}],render:async({tracks:[t]},index,max)=>{
      assert.ok(index<=max);
      const n=t.notes[0],v=t.contour??{};
      if(n.key!==57)seen.push([n.key,v]);
      assert.ok(Object.keys(v).every(k=>k==='midFront'||k==='lowStart'));
      return synth(v,0,n.key);
    }});
    return {seen,result};
  };
  const {seen,result}=await trial({midFront:-5}),again=await trial({midFront:5});
  assert.deepEqual(seen,again.seen);
  assert.deepEqual(result.patch,again.result.patch);
  assert.ok(result.diagnostics.coordinated>0&&result.error<result.initialError);
  const kept=applyMatch(track,result.patch);
  assert.ok(kept.contour.midFront>0);
  assert.deepEqual(synth(kept.contour),result.clip);
  assert.ok(result.diagnostics.examples.every(e=>e.after.motion?.b.gates.length===3));
  assert.ok(!JSON.stringify(result.diagnostics).includes('"left"'));
  assert.ok(result.diagnostics.examples[2].validation);
});
test('unmeasurable attack-only priorities cannot accept a chord or borrow a held-out attack',async()=>{
  const main=example(40,{midFront:1}),t=main.session.tracks[0];
  t.notes.push(makeNote(48,0,PPQ,88));
  await assert.rejects(matchReference({...main,scope:'instrument',depth:'deep',signal:new AbortController().signal,
    priorities:only(...motionKeys),examples:[{...example(41,{}),validation:true}],render:async()=>assert.fail()}),/isolated attacks/);
});
test('a chord lacking attack evidence cannot dilute the error on a separate pitched take',async()=>{
  const main=example(45,{}),t=main.session.tracks[0];
  t.notes.push(makeNote(48,0,PPQ,88));
  const result=await matchReference({...main,scope:'instrument',depth:'deep',signal:new AbortController().signal,
    priorities:only('energyTiming'),examples:[example(49,{midFront:3})],
    locked:matchFields(t,'deep','instrument').map(f=>f.id).filter(k=>k!=='contour.midFront'),
    render:async({tracks:[row]})=>synth(row.contour,0,row.notes[0].key)});
  const d=result.diagnostics;
  assert.equal(d.examples[0].before.scored,false);
  assert.equal(d.examples[1].before.scored,true);
  assert.ok(d.before>0 && d.after<d.before);
  for(const key of ['before','after'])assert.equal(d[key],d.examples[1][key].error);
});
