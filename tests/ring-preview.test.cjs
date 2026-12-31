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

const turns=(p,ns=notes(p))=>createPhraseDraft(p,p.tracks[0].id,new Set(ns.map(n=>n.id)),'return');
function turnLine(keys=[38,42,38,43],strings=[1,1,1,1]){
 const p=project();
 p.tracks[0].notes=keys.map((key,i)=>{
   const articulation=['slap','hammer','slap',key<keys[i-1]?'pull':'hammer'][i%4];
   const n={...editorNote(key,960+i*240,240),articulation,fingering:{string:strings[i]}};
   return {...n,autoKept:{...keptGesture(n,false),slapGate:120,...(i%2&&{heldLink:true})}};
 });
 return p;
}
test('Linked turns moves one attack without changing the next connection, score or automatically playing projects',()=>{
 const {previewAttacks,sampled,sameAttack,sameOnset}=load('core/preview-attacks');
 const {returnLoops}=load('core/return-links');
 for(const [keys,strings]of [[[38,42,38,43],[1,1,1,1]],[[33,35,33,36],[2,2,2,2]]]){
  const p=turnLine(keys,strings),before=JSON.stringify(p),[a,b,c,d]=notes(p),dr=turns(p);
  assert.deepEqual(dr.suggestions.map(x=>x.id),[c.id]);
  assert.equal(applyPhraseDraft(p,dr),p);assert.equal(apply(p,dr,[a,b,d]),p);
  const q=apply(p,dr,[c]);
  assert.deepEqual(notes(q).map(n=>n.articulation),['slap','slap','pull','hammer']);
  assert(!notes(q)[1].autoKept.heldLink);assert(notes(q)[2].autoKept.heldLink);
  const left=previewAttacks(p,p.tracks[0]),right=previewAttacks(q,q.tracks[0]);
  for(const n of notes(p)){
   const x=left.get(n.id)[0],y=right.get(n.id)[0];
   assert(sameOnset(x,y));assert.equal(x.note.duration,y.note.duration);
   if(n===a||n===d)assert(sameAttack(x,y));
   else assert.notEqual(sampled(x.event),sampled(y.event));
  }
  assert.equal(right.get(d.id)[0].from.id,c.id);
  assert.equal(right.get(c.id)[0].from.id,b.id);
  const sel=new Set([c.id]),[loop]=returnLoops(dr,sel,0,48000,96000);
  assert(loop.from<left.get(a.id)[0].event.time*48000);
  assert(loop.to>left.get(d.id)[0].event.time*48000);
  assert.deepEqual(returnLoops(dr,sel,.5,48000,96000),[]);
  assert.deepEqual(returnLoops(dr,sel,0,48000,25000),[]);
  assert.equal(turns(q).suggestions.length,0);
  assert.deepEqual(buildPlan(parseProject(JSON.stringify(q))).events,buildPlan(q).events);
  assert.equal(JSON.stringify(p),before);
 }
});
test('Linked turns declines a broken outgoing link, another rhythm, overlap and partial or stale approvals',()=>{
 const p=turnLine(),dr=turns(p),c=notes(p)[2];
 const risk=turns(turnLine([38,42,38,33],[1,1,2,2]));
 assert.equal(risk.blocked.length,1);assert(!risk.suggestions.length);
 for(let i=0;i<4;i++){
   assert(!turns(p,notes(p).filter((_,j)=>i!==j)).suggestions.length);
   for(const patch of [{protected:true},{autoHold:true},{entryDuration:'authored'},{entryVelocity:'authored'},
     {duration:241},{velocity:99},{autoKept:undefined},{fingering:{string:3}},{actions:{mute:'dead'}},{contour:{}},
     {autoKept:{...notes(p)[i].autoKept,pinned:true}},{notation:{voice:2}}]){
     const q=edit(p,i,patch);
     assert(!turns(q).suggestions.length);assert(!retainPhraseDraft(dr,q).suggestions.length);
     assert.equal(apply(q,dr,[c]),q);
   }
 }
 const other=edit(p,2,{duration:480});other.tracks[0].notes[2].autoKept.duration=480;
 assert.equal(turns(other).suggestions.length,0);
 const moved=structuredClone(dr);moved.suggestions[0].sourceId=c.id;
 assert.equal(apply(p,moved,[c]),p);
 assert.equal(turns({...p,ensemble:{enabled:true}}).suggestions.length,0);
});
test('The linked turn cue measures matched stereo power and declines incomplete, tiny or unstable changes',()=>{
 const {followingAttack}=load('audio/link-endings');
 const clip=(v,r=v)=>({rate:48000,left:new Float32Array(48000).fill(v),right:new Float32Array(48000).fill(r)});
 const query=(a,b,g=[1,1],at=.25,end=.31)=>followingAttack([a,b],g,at,end);
 const first=clip(.2),second=clip(.1),both=[1,1];
 assert(Math.abs(query(first,second)+6.0206)<.0001);
 assert(Math.abs(query(first,clip(.2,0))+3.0103)<.0001);
 assert.equal(query(first,second,[.5,1]),undefined);
 assert.equal(query(first,clip(.19)),undefined);
 assert.equal(query(first,clip(0)),undefined);
 assert.equal(query(first,second,both,.3,.31),undefined);
 assert.equal(query(first,second,both,.96,1.1),undefined);
 assert.equal(query(first,second,[0,1]),undefined);
 const transient=clip(.2);
 transient.left.fill(1,Math.round(.255*48000),Math.round(.256*48000));
 assert.equal(query(first,transient),undefined);
});

test('Supported restores half a measured loss only on the next hammer, then expires on edits',()=>{
 const {supportTurn,turnReference}=load('core/return-links');
 const p=turnLine(),all=new Set(notes(p).map(n=>n.id)),t=p.tracks[0],digest='a'.repeat(64);
 const d=turns(p),selected=new Set([notes(p)[2].id]),r=applyPhraseDraft(p,d,selected);
 const ask=loss=>supportTurn(p,d,selected,loss,digest);
 for(const loss of [-6,0,2.999,NaN,Infinity])assert.equal(ask(loss),undefined);
 assert.equal(ask(3).db,1.5);assert.equal(ask(5.08).db,2.5);
 assert.equal(ask(5.76).db,2.9);assert.equal(ask(12).db,3);
 assert(!supportTurn(p,d,all,6,digest));
 assert(!supportTurn({...p,bpm:140},d,selected,6,digest));
 assert(!supportTurn(p,d,selected,6,''));
 const events=(q,hash=digest)=>buildPlan(q,false,hash).events;
 const {score}=ask(5.76),saved=parseProject(JSON.stringify(score));
 const ref=turnReference(saved,t.id,all);
 assert.deepEqual(events(saved),events(score));
 assert.deepEqual(events(ref),events(p));
 assert.equal(notes(score)[3].contour,undefined);
 const model=(q,hash)=>events(q,hash).filter(e=>e.on&&e.velocity).map(e=>e.touch?.contour?.modelAttack);
 assert.deepEqual(model(score),[undefined,undefined,undefined,2.9]);
 assert.deepEqual(events(saved,'b'.repeat(64)),events(r));
 for(const mutate of [q=>q.bpm=140,q=>q.tempoChanges=[{tick:120,bpm:121}],q=>q.seed++,
   q=>q.tracks[0].instrument.program=37,q=>q.tracks[0].sound.volume--,
   q=>notes(q)[0].velocity=90,q=>notes(q)[3].protected=true,q=>notes(q)[3].autoHold=true,
   q=>notes(q)[3].autoKept.turnSupport.db=5,q=>notes(q)[3].autoKept.turnSupport.context='stale']){
    const q=structuredClone(saved);mutate(q);
    assert(!model(q).includes(2.9));assert(!model(q).includes(5));
 }
 const own=edit(saved,3,{contour:{modelAttack:-1}});
 assert.equal(model(own)[3],-1);assert.equal(turnReference(own,t.id,all),own);
 const fast={...saved,bpm:140},recheck=turnReference(fast,t.id,all);
 const update=supportTurn(recheck,turns(recheck),selected,3.8,digest);
 assert.equal(model(update.score)[3],1.9);
 const short={...p,bpm:200};
 assert(!supportTurn(short,turns(short),selected,7,digest));
});
test('Third turn take requires reliable recovery, no overshoot, no fade dip and no changed successor',()=>{
 const {supportImproves}=load('audio/link-endings');
 for(const rate of [44100,48000,96000]){
  const clip=value=>({rate,left:new Float32Array(rate).fill(value),right:new Float32Array(rate).fill(value)});
  const finish=clip(.2),plain=clip(.1),trial=clip(.1);
  const set=(a,b,value)=>{
   for(const pcm of [trial.left,trial.right])pcm.fill(value,Math.round(a*rate),Math.round(b*rate));
  };
  const pass=(next=.4)=>supportImproves([finish,plain,trial],[1,1,1],.2,next,3);
  assert(!pass());
  set(.2,.25,.14);assert(pass());assert(pass(Infinity));
  assert(!pass(.27));assert(!pass(.98));assert(!pass(NaN));
  set(.2,.25,.21);assert(!pass());
  set(.2,.25,.14);set(.26,.27,.09);assert(!pass());
  set(.26,.27,.1);set(.4,.45,.103);assert(!pass());assert(pass(Infinity));
  set(.4,.45,.1);assert(pass());
  for(const x of [finish,plain,trial])for(const ch of [x.left,x.right])for(let i=0;i<ch.length;i++)ch[i]*=.01;
  assert(!pass());
 }
});
