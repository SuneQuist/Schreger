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
