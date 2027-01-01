const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,makeTrack,makeNote,createProject,PPQ,parseProject,duplicateTrack,rememberEntryEdits}=load('core/project');
const {naturalOptions,reconstructScore}=load('core/reconstruct-score');
const {approveReconstruction,applicable,bakeReconstruction,withoutReconstruction}=load('core/reconstruction');
const {newPart,withInterpretation}=load('core/intelligence');
const {setDecisions}=load('core/phrase-performance');
const {buildPlan,attackVelocity}=load('audio/plan');
const {bareProject}=load('audio/soundfont-comparison');
const {ContourVoice,ContourBlock}=load('audio/contour-voice');
const {parseMidi}=load('core/import/midi');
const {exportMidi}=load('export/midi');
const phrase=()=>{
 const t=newPart(makeTrack(gm(0,'Grand Piano')));
 t.notes=[60,62,64,67,64,62,60].map((k,i)=>({...makeNote(k,i*PPQ,PPQ/2,126),entryVelocity:'authored',entryDuration:'authored'}));
 return {...createProject(),bpm:120,bars:4,tracks:[t]};
};
const approve=(p,scope,opts={})=>approveReconstruction(p,reconstructScore(p,{...naturalOptions,...opts}),scope);
const first=p=>p.tracks[0], saved=p=>parseProject(JSON.stringify(p));
const events=p=>buildPlan(p).events.filter(e=>!e.control);
const hear=p=>events(p).filter(e=>e.on).map(attackVelocity);
const written=Array(7).fill(126);
const take=(p,...indices)=>new Map([[first(p).id,new Set(indices.map(i=>first(p).notes[i].id))]]);
test('Review is deterministic, nondestructive and survives the project reader, Bare bypass and Restore',()=>{
 const p=phrase(),snapshot=JSON.stringify(p),q=approve(p),v=hear(q);
 assert.equal(JSON.stringify(p),snapshot);
 assert.deepEqual(first(q).notes,first(p).notes);
 assert.deepEqual(hear(p),written);assert.ok(v.every(n=>n<120));
 assert.deepEqual(hear(saved(q)),v);
 assert.deepEqual(hear(approve(q)),v);
 assert.deepEqual(hear(withoutReconstruction(q)),written);
 assert.deepEqual(hear(bareProject(q)),written);
 assert.deepEqual(events(p).map(e=>[e.on,e.key,e.time]),events(q).map(e=>[e.on,e.key,e.time]));
});
test('MIDI exports written attacks by default and supports an explicit performance bake',()=>{
 const q=approve(phrase());
 const velocities=b=>parseMidi(exportMidi(q,false,b)).parts.flatMap(t=>t.notes.map(n=>n.velocity));
 assert.deepEqual(velocities(false),written);assert.deepEqual(velocities(true),hear(q));
});
test('Scopes isolate intersections of track and note identity, including an empty scope',()=>{
 const p=phrase(),t=first(p);p.tracks.push({...t,id:'other'});
 const q=approve(p,take(p,1,6));
 assert.deepEqual(first(q).reconstruction.notes.map(d=>d.id),[t.notes[1].id,t.notes[6].id]);
 assert.equal(q.tracks[1],p.tracks[1]);assert.equal(first(approve(p,new Map())),t);
 const restored=withoutReconstruction(q,take(p,1));
 assert.equal(first(restored).reconstruction.notes[0].id,t.notes[6].id);
});
test('Reevaluating just one note in Original keeps paused neighbors until explicitly resumed',()=>{
 const q=approve(phrase()),v=hear(q);
 q.tracks=[withInterpretation(first(q),'original')];assert.deepEqual(hear(q),written);
 const partial=saved(approve(q,take(q,3)));
 assert.deepEqual(hear(partial),written.map((x,i)=>i===3?v[i]:x));
 partial.tracks=[withInterpretation(first(partial),'natural')];
 assert.deepEqual(hear(partial),v);
});
test('Keep does not delete approved decisions. As written and Follow phrase clear just their scope',()=>{
 const q=approve(phrase()),n=first(q).notes[2],ids=new Set([n.id]),v=hear(q);
 q.tracks=[setDecisions(q,first(q),ids,'keep')];assert.deepEqual(hear(q),v);
 q.tracks=[setDecisions(q,first(q),ids,'written')];assert.equal(hear(q)[2],126);
 assert.equal(first(approve(q)).reconstruction.notes.length,6);
 q.tracks=[setDecisions(q,first(q),ids,'auto')];assert.equal(hear(q)[2],126);
 assert.deepEqual(hear(approve(q)),v);
});
test('Scoped bake changes only selected notes and preserves unrelated approvals and identities',()=>{
 const q=approve(phrase()),b=bakeReconstruction(q,take(q,0,1)),a=first(q),v=hear(q);
 assert.deepEqual(hear(saved(b)),v);
 assert.deepEqual(first(b).notes.map(n=>n.velocity),v.map((x,i)=>i<2?x:126));
 for(const field of ['key','start','duration','id','entryVelocity','entryDuration'])
   assert.deepEqual(first(b).notes.map(n=>n[field]),a.notes.map(n=>n[field]));
 assert.equal(first(b).reconstruction.notes.length,5);
});
test('Fresh edits, manual articulations, protected notes and conflicting players win at render',()=>{
 const q=approve(phrase()),t=first(q),v=hear(q);
 t.notes[0].velocity=53;t.notes[1].protected=true;t.notes[2].articulation='normal';
 assert.deepEqual(hear(q),[53,126,126,...v.slice(3)]);
 assert.equal(first(saved(q)).reconstruction.notes.length,6);
 assert.equal(applicable({...t,variation:{}},q),undefined);
 assert.equal(applicable({...t,autoPerformance:{enabled:true}},q),undefined);
 assert.equal(applicable(t,{...q,ensemble:{enabled:true}}),undefined);
 assert.equal(applicable({...t,instrument:gm(40,'Violin')},q),undefined);
});
test('Duplicate remaps approvals, a repeated placement reuses them without extra attacks or open gates',()=>{
 const q=approve(phrase()),v=hear(q),t=duplicateTrack(first(q));
 assert.notEqual(t.notes[0].id,first(q).notes[0].id);
 assert.equal(t.reconstruction.notes[0].id,t.notes[0].id);
 t.sections=[0,1].map(i=>({id:'s'+i,name:'Copy',sourceStart:0,start:i*8*PPQ,duration:8*PPQ}));
 q.tracks=[t];assert.deepEqual(hear(saved(q)),[...v,...v]);assert.equal(events(q).filter(e=>!e.on).length,14);
});
test('Malformed or stale saved overlays cannot replace score data',()=>{
 const q=approve(phrase()),t=first(q);t.reconstruction.notes=[null,{...t.reconstruction.notes[0],velocity:999,delay:-3000,base:[0,0,1,7]}];
 assert.deepEqual(hear(saved(q)),written);assert.equal(first(saved(q)).reconstruction,undefined);
});
test('Sustained sample and model share a bounded nonboosting swell, including uneven render blocks',()=>{
 for(const layer of ['sample','model']){
   const voice=()=>new ContourVoice(8000,60,{phraseDepth:2.5,phraseSeconds:1},undefined,82,undefined,layer);
   const one=voice(),blocks=voice(),flat=new ContourVoice(8000,60,{},undefined,82,undefined,layer);
   const block=new ContourBlock(),curve=[];
   for(let i=0;i<80;i++){
     block.data.fill(1);const size=i%2?127:83;blocks.processBlock(block,size);
     for(let j=0;j<size;j++){
       const sample=one.process(1);assert.equal(block.data[j],sample);assert.equal(flat.process(1),1);
       assert(sample<=1&&sample>.7);curve.push(sample);
     }
   }
   assert(curve[4400]>.9999);assert(curve[0]<curve[8000]&&curve[8000]<curve[4400]);
 }
});
test('A later manual edit back to the same value does not resurrect a stale approval',()=>{
 const t=first(approve(phrase()));
 const edit=(prev,velocity)=>rememberEntryEdits(prev,{...prev,notes:prev.notes.map((n,i)=>i?n:{...n,velocity})});
 const next=edit(edit(t,78),126);
 assert(!next.reconstruction.notes.some(d=>d.id===t.notes[0].id));
 assert.equal(t.reconstruction.notes.length,7);
});
