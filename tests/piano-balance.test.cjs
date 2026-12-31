const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {createProject,editorNote,parseProject,rememberEntryEdits,songTicks}=load('core/project');
const {buildPlan}=load('audio/plan');
const {pianoRun,checkPiano}=load('audio/piano-balance');
const {TempoMap}=load('core/tempo');
const {adjustNotes}=load('core/composition');
const {normalSoundFont}=load('audio/soundfont-comparison');
const signal=()=>new AbortController().signal;
const digest='a'.repeat(64);

function example(keys=[45,50,53,57,53,50,45,48,53,55]){
 const p=createProject(),t=p.tracks[0];
 t.notes=keys.map((key,i)=>({...editorNote(key,Math.min(7,i)*480,240),id:'note-'+i}));
 const ask=(style='phrase')=>{
   const planned=adjustNotes(t.notes,new Set(t.notes.map(n=>n.id)),t.instrument,
    {kind:'humanize',style,velocity:7,timingMs:8,keepChords:style==='phrase',preserveDynamics:true},new TempoMap(p),songTicks(p));
   return pianoRun(p,t,t.notes,planned.notes);
 };
 return {p,t,ask};
}
// Canonical stereo PCM. This test double varies one register and leaves a
// known trim response. The separate browser check uses a real SoundFont.
function bank(peak=57,policy='quiet'){
 const device={voiceContext:{sampleRate:24000},generalDigest:digest,profileBanks:[{id:'generaluser',data:new Blob()}],calls:[],
   async renderProbe(p,_,seconds,seek=0){
     const track=p.tracks[0],neutral=track.id==='piano-probe',calibrated=track.notes.some(n=>n.pianoBalance);
     device.calls.push(neutral?'neutral':calibrated?'candidate':'planned');
     const rate=24000,count=Math.round(seconds*rate),buffer=new ArrayBuffer(count*4+44),view=new DataView(buffer);
     view.setUint16(20,1,true);view.setUint16(22,2,true);view.setUint32(24,rate,true);
     view.setUint16(34,16,true);view.setUint32(40,count*4,true);
     for(const n of track.notes) {
       const offset=Math.round((new TempoMap(p).secondsAt(n.start)-seek+.006)*rate);
       const level=typeof policy==='function'?policy(n,neutral):n.key!==peak?0:policy==='loud'?2:policy==='neutralOnly'&&neutral?0:-2.2;
       const change=policy==='noResponse'?0:n.pianoBalance?.sampleAttack??0;
       const value=Math.round(2000*10**((level+change)/20));
       for(let i=Math.max(0,offset);i<Math.min(count,offset+rate*.2);i++){
          view.setInt16(44+4*i,value,true);view.setInt16(46+4*i,value,true);
       }
     }
     return new Blob([buffer]);
   }};
 return device;
}

test('Piano balance checks the actual planned opposition, then uses the active preset and verifies its candidate',async()=>{
 const {ask}=example();
 for(const style of ['phrase','arpeggio']){
   const q=ask(style);assert.equal(q.peak,3);assert.equal(q.run.length,7);
   const sound=bank();
   const r=await checkPiano(q,sound,signal());
   assert.deepEqual(sound.calls,['planned','neutral','candidate']);
   assert.equal(r.key,57);assert(r.before< -2&&Math.abs(r.after)<.2&&r.current());
   assert.equal(r.pair.takes.length,2);
   assert.equal(Math.max(...r.pair.gains),1);
   assert.equal(r.notes.filter(n=>n.pianoBalance).length,7);
   for(const [i,n]of r.notes.entries()){
     const {pianoBalance,...base}=n;
     assert.deepEqual(base,q.track.notes[i]);
     if(i<7)assert([pianoBalance.sampleAttack,pianoBalance.sampleSustain].every(x=>Math.abs(x)<=2));
     else assert.equal(n,q.track.notes[i]);
   }
   await checkPiano(q,sound,signal());
   assert.deepEqual(sound.calls.slice(3),['planned','candidate']);
   sound.profileBanks[0].data=new Blob();
   assert(!r.current());
   await checkPiano(q,sound,signal());
   assert.deepEqual(sound.calls.slice(-3),['planned','neutral','candidate']);
 }
});

test('A balanced piano, unexplained dip or failed candidate earns no correction',async()=>{
 for(const [policy,n] of [['loud',1],['neutralOnly',2],['noResponse',3]]){
   const b=bank(57,policy),{ask}=example();
   const r=await checkPiano(ask(),b,signal());
   assert.equal(b.calls.length,n);assert(!r.notes&&!r.pair);assert(r.current());
 }
});

test('Piano balance cannot correct locks, authored dynamics, detached or overlapping entries, multiple peaks, chords or splits',()=>{
 for(const change of [{entryVelocity:'authored'},{velocity:78},{velocity:115},{duration:54},{duration:480},
   {duration:485},{autoKept:{}},{protected:true},{autoHold:true},{actions:{}},{fingering:{string:1}},
   {noteColour:{}},{articulation:'normal'},{notation:{voice:1}},{contour:{sampleAttack:1}},
   {fingerprint:{}},{excitation:{}},{pianoBalance:{}}]){
  const {t,ask}=example();Object.assign(t.notes[2],change);assert.equal(ask(),undefined,JSON.stringify(change));
 }
 for(const change of [{variation:{mode:'velocity'}},{variation:{mode:'roundRobin'}},{sections:[]},{enhancement:{enabled:true}},
    {contour:{sampleSustain:1}},{automation:[{tick:120}]},{feel:{}},{gestureTones:{}}]){
  const {t,ask}=example();Object.assign(t,change);assert.equal(ask(),undefined,JSON.stringify(change));
 }
 const {t,ask}=example();t.sound.repetition.voices=2;assert.equal(ask(),undefined);
 assert.equal(example([44,50,45,55,47]).ask(),undefined);
 assert.equal(example([42,45,52,55,58]).ask(),undefined);
 const second=example();second.t.notes[1].start=0;assert.equal(second.ask(),undefined);
 const held=example(),planned=held.ask().track.notes;
 held.t.notes[0].duration=1500;
 assert.equal(pianoRun(held.p,held.t,held.t.notes.slice(2),planned),undefined);
 assert.equal(pianoRun(held.p,held.t,held.t.notes,planned.map(n=>({...n,id:'duplicate'}))),undefined);
});

test('Piano trim binding survives reload and stays dormant on another preset, a changed note or dry monitoring',async()=>{
 const {p,t,ask}=example();
 const r=await checkPiano(ask(),bank(),signal());
 const score={...p,tracks:[rememberEntryEdits(t,{...t,notes:r.notes})]};
 const load=()=>parseProject(JSON.stringify(score));
 const events=(p,d=digest)=>buildPlan(p,false,d).events;
 assert.deepEqual(events(load()),events(score));
 const clips=events(load()).filter(e=>e.touch?.contour?.sampleAttack);
 assert.equal(clips.length,7);
 const normal=normalSoundFont(buildPlan(score,false,digest));
 assert(!normal.events.some(e=>e.touch?.contour));
 const has=(p,d)=>events(p,d).some(e=>e.key===57&&e.touch?.contour?.sampleAttack);
 assert(!has(load(),'b'.repeat(64)));
 for(const edit of [t=>t.instrument.program++,t=>t.instrument.bankId=digest,
     t=>t.notes[3].velocity--,t=>t.notes[3].start++,t=>t.notes[3].duration--,
     t=>t.notes[3].pianoBalance.sampleAttack=3,t=>t.notes[3].protected=true,
     t=>t.instrument.bankLSB++,t=>t.sound.pitch=1,t=>t.notes[3].contour={air:1}]){
   const next=load();edit(next.tracks[0]);assert(!has(next));
 }
 const changed=load();changed.tracks[0].notes[3].pianoBalance.sampleSustain=2.1;
 assert(!parseProject(JSON.stringify(changed)).tracks[0].notes[3].pianoBalance);
});

test('Piano requests abort and check active device, immutable bank and source snapshot on completion',async()=>{
 const {ask}=example(),q=ask(),b=bank(),controller=new AbortController();
 controller.abort();
 await assert.rejects(checkPiano(q,b,controller.signal));assert.equal(b.calls.length,0);
 const task=checkPiano(q,b,signal());q.track.notes[0].velocity++;
 await assert.rejects(task,/instrument or plan/);
 const task2=checkPiano(ask(),b,signal());b.generalDigest='b'.repeat(64);
 await assert.rejects(task2,/instrument or plan/);
 const task3=checkPiano(ask(),b,signal());b.voiceContext={sampleRate:24000};
 await assert.rejects(task3,/instrument or plan/);
});

test('Optional mirrored steps must recur, survive the neutral test and preserve the peak and outer steps',async()=>{
 const run=example().ask();
 const levels=(n,neutral)=>n.key===57?1.5:n.key===53?-1:n.key===50?0:-2;
 const sound=bank(57,levels);
 assert.equal((await checkPiano(run,sound,signal())).notes,undefined);
 assert.deepEqual(sound.calls,['planned']);
 const check=d=>checkPiano(run,d,signal(),()=>{},true);
 const r=await check(sound);
 assert(r.notes&&r.after>.5);
 assert.equal(r.steps.outer,50);assert.equal(r.steps.inner,53);
 assert(r.steps.gain>0&&r.steps.gain<=.8);
 assert(r.steps.before.every(x=>x<=-.5)&&r.steps.after.every(x=>x>=0&&x<=1));
 assert.equal(r.notes[run.peak],run.run[run.peak]);
 assert.equal(r.notes.filter(n=>n.pianoBalance).length,4);
 assert.deepEqual(r.notes.map(n=>n.velocity),run.track.notes.map(n=>n.velocity));
 for(const adverse of [
   (n,dry)=>n.id==='note-4'?0:levels(n,dry),
   (n,dry)=>dry?0:levels(n,dry),
   (n,dry)=>n.key===45?-.2:levels(n,dry),
   (n,dry)=>n.key===53&&n.pianoBalance?3:levels(n,dry)
 ]){
   assert.equal((await check(bank(57,adverse))).notes,undefined);
 }
});
