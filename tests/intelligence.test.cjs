const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {buildPlan}=load('audio/plan');
const {bareProject}=load('audio/soundfont-comparison');
const {createProject,parseProject,duplicateTrack,makeNote,gm,patchId}=load('core/project');
const {newComposition,interpretation,automaticVoice,newInstrument,withInterpretation,readIntelligence}=load('core/intelligence');
const {interpretPhrase,setDecisions,realizePhrase}=load('core/phrase-performance');
const {INSTRUMENT_REVISION}=load('core/instrument-profile');
const {intact}=load('audio/string-harmonics');
const digest='a'.repeat(64);
const events=p=>buildPlan(p,false,digest,undefined,48000).events;
function exercise(){
  const p=createProject(),t=p.tracks[0];
  t.notes=[60,64,67,65,65,60].map((k,i)=>makeNote(k,480*i,430,92));
  return p;
}
test('legacy opt-in, Bare and Original are reversible without flattening the score',()=>{
  const p=exercise(),before=JSON.stringify(p),fresh=newComposition(p);
  assert.equal(interpretation(p.tracks[0]),'original');
  assert.equal(interpretation(fresh.tracks[0]),'natural');
  assert.notDeepEqual(events(fresh),events(p));
  assert.deepEqual(events(bareProject(fresh)),events(bareProject(p)));
  const off={...fresh,tracks:fresh.tracks.map(t=>withInterpretation(t,'original'))};
  assert.deepEqual(events(off),events(p));
  assert.deepEqual(events(parseProject(JSON.stringify(fresh))),events(fresh));
  assert.deepEqual(events({...off,tracks:off.tracks.map(t=>withInterpretation(t,'natural'))}),events(fresh));
  assert.equal(JSON.stringify(p),before);
});
test('unknown policies and malformed local attachments fail closed',()=>{
  for(const x of [null,1,{},[],{version:2,mode:'expressive'},{version:1,mode:'natural',enabled:'yes'}])
    assert.equal(readIntelligence(x),undefined);
  assert.deepEqual(readIntelligence({version:1,mode:'natural',profile:{},reference:{},decisions:[{}]}),{version:1,mode:'natural'});
});
test('held and rejected suggestions follow duplicated note identities and survive reload',()=>{
  const p=newComposition(exercise()),t=p.tracks[0],choices=interpretPhrase(p,t);
  assert.ok(choices.length>=2);
  const a=setDecisions(p,t,new Set([choices[0].id]),'keep');
  const b=setDecisions(p,a,new Set([choices[1].id]),'written');
  const t2=duplicateTrack(b),copy=parseProject(JSON.stringify({...p,tracks:[t2]})).tracks[0];
  assert.equal(copy.intelligence.decisions.length,2);
  for(const d of copy.intelligence.decisions){
    assert.ok(copy.notes.some(n=>n.id===d.id));
    if(d.choice==='keep')assert.equal(d.id,d.decision.id);
  }
  assert.equal(copy.notes.some(n=>t.notes.some(m=>n.id===m.id)),false);
  assert.deepEqual(b.notes,t.notes);
});
test('only compatible, confident banks authorize a virtual string and earlier settings remain authoritative',()=>{
  const p=newComposition(exercise()),t=p.tracks[0];t.instrument=gm(33,'Finger Bass');
  t.notes.forEach(n=>n.key-=24);
  t.intelligence.profile={version:1,revision:INSTRUMENT_REVISION,digest,patch:patchId(t.instrument),family:'bass',confidence:.85,rate:48000,regions:[]};
  const voice=automaticVoice(t,digest,48000);
  assert.equal(voice.articulation.physical.presetFirst,true);
  assert.equal(t.articulation,undefined);
  assert.equal(automaticVoice(t,'b'.repeat(64),48000),t);
  assert.equal(automaticVoice(t,digest,44100),t);
  assert.equal(automaticVoice(voice,digest,48000),voice);
  assert.equal(newInstrument(t).intelligence.profile,undefined);
  assert.ok(events(p).some(e=>e.stroke?.presetEligible));
  assert.equal(realizePhrase({...p,ensemble:{enabled:true}},t,digest,48000).articulation,undefined);
  t.notes[0].protected=true;
  assert.equal(automaticVoice(t,digest,48000),t);
  assert.equal(realizePhrase(p,t,digest,48000).notes[0],t.notes[0]);
});
test('both excessive reinforcement and excessive cancellation veto a new timing, absent partials abstain',()=>{
  const rate=24000;
  function tone(db){
    const left=Float32Array.from({length:rate},(_,i)=>10**(db/20)*Math.sin(2*Math.PI*110*i/rate));
    return {left,right:left,rate};
  }
  const sample=tone(-18);
  for(const delta of [-5,5])assert.equal(intact(sample,sample,tone(-18+delta),0,.9,45),false);
  for(const delta of [-2,0,2])assert.equal(intact(sample,sample,tone(-18+delta),0,.9,45),true);
  assert.equal(intact(tone(-80),sample,sample,0,.9,45),false);
});
test('live input only uses earlier contacts and never schedules a guessed release or changes the score',()=>{
  const {livePhrase}=load('core/live-phrase');
  const p=newComposition(exercise()),t=p.tracks[0],before=JSON.stringify(p);
  assert.equal(livePhrase(p,withInterpretation(t,'original'),digest,48000),undefined);
  const play=livePhrase(p,t,digest,48000);
  const n=play.press(3,60,90);
  assert.equal(n.contour,undefined);
  play.release(3.21,60);
  const m=play.press(3.22,60,90);
  assert.ok(m.contour);
  assert.equal(m.articulation,undefined);
  for(let i=0;i<45;i++){play.press(4+i*.12,62,70);play.release(4+i*.12+.09,62);}
  assert.equal(JSON.stringify(p),before);
});
test('inferred links retain both sampled pitches and existing physical gestures keep their routing',()=>{
  const {presetFirst,replacesSample,supportedLink}=load('audio/articulation');
  const p=newComposition(exercise()),t=p.tracks[0];
  t.instrument=gm(33,'Finger Bass');
  t.notes=[29,31,29,28].map((k,i)=>makeNote(k,480*i,480,i%2?80:100));
  t.intelligence.mode='expressive';
  t.intelligence.profile={version:1,revision:INSTRUMENT_REVISION,digest,patch:patchId(t.instrument),family:'bass',confidence:.85,rate:48000,regions:[]};
  const get=()=>events(p).filter(e=>e.on).map(e=>e.stroke);
  const links=get();
  assert.deepEqual(links.map(s=>s.kind),['normal','hammer','normal','pull']);
  assert.deepEqual(links.map(s=>supportedLink(s)),[false,true,false,true]);
  assert.ok(presetFirst(links[0])&&presetFirst(links[2]));
  assert.ok(links.every(s=>!replacesSample(s)));
  for(const s of [links[1],links[3]]){
    assert.ok(replacesSample({...s,phraseLink:undefined}));
    assert.ok(replacesSample({...s,settings:{...s.settings,blend:100}}));
    assert.ok(replacesSample({...s,kind:'slide'}));
  }
  t.articulation=automaticVoice(t,digest,48000).articulation;
  t.notes[1].articulation='hammer';
  const explicit=get();
  assert.equal(explicit[1].phraseLink,undefined);
  assert.ok(replacesSample(explicit[1]));
  assert.ok(!presetFirst(explicit[0]));
});
