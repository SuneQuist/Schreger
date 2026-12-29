const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=name=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),name));
const {effectiveWeights,searchFields,regularization,printRisk}=load('audio/match-policy');
const {describeObjectives,objectiveKeys}=load('audio/match-objectives');
const {matchReference,applyMatch}=load('audio/match-reference');
const {createProject,makeNote,parseProject,PPQ}=load('core/project');
const {auditionProject,auditionInfo}=load('audio/reference');
const {DEFAULT_ARTICULATION}=load('core/articulation');
const {newStringModel}=load('core/modelling');
const {straight}=load('core/mix');
function bass(){
  const song=createProject(),t=song.tracks[0];
  song.seed=12345;
  t.id='instrument';
  t.modelling={override:'bass'};
  t.articulation={...DEFAULT_ARTICULATION,blend:50,physical:newStringModel('bass')};
  t.feel={...straight,velocity:4};
  t.notes=[43,38,33,28].map((k,i)=>({...makeNote(k,8645+i*PPQ,PPQ/2,98-i*10),
    id:'note'+i,articulation:i%2?'finger':'pop',contour:{air:1}}));
  return song;
}
function signal(value,key=43,seconds=.1) {
  const hz=440*2**((key-69)/12);
  const left=Float32Array.from({length:Math.round(16000*seconds)},(_,i)=>
    .2*Math.sin(i*2*Math.PI*hz/16000)+.003*value*Math.sin(i*.22*Math.PI));
  return {rate:16000,left,right:left};
}
test('source tick keeps the scheduled strike fixed across excerpts without persisting an extra note property',()=>{
  const song=bass(),t=song.tracks[0];
  const session=auditionProject(song,t,{mode:'notes',selection:['note0'],seconds:.224,projectTiming:true});
  assert.equal(session.tracks[0].notes[0].start,0);
  assert.equal(session.tracks[0].notes[0].performanceStart,8645);
  assert.equal(auditionInfo(session).writtenVelocity,98);
  assert.equal(auditionInfo(session).performanceSeed,auditionInfo(song).performanceSeed);
  assert.equal(auditionInfo(session).velocity,auditionInfo(song).velocity);
  assert.equal(parseProject(JSON.stringify(session)).tracks[0].notes[0].performanceStart,undefined);
  assert.equal(t.notes[0].start,8645);
});
test('strategies mask controls before probing, live weights depend only on reference evidence',()=>{
  const t=bass().tracks[0];
  const ids=(mode,live=false)=>searchFields(t,'deep','combined',false,mode,live).map(f=>f.id);
  assert.ok(ids('physical').includes('pickup'));
  assert.ok(!ids('physical').some(k=>/^(effects|fingerprint|model|sound|contour)\./.test(k)));
  assert.ok(!ids('performance').includes('pickup'));
  assert.ok(ids('performance').includes('hardness'));
  assert.ok(!ids('effects').includes('hardness'));
  assert.ok(ids('effects').includes('effects.room'));
  assert.ok(!ids('balanced',true).includes('effects.room'));
  const a=effectiveWeights({noise:0},true,.4),b=effectiveWeights({},true,.9);
  assert.equal(a.noise,0);
  assert.ok(b.harmonics>a.harmonics && a.waveform<a.harmonics && a.attack===50);
});
test('short, muted and drum notes cannot establish harmonic amplitudes from a four-cycle window',()=>{
  const w={start:0,end:.1,notes:[{key:43}]};
  const description=(x,changes={})=>describeObjectives(x,[{...w,...changes}]).features[0];
  const x=signal(2);
  assert.ok(description(x).pitches.length);
  assert.deepEqual(description(x,{release:.015}).pitches,[]);
  assert.deepEqual(description(x,{drum:true}).pitches,[]);
  x.left.fill(0,240);
  assert.deepEqual(description(x).pitches,[]);
});
test('gain, spacing, Q, movement and added limits cost points only when enabled',()=>{
  const fp={blend:100,modes:[{hz:1000,db:12,q:25},{hz:1100,db:-12,q:25}]};
  const distant=structuredClone(fp);
  distant.modes[1].hz=5500;
  assert.ok(printRisk(fp).cost>printRisk(distant).cost);
  assert.equal(printRisk(fp).pairs,1);
  assert.equal(printRisk({...fp,blend:0}).cost,0);
  const t={...bass().tracks[0],fingerprint:fp};
  const f=searchFields(t,'deep','instrument').find(f=>f.id==='hardness');
  const score=(n,strategy,x)=>regularization(t,[f],[{hardness:50}],[{hardness:x}],n,strategy);
  assert.ok(score(60,'balanced',100).total>score(60,'balanced',51).total);
  assert.ok(score(60,'preserve',100).total>score(60,'closest',100).total);
  assert.equal(score(0,'preserve',100).total,0);
});

test('one equal vote per training take, held-out notes scored only after selection, score exactly reproducible',async()=>{
  const song=bass(),t=song.tracks[0];
  const locks=searchFields(t,'deep','instrument').map(f=>f.id).filter(k=>k!=='hardness');
  const example=(i,value,validation=false)=>{
    const note=t.notes[i],seconds=i===0?.1:.12;
    const session=auditionProject(song,t,{mode:'notes',selection:[note.id],seconds});
    return {label:note.id,session,reference:signal(value,note.key,seconds),before:signal(5,note.key,seconds),seconds,validation};
  };
  const renders=[];
  const opts={...example(0,5),scope:'instrument',depth:'deep',naturalness:40,live:true,
    locked:locks,signal:new AbortController().signal,
    render:async({tracks:[row]},i,max,label,sec)=>{
      const [n]=row.notes;
      renders.push(n.id);
      assert.ok(i<=max);
      assert.equal(n.contour.air,1);
      return signal(5+row.articulation.physical.contact.hardness-t.articulation.physical.contact.hardness,n.key,sec);
    }};
  const train=[example(1,28),example(2,28)];
  const alone=await matchReference(opts);
  assert.equal(alone.trials,0);
  const result=await matchReference({...opts,examples:[...train,example(3,60,true)]});
  assert.ok(result.rows.length);
  assert.equal(result.patch.notes.size,0);
  assert.equal(renders.filter(v=>v==='note3').length,1);
  assert.equal(renders.at(-1),'note3');
  const next=await matchReference({...opts,examples:[...train,example(3,1,true)]});
  assert.deepEqual(next.patch,result.patch);
  assert.equal(result.error,next.error);
  const d=result.diagnostics;
  assert.equal(d.examples.length,4);
  for (const phase of ['before','after']){
    let mean=0;
    for(const entry of d.examples.filter(e=>!e.validation)){
      const {weights,components,error}=entry[phase];
      const sum=fn=>objectiveKeys.reduce((total,k)=>total+fn(k),0);
      assert.ok(Math.abs(error-sum(k=>components[k]*weights[k])/sum(k=>weights[k]))<1e-10);
      mean+=error/3;
    }
    assert.ok(Math.abs(mean-d[phase])<1e-10);
    const total=phase==='before'?result.initialError:result.error;
    const cost=phase==='before'?d.initialCost:d.cost;
    assert.ok(Math.abs(total-mean-cost.total)<1e-10);
  }
  assert.ok(d.after<d.before);
  assert.deepEqual(applyMatch(t,result.patch).notes,t.notes);
  assert.deepEqual(Object.keys(result.patch.instrument),['hardness']);
  assert.ok(!JSON.stringify(d).includes('"left"'));
  await assert.rejects(matchReference({...opts,scope:'notes',examples:train}),/Whole instrument/);
});

test('fresh fingerprints merge independent training pitches once and reuse the saved bank on later fits',()=>{
  const {captureTargets}=load('audio/match-character');
  const song=bass(),t=song.tracks[0];
  const fields=searchFields(t,'deep','instrument').filter(f=>f.panel==='Fingerprint'&&f.id!=='fingerprint.0');
  const zeros=Object.fromEntries(fields.map(f=>[f.id,0]));
  const windows=n=>[{notes:[n],start:0,end:.1}];
  function capture(track) {
    const target={window:0,initial:{...zeros}};
    const extras=t.notes.slice(1,3).map(n=>({segments:windows(n),reference:signal(30,n.key),
      rendered:signal(5,n.key),audible:[true]}));
    captureTargets(track,[target],[{...zeros}],fields,windows(t.notes[0]),[true],signal(30),signal(5),c=>c,extras);
    return target.print;
  }
  const first=capture(t);
  assert.deepEqual([...first.keys].sort(),[33,38,43]);
  assert.equal(first.count,3);
  assert.ok(first.modes.length>0&&first.modes.length<=10);
  assert.equal(first.modes[0].db,0);
  assert.equal(capture({...t,fingerprint:first}),first);
});
