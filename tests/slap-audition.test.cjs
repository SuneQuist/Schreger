const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,createProject,editorNote,makeNote,parseProject,rememberVelocityEdits,makeTrack}=load('core/project');
const {phraseWindows,slapSource,renderSlapPair}=load('audio/slap-audition');
const {applySlapPreview,createSlapPreview}=load('core/slap-preview');

function sample(){
 const song=createProject(),t=makeTrack(gm(36,'Slap Bass 1'));
 t.notes=[editorNote(35,0,120),editorNote(36,240,120),editorNote(40,480,120)];
 song.tracks.unshift(t);
 song.tracks[1].notes=[makeNote(66,10,960)];
 const draft=createSlapPreview(song,t.id,new Set(t.notes.map(n=>n.id)),'thumb');
 return {song,t,approved:applySlapPreview(song,draft)};
}
function wave(n,frames=8){
 const buf=new ArrayBuffer(44+frames*4),d=new DataView(buf);
 for(const [i,v] of [[20,1],[22,2],[34,16]])d.setUint16(i,v,true);
 d.setUint32(24,48000,true);d.setUint32(40,frames*4,true);
 for(let i=0;i<frames*2;i++)d.setInt16(44+2*i,i%2?n:-n,true);
 return new Blob([buf]);
}
test('editor entry is distinct from written velocity 100, including a trip through 99 and back',()=>{
 const {song,t}=sample(),update=(t,v)=>rememberVelocityEdits(t,{...t,notes:t.notes.map((n,i)=>i?n:{...n,velocity:v})});
 assert.equal(t.notes[0].entryVelocity,'default');
 const restored=update(update(t,99),100);
 assert.equal(restored.notes[0].entryVelocity,'authored');
 assert.equal(restored.notes[1],t.notes[1]);
 assert.equal(rememberVelocityEdits(t,t),t);
 const notes=parseProject(JSON.stringify({...song,tracks:[restored]})).tracks[0].notes;
 assert.equal(notes[0].velocity,100);
 assert.deepEqual(notes.map(n=>n.entryVelocity),['authored','default','default']);
 assert.equal(parseProject(JSON.stringify(song)).tracks[1].notes[0].entryVelocity,undefined);
});
test('source audition preserves automation, preset, IDs, seed and FX, isolating the current track only',()=>{
 const {song,t}=sample();t.solo=false;t.muted=true;song.tracks[1].solo=true;t.sections=[];
 t.automation=[{parameter:'volume',tick:0,value:80}];
 const before=structuredClone(song),part=slapSource(song,t.id);
 assert.deepEqual(song,before);
 assert.equal(part.tracks[0].sections,undefined);
 assert.ok(part.tracks[1].muted&&!part.tracks[0].muted);
 for(const k of ['notes','instrument','sound','automation','mixEffects'])assert.equal(part.tracks[0][k],t[k]);
 assert.equal(part.seed,song.seed);assert.equal(part.masterVolume,song.masterVolume);
 assert.throws(()=>slapSource(song,'missing'));
});
test('long selections have bounded overlapping windows and keep original musical time',()=>{
 const {song,t}=sample();song.bars=32;t.notes[2].start=40000;
 const w=phraseWindows(song,t.id,t.notes.map(n=>n.id));
 assert.equal(w[0].seek,0);assert(w.length>1);
 assert(w.every((x,i)=>x.seconds<=12&&x.seconds>0&&(!i||w[i-1].seek+w[i-1].seconds>x.seek)));
 assert.deepEqual(phraseWindows(song,t.id,[]),[]);
 assert(phraseWindows(song,t.id,[t.notes[2].id])[0].seek>18);
});
test('slap A/B uses the same window and actual proposed score, matches stereo levels without boosts',async()=>{
 const {song,t,approved}=sample();const logs=[];
 const pair=await renderSlapPair(song,approved,t.id,{seek:0,seconds:1},async(p,signal,d,s)=>{
   logs.push([p.tracks[0].notes,d,s]);signal.throwIfAborted();return wave(logs.length===1?150:300);
 },new AbortController().signal);
 assert.deepEqual(logs,[[t.notes,1,0],[approved.tracks[0].notes,1,0]]);
 assert.deepEqual(pair.gains,[1,.5]);assert(!pair.identical);
 assert.equal(pair.gains[0]*pair.takes[0].rms,pair.gains[1]*pair.takes[1].rms);
});
test('cancel after original avoids the second render, silence and mismatched frames never play',async()=>{
 const {song,t,approved}=sample();const stop=new AbortController();let calls=0;
 const run=(render,s=new AbortController().signal)=>renderSlapPair(song,approved,t.id,{seek:0,seconds:1},render,s);
 await assert.rejects(run(async()=>{calls++;stop.abort();return wave(30)},stop.signal),{name:'AbortError'});
 assert.equal(calls,1);
 await assert.rejects(run(async()=>wave(0)),/silent/);
 await assert.rejects(run(async()=>wave(1,++calls)),/device/);
});
const {changeWindow,slapComparisons}=load('audio/slap-audition');
const {startComparison}=load('audio/phrase-comparison');
function player(){
 const calls=[];
 const device={voiceContext:{sampleRate:48000},profileBanks:[{id:'bank',data:new Blob()}],generalDigest:'old',
   async renderProbe(project,signal,seconds,seek){signal.throwIfAborted();calls.push([project,seconds,seek]);return wave(calls.length*20)}};
 return {device,calls};
}
test('a dialog retains only one decoded pair and reuses the unchanged side across three takes',async()=>{
 const {song,t,approved}=sample(),{device,calls}=player(),cache=slapComparisons(),part={seconds:2,seek:0};
 const compare=after=>cache.compare(device,song,after,t.id,part,new AbortController().signal);
 const first=await compare(approved);
 assert.equal(await compare(approved),first);
 assert.equal(cache.retainedBytes,128);
 for(const i of [1,2]){
   cache.dropPreview();assert.equal(cache.retainedBytes,64);
   const other=await compare({...approved,seed:approved.seed+i});
   assert.equal(other.takes[0],first.takes[0]);
   assert.notEqual(other.takes[1],first.takes[1]);
   assert.equal(other.gains[1],1/(i+2));
   assert.equal(cache.retainedBytes,128);
 }
 assert.equal(calls.length,4);
 cache.clear();assert.equal(cache.retainedBytes,0);
});
test('whole pair and source invalidate together on any relevant device, bank, project or window change',async()=>{
 const {song,t,approved}=sample(),{device,calls}=player(),cache=slapComparisons();
 const part={seconds:2,seek:0};
 let active=device,before=song;
 const compare=()=>cache.compare(active,before,approved,t.id,part,new AbortController().signal);
 await compare();
 for(const modify of [
  ()=>active.profileBanks[0].data=new Blob(),()=>active.profileBanks[0].id='second',
  ()=>active.profileBanks.push({id:'extra',data:new Blob()}),()=>active.generalDigest='changed',
  ()=>active.voiceContext={sampleRate:48000},()=>active.voiceContext.sampleRate=44100,
  ()=>active={...active},()=>part.seek++,()=>part.seconds++,()=>before=structuredClone(song),
  ()=>before.seed++,()=>cache.clear()
 ]){
  modify();const count=calls.length;
  const pair=await compare();assert.equal(await compare(),pair);
  assert.equal(calls.length,count+2);
 }
 const count=calls.length;approved.seed++;
 await compare();assert.equal(calls.length,count+1);
});
test('late results cannot poison later comparisons after dismissal, supersession, cancellation or a changed bank',async()=>{
 const {song,t,approved}=sample(),{device,calls}=player(),cache=slapComparisons();
 const run=(s=new AbortController().signal)=>cache.compare(device,song,approved,t.id,{seek:0,seconds:1},s);
 const aborted=new AbortController();aborted.abort();
 await assert.rejects(run(aborted.signal),{name:'AbortError'});assert.equal(calls.length,0);
 const old=device.renderProbe;
 let finish;
 device.renderProbe=async(...args)=>{await new Promise(r=>finish=r);return old(...args)};
 for(const act of [()=>cache.clear(),()=>cache.dropPreview(),()=>device.profileBanks[0].data=new Blob(),()=>song.seed++,()=>approved.seed++]){
   const pending=run();act();finish();
   await assert.rejects(pending,{name:'AbortError'});assert.equal(cache.retainedBytes,0);
 }
 const pending=run();
 device.renderProbe=old;
 const fresh=await run();finish();
 await assert.rejects(pending,{name:'AbortError'});
 assert.equal(await run(),fresh);
});
test('Hear changes seeks to the first raw stereo difference and loops a private faded copy under the original pair gains',async()=>{
 const {song,t,approved}=sample(),rate=48000,frames=rate*8;
 const pair=await renderSlapPair(song,approved,t.id,{seek:0,seconds:8},
   async()=>wave(200,frames),new AbortController().signal);
 assert.equal(changeWindow(pair),undefined);
 pair.takes[1].right[224288]=1;pair.gains=[1,.98];
 const win=changeWindow(pair);
 assert.deepEqual(win,{from:214688,to:214688+91200});
 const buffers=[],players=[],gains=[];
 const ctx={currentTime:3,destination:{},createBuffer(ch,n,sr){
   assert.equal(ch,2);assert.equal(n,win.to-win.from);assert.equal(sr,rate);
   const channels=[new Float32Array(n),new Float32Array(n)];
   buffers.push(channels);return {getChannelData:i=>channels[i]};
 },createBufferSource(){
   const p={connect:g=>g,start(t){this.time=t},stop(){this.stopped=true},disconnect(){}};
   players.push(p);return p;
 },createGain(){
   const g={gain:{value:0},connect(){},disconnect(){}};gains.push(g);return g;
 }};
 let ended=0;
 const handle=startComparison(ctx,pair,true,()=>ended++,win);
 assert.deepEqual(gains.map(g=>g.gain.value),[0,.98]);
 assert(players.every(x=>x.loop&&x.time===3.015));
 for(const b of buffers)for(const ch of b){
   assert.equal(Math.abs(ch[0]),0);assert.equal(Math.abs(ch.at(-1)),0);
 }
 assert.equal(buffers[1][1][9600],1);assert.equal(pair.takes[0].right[win.from],200/32768);
 handle.close();handle.close();assert.equal(ended,1);assert(players.every(p=>p.stopped));
 pair.takes[1].left[0]=1;assert.equal(changeWindow(pair).from,0);
 pair.takes[1].left[0]=pair.takes[0].left[0];
 pair.takes[1].right[224288]=pair.takes[0].right[224288];
 pair.takes[1].right[frames-1]=1;assert.equal(changeWindow(pair).to,frames);
});
