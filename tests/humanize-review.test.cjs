const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,makeTrack,makeNote,patchId,createProject,PPQ,rememberEntryEdits,parseProject}=load('core/project');
const {reviewScope,measuredScore,applyHumanize,restoreHumanize}=load('core/humanize-review');
const {planPerformance}=load('core/humanize-performance');
const {approveReconstruction,bakeReconstruction}=load('core/reconstruction');
const {naturalOptions,reconstructScore}=load('core/reconstruct-score');
const {interpretPhrase,phraseAvailable,realizePhrase}=load('core/phrase-performance');
const {INSTRUMENT_REVISION,readInstrumentProfile}=load('core/instrument-profile');
const {makeEnhancement}=load('core/enhancement');
const {buildPlan,attackVelocity}=load('audio/plan');
const options={...naturalOptions,style:'automatic'};
const all=t=>new Set(t.notes.map(n=>n.id));
const first=p=>p.tracks[0];
const reload=p=>parseProject(JSON.stringify(p));
const score=(...tracks)=>({...createProject(),bpm:120,seed:42,bars:8,tracks});
const attacks=p=>buildPlan(p).events.filter(e=>e.on&&!e.control).map(attackVelocity);
const unlocked=()=>false;
const scope=(p,mode='Instrument',ids=undefined,selection=[],tick=0,locked=unlocked)=>
  reviewScope(p,first(p),mode,ids,selection,tick,locked);
const selected=(t,...indexes)=>new Map([[t.id,new Set(indexes.map(i=>t.notes[i].id))]]);
const nothing=new Set();
function phrase(){
  const t=makeTrack(gm(73,'Flute'));
  t.intelligence={version:1,mode:'expressive',autoStrings:false};
  t.notes=[72,74,76,79,77,76,74,72].map((k,i)=>({
    ...makeNote(k,i*PPQ,PPQ,126),entryVelocity:'authored',entryDuration:'authored'}));
  return t;
}
function measurement(patch,attackMs){
  const regions=[72,73,74,75,76,77,78,79].map(key=>({
    key,firstKey:key,lastKey:key,velocity:101,low:1,high:127,voices:1,loops:1,root:key,stretch:0,
    level:-17,crest:7,attackMs,decayDb:-3,releaseDb:-31,centroid:870,texture:.09,
    harmonics:[.32,.08,.07,0,0,.03],motion:.04,width:.15,phase:.89,repeat:1,
    pitchSpan:3,deviation:1,body:true,strike:false,confidence:.85
  }));
  const profile=readInstrumentProfile({version:1,revision:INSTRUMENT_REVISION,digest:patch.bankId??'a'.repeat(64),
    patch:patchId(patch),rate:48000,family:'flute',regions});
  const enhancement=makeEnhancement({patch:profile.patch,digest:profile.digest,summary:'Measured sustain',
    contour:{arcEnd4:-.65,impactTrim:.24},variation:0});
  return {profile,enhancement};
}
function sound(t){
  const instrument={...t.instrument,bankId:'b'.repeat(64)};
  return {id:t.id,reasons:[],...measurement(t.instrument,98),alternative:{
    option:{id:patchId(instrument),instrument,bankName:'Alternate'},reason:'Same instrument',
    ...measurement(instrument,15)}};
}
const trim=t=>({id:t.id,name:t.name,role:'melody',from:80,to:76,locked:false,reason:'Ease level'});
function recommend(p,{ids,whole}=scope(p),sounds=[],presets=nothing,tones=nothing,mix=[],o=options){
  const measured=measuredScore(p,sounds,presets,whole);
  const parts=planPerformance(measured,o,ids);
  return applyHumanize(p,parts,ids,whole,sounds,presets,tones,mix);
}
test('Instrument, phrase and selection have distinct authority even when every note is selected',()=>{
  const t=phrase(),other=phrase(),p=score(t,other);
  t.notes.slice(4).forEach(n=>n.start+=PPQ);
  const initial=selected(t,1,2),selection=[...all(t)];
  const instrument=scope(p);
  assert.deepEqual(instrument.ids,new Map([[t.id,all(t)]]));
  assert.deepEqual(instrument.whole,new Set([t.id]));
  const subset=scope(p,'Selected notes',initial);
  assert.deepEqual(subset.ids,initial);
  assert.deepEqual(subset.whole,nothing);
  const every=scope(p,'Selected notes',instrument.ids,selection);
  assert.deepEqual(every.ids,instrument.ids);
  assert.deepEqual(every.whole,nothing);
  const phraseOnly=scope(p,'Phrase',initial,[t.notes[2].id],7*PPQ);
  assert.deepEqual(phraseOnly.ids,selected(t,0,1,2,3));
  assert.deepEqual(phraseOnly.whole,nothing);
  const locked=scope(p,'Instrument',undefined,[],0,()=>true);
  assert.equal(locked.ids.size+locked.whole.size,0);
});
test('Arrangement excludes locked and muted tracks, filters by solo and deduplicates repeated source notes',()=>{
  const t=phrase(),muted=phrase(),locked=phrase(),lead=phrase(),p=score(t,muted,locked,lead);
  muted.muted=true;
  t.sections=[0,1].map(i=>({id:'s'+i,name:'Copy',sourceStart:2*PPQ,duration:3*PPQ,start:i*4*PPQ}));
  const run=()=>scope(p,'Arrangement',undefined,[],0,x=>x.id===locked.id);
  const a=run();
  assert.deepEqual(a.ids,new Map([...selected(t,2,3,4),[lead.id,all(lead)]]));
  assert.deepEqual(a.whole,new Set([lead.id]));
  lead.solo=true;
  assert.deepEqual(run().ids,new Map([[lead.id,all(lead)]]));
});
test('Selection cannot approve a preset, enhancement or mix even with a complete proposal',()=>{
  const t=phrase(),p=score(t),sounds=[sound(t)],yes=new Set([t.id]),before=structuredClone(p);
  const ids=selected(t,1,4),plan=planPerformance(p,options);
  const q=applyHumanize(p,plan,ids,nothing,sounds,yes,yes,[trim(t)]),a=first(q);
  assert.deepEqual(p,before);
  assert.deepEqual(a.instrument,t.instrument);
  assert.deepEqual(a.intelligence,t.intelligence);
  assert.equal(a.enhancement??a.humanized??a.balance,undefined);
  assert.equal(a.sound.volume,80);
  assert.deepEqual(a.notes.filter(n=>n.rebuilt?.humanized).map(n=>n.id),[...ids.get(t.id)]);
  for(const [i,n] of t.notes.entries())if(i!==1&&i!==4)assert.deepEqual(a.notes[i],n);
  const restored=restoreHumanize(reload(q),ids,nothing);
  assert.deepEqual(first(restored).notes,first(reload(p)).notes);
  assert.equal(restoreHumanize(restored,ids,nothing),restored);
});
test('Approved values are editable, saved and audible once, with scoped restore and no style change',()=>{
  const t=phrase(),p=score(t),before=structuredClone(p);
  t.notes.forEach(n=>n.duration-=90);
  const {ids,whole}=scope(p);
  const q=recommend(p,{ids,whole},[],nothing,nothing,[],{...options,timing:true,length:true});
  const a=first(q);
  assert(a.notes.every(n=>n.rebuilt?.humanized&&n.velocity<126));
  assert(a.notes.some((n,i)=>n.start!==t.notes[i].start));
  assert(a.notes.some((n,i)=>n.duration!==t.notes[i].duration));
  assert(a.notes.some(n=>n.actions));
  assert.equal(a.reconstruction,undefined);
  assert.equal(a.intelligence.mode,before.tracks[0].intelligence.mode);
  assert.deepEqual(interpretPhrase(q,a),[]);
  assert.deepEqual(attacks(q),a.notes.map(n=>n.velocity));
  const saved=reload(q);
  assert.deepEqual(attacks(saved),attacks(q));
  assert.deepEqual(planPerformance(saved,options,ids)[0].notes,[]);
  const partial=restoreHumanize(saved,selected(t,2),nothing);
  assert.deepEqual(first(partial).notes[2],first(reload(p)).notes[2]);
  assert.deepEqual(first(partial).notes[1],first(saved).notes[1]);
  const full=restoreHumanize(partial,ids,whole);
  assert.deepEqual(first(full).notes,first(reload(p)).notes);
  assert.deepEqual(attacks(full),attacks(p));
});
test('Earlier overlay, baked approval, manual edits and protected notes survive ordinary apply and restore',()=>{
  const t=phrase(),p=score(t),parts=reconstructScore(p,naturalOptions);
  const old=approveReconstruction(p,parts,selected(t,0,1));
  const legacy=bakeReconstruction(old,selected(t,0),true);
  first(legacy).notes[2].protected=true;
  first(legacy).intelligence.decisions=[{choice:'written',id:t.notes[3].id}];
  const q=recommend(legacy,scope(legacy),[],nothing,nothing,[],{...options,style:'natural'}),a=first(q);
  assert.deepEqual(a.notes.slice(0,4),first(legacy).notes.slice(0,4));
  assert.deepEqual(a.reconstruction,first(legacy).reconstruction);
  assert.deepEqual(a.intelligence,first(legacy).intelligence);
  assert(a.notes[5].rebuilt.humanized);
  const edited=rememberEntryEdits(a,{...a,notes:a.notes.map((n,i)=>i===4?{...n,velocity:61}:i===5?{...n,protected:true}:n)});
  const saved=reload({...q,tracks:[edited]});
  const {ids,whole}=scope(saved),r=first(restoreHumanize(saved,ids,whole));
  assert.deepEqual(r.notes.slice(0,6),first(saved).notes.slice(0,6));
  assert.deepEqual(r.notes.slice(6),first(reload(legacy)).notes.slice(6));
  assert.deepEqual(r.reconstruction,first(saved).reconstruction);
});
test('Opt-in preset uses its own response for planning. Enhancement, preset and fader restore after saving',()=>{
  const t=phrase(),p=score(t),s=sound(t),yes=new Set([t.id]);
  t.intelligence.profile=s.profile;
  const snapshot=structuredClone(p);
  const review=scope(p),{ids,whole}=review;
  const same=measuredScore(p,[s],nothing,whole),alt=measuredScore(p,[s],yes,whole);
  assert.deepEqual(first(same).instrument,t.instrument);
  assert.deepEqual(first(alt).instrument,s.alternative.option.instrument);
  assert.deepEqual(first(alt).intelligence.profile,s.alternative.profile);
  assert.equal(first(alt).enhancement,undefined);
  assert.notEqual(planPerformance(same,options,ids)[0].style,planPerformance(alt,options,ids)[0].style);
  const defaultTake=recommend(p,review,[s],nothing,yes);
  assert.deepEqual(first(defaultTake).instrument,t.instrument);
  assert.deepEqual(first(defaultTake).enhancement,s.enhancement);
  assert.equal(first(defaultTake).humanized.preset,undefined);
  const q=recommend(p,review,[s],yes,yes,[trim(t)]),a=first(q);
  assert.deepEqual(p,snapshot);
  assert.deepEqual(a.instrument,s.alternative.option.instrument);
  assert.deepEqual(a.enhancement,s.alternative.enhancement);
  assert.equal(a.humanized.version,1);
  assert.deepEqual(a.humanized.preset.original,t.instrument);
  assert.deepEqual(a.humanized.preset.applied,a.instrument);
  assert.deepEqual(a.humanized.preset.profile,t.intelligence.profile);
  assert.equal(a.humanized.volume,76);
  assert.equal(a.sound.volume,76);
  assert.deepEqual(a.humanized.enhancement,a.enhancement);
  assert.equal(a.articulation??a.modelling,undefined);
  const saved=reload(q);
  assert.deepEqual(first(saved).humanized,a.humanized);
  assert.deepEqual(attacks(saved),attacks(q));
  const partial=restoreHumanize(saved,selected(t,1,2),nothing);
  assert.deepEqual(first(partial).humanized,a.humanized);
  assert.equal(first(partial).sound.volume,76);
  const restored=restoreHumanize(partial,ids,whole);
  assert.deepEqual(first(restored),first(reload(p)));
  assert.equal(restoreHumanize(restored,ids,whole),restored);
});
test('Enhancement only keeps live interpretation active, without baking unapproved performance changes',()=>{
  const t=phrase(),p=score(t),s=sound(t),yes=new Set([t.id]),{ids,whole}=scope(p);
  const q=recommend(p,{ids,whole},[s],nothing,yes,[],{...options,velocity:false,articulation:false,expression:false});
  assert.deepEqual(first(q).notes,t.notes);
  assert.deepEqual(first(q).intelligence,t.intelligence);
  assert.equal(first(q).enhancement.patch,s.enhancement.patch);
  for(const testScore of [q,reload(q)]){
    const part=first(testScore);
    assert.ok(phraseAvailable(testScore,part));
    assert.deepEqual(realizePhrase(testScore,part).notes,realizePhrase(p,t).notes);
  }
  assert.deepEqual(first(restoreHumanize(q,ids,whole)),t);
});
test('Mix approval excludes custom, automated, reserved, protected and stale faders',()=>{
  const t=phrase(),custom=phrase(),automated=phrase(),held=phrase(),approved=phrase(),stale=phrase();
  const p=score(t,custom,automated,held,approved,stale);
  custom.sound.volume=92;
  automated.automation=[{parameter:'volume',tick:PPQ,value:72,curve:'step'}];
  held.notes[1].protected=true;
  approved.balance={version:1,original:72,applied:80,role:'melody'};
  const mix=p.tracks.map(x=>({...trim(x),from:x===stale?82:x.sound.volume}));
  const q=recommend(p,scope(p,'Arrangement'),[],nothing,nothing,mix);
  assert.equal(first(q).sound.volume,76);
  assert.equal(first(q).humanized.volume,76);
  for(const [i,t] of q.tracks.entries())if(i){
    assert.deepEqual(t.balance,p.tracks[i].balance);
    assert.deepEqual(t.sound,p.tracks[i].sound);
    assert.equal(t.humanized,undefined);
  }
  const user=reload(q);
  first(user).sound.volume=91;
  const {ids,whole}=scope(user);
  const undone=restoreHumanize(user,ids,whole);
  assert.equal(first(undone).sound.volume,91);
});
test('Malformed restoration metadata cannot change an instrument, remove a later treatment or hijack the mixer',()=>{
  const t=phrase(),p=score(t),s=sound(t),yes=new Set([t.id]),{ids,whole}=scope(p);
  const q=recommend(p,{ids,whole},[s],yes,yes,[trim(t)]),a=first(q);
  a.humanized.preset.original.program=90;
  a.humanized.volume=-20;
  a.enhancement={...a.enhancement,amount:9};
  const saved=reload(q);
  assert.equal(first(saved).humanized,undefined);
  const restored=first(restoreHumanize(saved,ids,whole));
  assert.deepEqual(restored.instrument,a.instrument);
  assert.deepEqual(restored.enhancement,a.enhancement);
  assert.equal(restored.sound.volume,76);
});
test('A later protection decision preempts the proposed note, preset, enhancement and mix',()=>{
  const t=phrase(),p=score(t),s=sound(t),yes=new Set([t.id]),{ids,whole}=scope(p);
  const parts=planPerformance(p,options,ids);
  t.notes[0].protected=true;
  const q=applyHumanize(p,parts,ids,whole,[s],yes,yes,[trim(t)]),a=first(q);
  assert.deepEqual(a.notes[0],t.notes[0]);
  assert.ok(a.notes[2].rebuilt?.humanized);
  assert.deepEqual(a.instrument,t.instrument);
  assert.equal(a.enhancement??a.humanized??a.balance,undefined);
  assert.equal(a.sound.volume,80);
  const occupied={...p,ensemble:{enabled:true}};
  assert.equal(applyHumanize(occupied,parts,ids,whole,[s],yes,yes,[trim(t)]),occupied);
});
test('Selected sections and selected notes intersect active source IDs. Neither can change a whole instrument',()=>{
  const t=phrase(),other=phrase(),p=score(t,other);
  t.sections=[{id:'one',name:'One',sourceStart:2*PPQ,start:0,duration:4*PPQ}];
  t.notes[4].velocity=0;
  const selectedIds=new Map([...selected(t,1,2,4,5,7),[other.id,all(other)]]);
  const a=scope(p,'Selected sections',selectedIds);
  assert.deepEqual(a.ids,new Map([...selected(t,2,5),[other.id,all(other)]]));
  assert.deepEqual(a.whole,nothing);
  const b=scope(p,'Selected notes',undefined,[t.notes[1].id,t.notes[2].id,t.notes[4].id,other.notes[2].id]);
  assert.deepEqual(b.ids,selected(t,2));
  assert.deepEqual(b.whole,nothing);
  assert.equal(scope(p,'Selected notes').ids.size,0);
  assert.equal(restoreHumanize(p,a.ids,a.whole),p);
});
test('Automatic no-change decisions hold the whole part even when optional categories are enabled',()=>{
  const t=phrase(),p=score(t),s=sound(t),yes=new Set([t.id]);
  t.notes.forEach((n,i)=>n.velocity=[63,71,79,91,94,83,70,62][i]);
  assert.equal(recommend(p,scope(p),[s],yes,yes,[trim(t)]),p);
  t.notes.forEach(n=>n.velocity=126);
  assert.equal(recommend(p,scope(p),[s],yes,yes,[trim(t)],{...options,strength:0}),p);
  assert.equal(recommend(p,scope(p,'Selected notes'),[s],yes,yes,[trim(t)]),p);
});

test('Manual velocities survive a uniform imported line and a subsequent save',()=>{
  const t=phrase();
  const old={...t,notes:t.notes.map((n,i)=>i===1?{...n,velocity:95}:n)};
  const edited=rememberEntryEdits(old,t);
  assert(edited.notes[1].writtenDynamic);
  const p=reload(score(edited)),r=recommend(p);
  assert.deepEqual(first(r).notes[1],first(p).notes[1]);
  assert(first(r).notes.some(n=>n.rebuilt));
});

test('Freshly imported notes are authorized across parts, without track-wide changes',()=>{
  const a=phrase(),b=phrase(),p=score(a,b);
  const target=new Map([...selected(a,0,1),...selected(b,2,3)]);
  const result=scope(p,'Imported notes',target);
  assert.deepEqual(result.ids,target);
  assert.equal(result.whole.size,0);
  const q=recommend(p,result);
  for(const [i,t] of q.tracks.entries()){
    assert.equal(t.notes.filter(n=>!!n.rebuilt).length,2);
    for(const [j,n] of t.notes.entries())if(!target.get(t.id).has(n.id))assert.deepEqual(n,p.tracks[i].notes[j]);
  }
});
