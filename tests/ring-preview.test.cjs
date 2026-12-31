const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,createProject,parseProject,editorNote,rememberEntryEdits}=load('core/project');
const {buildPlan}=load('audio/plan');
const {keptGesture}=load('core/kept-gesture');
const {createPhraseDraft,retainPhraseDraft,applyPhraseDraft}=load('core/ring-preview');
function project(){
 const p=createProject(),t=p.tracks[0];p.bpm=135;p.bars=4;p.seed=541;
 t.instrument=gm(36,'Slap Bass 1');
 t.autoPerformance={enabled:true,style:'funk',rhythm:true,variation:20};
 t.notes=[28,33,38,33].map((key,i)=>{
   const n={...editorNote(key,i*960,120),articulation:'slap'};
   return {...n,autoKept:{...keptGesture(n,false),slapGate:n.duration}};
 });
 return p;
}
const notes=p=>p.tracks[0].notes;
const preview=(p,ns=notes(p))=>createPhraseDraft(p,p.tracks[0].id,new Set(ns.map(n=>n.id)),'open');
const apply=(p,d,ns)=>applyPhraseDraft(p,d,ns&&new Set(ns.map(n=>n.id)));
const facts=p=>buildPlan(p).events.filter(e=>e.on).map(e=>[e.time,e.velocity,e.key,e.stroke.kind,e.stroke.stringId,e.stroke.from,e.stroke.fromAge]);
function edit(p,i,change){
 const q=structuredClone(p);
 Object.assign(notes(q)[i],change);
 return q;
}
test('Open only touches a checked gate with both ends selected and preserves the attack after reload',()=>{
 const p=project(),[a,b,c,z]=notes(p),before=JSON.stringify(p);
 const d=preview(p);
 assert.deepEqual(d.suggestions.map(s=>s.id),[a.id,b.id,c.id]);
 assert.equal(preview(p,[a,c]).suggestions.length,0);
 assert.equal(apply(p,d,[]),p);
 const q=apply(p,d,[b]);
 assert.deepEqual(notes(q).map(n=>n.duration),[120,960,120,120]);
 for(const n of [a,c,z])assert(notes(q).includes(n));
 assert.equal(notes(q)[1].autoKept.slapGate,120);
 assert.deepEqual(facts(q),facts(p));
 assert.deepEqual(buildPlan(parseProject(JSON.stringify(q))).events,buildPlan(q).events);
 assert.equal(preview(apply(p,d)).suggestions.length,0);
 assert.equal(JSON.stringify(p),before);
});
test('Open respects explicit duration and velocity, holds, written markings, locks and fingering at either endpoint',()=>{
 const p=project(),d=preview(p),a=notes(p)[0];
 for(const i of [0,1])for(const extra of [{protected:true},{autoHold:true},{notation:{voice:2}},
   {entryDuration:'authored'},{entryVelocity:'authored'},{velocity:99},{duration:121},
   {actions:{strike:'pick'}},{contour:{}},{excitation:{}},{fingerprint:{}},{noteColour:{}},
   {autoKept:undefined,fingering:{string:1}},{autoKept:undefined,articulation:'slap'}]){
   const q=edit(p,i,extra);
   for(const stage of [preview(q),d,retainPhraseDraft(d,q)])assert.equal(apply(q,stage,[a]),q);
 }
});
test('Open uses half a beat to one beat, integrates tempo across a gate and never bridges a longer rest',()=>{
 const p=project(),t=p.tracks[0],a=t.notes[0];
 function offered(ticks,bpm,tempoChanges=[]){
   const q=project();q.bpm=bpm;q.tempoChanges=tempoChanges;
   const n=notes(q)[1];n.start=ticks;n.autoKept.start=ticks;
   return preview(q).suggestions.some(s=>s.id===notes(q)[0].id);
 }
 assert(!offered(240,135));assert(offered(480,135));assert(offered(960,135));assert(!offered(1080,135));
 assert(!offered(960,80));assert(offered(960,80,[{tick:480,bpm:160}]));
 assert(!offered(960,135,[{tick:480,bpm:50}]));
 assert.equal(apply(p,preview(p),[a]).tracks[0].notes[0].duration,960);
});
test('Parked Open never substitutes a replacement destination, even at the same tick and pitch',()=>{
 const p=project(),d=preview(p),q=edit(p,1,{id:'different'});
 const r=retainPhraseDraft(d,q);
 assert.equal(r.suggestions.length,1);
 assert.equal(r.suggestions[0].id,notes(p)[2].id);
 assert.equal(apply(q,d,[notes(p)[0]]),q);
 assert.equal(retainPhraseDraft(r,p).suggestions.length,1);
 assert.equal(retainPhraseDraft(d,{...p,bpm:125}).suggestions.length,0);
});
test('Open declines arrangements, overlaps, silent or repeated voices and preserves other tracks',()=>{
 const p=project(),d=preview(p);
 for(const q of [edit(p,1,{start:35}),edit(p,1,{start:0}),edit(p,1,{notation:{voice:2}})])
   assert.equal(apply(q,d),q);
 for(const patch of [{sections:[]},{variation:{}},{instrument:gm(0,'Grand Piano'),modelling:{override:'piano'}},{autoPerformance:undefined}]){
   const q=structuredClone(p);Object.assign(q.tracks[0],patch);
   assert.equal(preview(q).suggestions.length,0);assert.equal(apply(q,d),q);
 }
 const q=structuredClone(p);q.tracks[0].sound.repetition.voices=2;assert.equal(apply(q,d),q);
 const z=edit(p,1,{velocity:0});assert.equal(apply(z,d,[notes(p)[0]]),z);
 p.tracks.push(project().tracks[0]);const a=apply(p,d);
 assert.notEqual(a,p);assert.equal(a.tracks.at(-1),p.tracks.at(-1));
});
test('Authored duration survives resize back to the click length, save and reload without changing dynamics',()=>{
 const p=project(),t=p.tracks[0];
 const change=(x,d)=>rememberEntryEdits(x,{...x,notes:x.notes.map((n,i)=>i?n:{...n,duration:d})});
 const q=change(change(t,240),120);
 assert.equal(q.notes[0].entryDuration,'authored');
 assert.equal(q.notes[0].entryVelocity,'default');
 assert.equal(q.notes[1],t.notes[1]);
 const x=parseProject(JSON.stringify({...p,tracks:[q]}));
 assert.equal(notes(x)[0].entryDuration,'authored');
 assert(!preview(x).suggestions.some(s=>s.id===notes(p)[0].id));
 const next=apply(p,preview(p)).tracks[0];
 assert.equal(rememberEntryEdits(t,next,true),next);
});

function quick(keys=[33,45,33,35,38]){
 const p=project(),t=p.tracks[0];
 t.notes=keys.map((key,i)=>{
   const n={...editorNote(key,240*i,120),articulation:key>=45?'pop':'slap'};
   return {...n,autoKept:{...keptGesture(n,false),slapGate:n.duration}};
 });
 return p;
}
const run=p=>createPhraseDraft(p,p.tracks[0].id,new Set(notes(p).map(n=>n.id)),'open',true);
test('Quick runs keep both low sides of octave leaps short without an explicit decision',()=>{
 const p=quick(),d=run(p),orig=JSON.stringify(p);
 assert.deepEqual(d.suggestions.map(x=>x.ambiguous),[true,false,true,false]);
 const q=applyPhraseDraft(p,d);
 assert.deepEqual(notes(q).map(n=>n.duration),[120,240,120,240,120]);
 assert.deepEqual(facts(q),facts(p));
 assert.equal(JSON.stringify(p),orig);
 const ids=new Set([notes(p)[0].id]);
 const change=touch=>applyPhraseDraft(p,d,ids,new Map([[notes(p)[0].id,touch]]));
 assert.equal(change('short'),p);
 for(const touch of ['ring','muted','ghost']){
  const z=change(touch),a=notes(z)[0];
  assert.equal(a.articulation,touch==='ring'?'slap':'dead');
  assert.equal(a.duration,touch==='muted'?120:240);
  assert.deepEqual(notes(z).slice(1),notes(p).slice(1));
  assert.deepEqual(facts(z).slice(1),facts(p).slice(1));
  assert.deepEqual(buildPlan(parseProject(JSON.stringify(z))).events,buildPlan(z).events);
 }
});
test('Quick runs reject stale leap choices, authored endpoints and deselection',()=>{
 const p=quick(),d=run(p),a=notes(p)[0],ids=new Set([a.id]),touch=new Map([[a.id,'ghost']]);
 assert.equal(applyPhraseDraft(p,d,new Set(),touch),p);
 assert.equal(createPhraseDraft(p,p.tracks[0].id,new Set([a.id,notes(p)[2].id]),'open',true).suggestions.length,0);
 for(const i of [0,1])for(const extra of [{autoHold:true},{protected:true},{entryVelocity:'authored'},{entryDuration:'authored'},{notation:{articulation:'staccato'}},{fingering:{string:1},autoKept:undefined},{velocity:87},{id:'replacement'}]){
  const z=edit(p,i,extra);
  assert.equal(applyPhraseDraft(z,d,ids,touch),z);
  assert.equal(applyPhraseDraft(z,retainPhraseDraft(d,z),ids,touch),z);
 }
 const z=edit(p,2,{start:600});
 assert.equal(applyPhraseDraft(z,d,ids,touch),z);
 assert.equal(applyPhraseDraft({...p,ensemble:{enabled:false}},d,ids,touch).tracks[0],p.tracks[0]);
});
test('Quick runs require a neighbouring sixteenth and a 65–180 ms clock interval',()=>{
 const p=quick([33,35,38]);
 assert.equal(run(quick([33,35])).suggestions.length,0);
 assert.equal(run({...p,bpm:80}).suggestions.length,0);
 assert.equal(run({...p,bpm:240}).suggestions.length,0);
 assert.equal(run({...p,bpm:125}).suggestions.length,2);
 assert.equal(run({...p,bpm:125,tempoChanges:[{tick:120,bpm:40}]}).suggestions.length,0);
 assert.equal(preview(p).suggestions.length,0);
});
test('A quick mute retains only a valid original click for nearby automatic gestures',()=>{
 const p=quick(),a=notes(p)[0],ids=new Set([a.id]);
 const q=applyPhraseDraft(p,run(p),ids,new Map([[a.id,'ghost']]));
 const reload=x=>parseProject(JSON.stringify(x));
 assert.equal(notes(reload(q))[0].autoKept?.quickMute,true);
 assert.equal(notes(reload(q))[0].autoKept?.slapGate,120);
 for(const change of [{quickMute:undefined},{quickMute:'true'},{slapGate:0},{slapGate:190},{slapGate:120.5}]){
   const bad=structuredClone(q);Object.assign(notes(bad)[0].autoKept,change);
   assert.equal(notes(reload(bad))[0].autoKept,undefined);
   assert.equal(notes(reload(bad))[0].articulation,'dead');
 }
});

const {finishDraft}=load('core/ring-preview');
function linked(){
 const p=project(),t=p.tracks[0];
 t.notes=[33,35,28,30,39].map((key,i)=>{
   const n={...editorNote(key,240*i,i%2===0&&i!==4?240:120),articulation:i%2?'hammer':'slap',
     fingering:{string:[2,2,3,3,1][i]}};
   return {...n,autoKept:{...keptGesture(n,false),slapGate:120}};
 });
 return p;
}
const endings=(p,length='full',items=notes(p))=>finishDraft(p,p.tracks[0].id,new Set(items.map(n=>n.id)),length);
test('Finish links is a separate preview. It changes only chosen releases and keeps the original event clock after reload',()=>{
 const p=linked(),ns=notes(p),text=JSON.stringify(p);
 const d=endings(p);
 assert.deepEqual(d.suggestions.map(x=>x.id),[ns[1].id,ns[3].id]);
 assert.deepEqual(run(p).suggestions,[]);
 assert.equal(apply(p,d,[]),p);
 assert.equal(ends(p,'threeQuarters'),180);
 assert.equal(ends(p,'breath'),218);
 assert.equal(ends(p,'full'),240);
 function ends(p,length){return notes(apply(p,endings(p,length)))[1].duration}
 for(const set of [[ns[1]],[ns[3]],[ns[1],ns[3]]]){
  const q=apply(p,d,set);
  assert.deepEqual(facts(q),facts(p));
  assert.deepEqual(buildPlan(parseProject(JSON.stringify(q))).events,buildPlan(q).events);
  assert.equal(ends(q,'full'),240);
  for(const [i,n] of ns.entries())if(set.includes(n)){
    assert.equal(notes(q)[i].duration,240);
    assert.equal(notes(q)[i].autoKept.heldLink,true);
    assert.equal(notes(q)[i].autoKept.slapGate,120);
  }else assert.equal(notes(q)[i],n);
 }
 assert.equal(JSON.stringify(p),text);
});
test('Finish links protects every endpoint, manual touches, staleness and unsupported routing',()=>{
 const p=linked(),d=endings(p),ns=notes(p),target=ns[1];
 const eligible=q=>endings(q).suggestions.some(s=>s.id===target.id);
 for(const i of [0,1,2]){
   assert(!endings(p,'full',ns.filter((_,k)=>k!==i)).suggestions.some(s=>s.id===target.id));
   for(const extra of [{protected:true},{entryDuration:'authored'},{entryVelocity:'authored'},
     {autoHold:true},{velocity:95},{actions:{}},{contour:{}},{excitation:{}},{fingerprint:{}},{noteColour:{}},
     {notation:{}},{autoKept:undefined},{fingering:{string:1}}]){
     const q=edit(p,i,extra);
     assert(!eligible(q));
     assert.equal(apply(q,d,[target]),q);
     const r=retainPhraseDraft(d,q);
     assert.deepEqual(r.suggestions,[]);
     assert.equal(apply(q,r),q);
     assert.equal(apply(p,retainPhraseDraft(r,p)),p);
   }
 }
 for(const change of [{sections:[]},{variation:{}},{autoPerformance:undefined}]){
    const q=structuredClone(p);Object.assign(q.tracks[0],change);assert.equal(endings(q).suggestions.length,0);
 }
 const multi=structuredClone(p);multi.tracks[0].sound.repetition.voices=2;
 assert(!eligible(multi));
 const q=edit(p,2,{id:'substitute'});
 assert.equal(apply(q,d),q);
 assert.equal(apply(retime(131),d,[target]).tracks[0].notes[1],target);
 function retime(bpm){return {...p,bpm}}
 for(const bpm of [75,250])assert(!eligible(retime(bpm)));
 const mapped={...p,tempoChanges:[{tick:360,bpm:170}]};
 assert.equal(notes(apply(mapped,endings(mapped,'breath')))[1].duration,213);
});
test('A malformed held-link record never changes the playback clock on import',()=>{
 const p=linked(),q=apply(p,endings(p));
 const {unchangedGesture}=load('core/kept-gesture');
 for(const m of [{protected:true},{autoHold:true},{entryDuration:'authored'},{entryVelocity:'authored'}]){
  const edited=edit(q,1,m);
  assert(!unchangedGesture(notes(edited)[1]));
  assert.equal(notes(parseProject(JSON.stringify(edited)))[1].autoKept,undefined);
 }
 for(const patch of [{slapGate:undefined},{slapGate:120.5},{slapGate:240},{heldLink:1},
    {heldLink:false},{quickMute:true},{pinned:true}]){
   const f=structuredClone(q);Object.assign(notes(f)[1].autoKept,patch);
   assert.equal(notes(parseProject(JSON.stringify(f)))[1].autoKept,undefined);
 }
});
