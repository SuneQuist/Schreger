const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,createProject,editorNote,makeTrack}=load('core/project');
const {buildPlan,attackVelocity,attackAttenuation}=load('audio/plan');
const {normalSoundFont,normalMix}=load('audio/soundfont-comparison');
const {renderSoundFontPair}=load('audio/phrase-comparison');
const {renderRemembered,previewUsage}=load('audio/phrase-reuse');
const {clearEnhancementCache}=load('audio/layer-analysis');

function example(){
  const song=createProject(),t=makeTrack(gm(36,'Slap Bass 1'));
  t.notes=[28,33,35].map((k,i)=>({...editorNote(k,240*i,240),id:'note-'+i,
    articulation:['slap','slap','hammer'][i],velocity:[95,110,87][i]}));
  t.sound.attack=30;t.sound.reverb=55;t.sound.tone=88;
  t.feel={timing:8,pitch:1,velocity:8,tone:10,decay:1,attack:2,release:1,start:1};
  t.automation=[{parameter:'volume',tick:0,value:80},{parameter:'tone',tick:160,value:60}];
  song.tracks=[t];song.seed=1337;
  return {song,t};
}
function wave(n,frames=8){
 const buf=new ArrayBuffer(44+frames*4),d=new DataView(buf);
 for(const [i,v] of [[20,1],[22,2],[34,16]])d.setUint16(i,v,true);
 d.setUint32(24,48000,true);d.setUint32(40,frames*4,true);
 for(let i=0;i<frames*2;i++)d.setInt16(44+2*i,i%2?n:-n,true);
 return new Blob([buf]);
}
function player(){
 const calls=[];
 const device={voiceContext:{sampleRate:48000},profileBanks:[{id:'bank',data:new Blob()}],generalDigest:'old',
   async renderProbe(project,signal,seconds,seek,normal){
     signal.throwIfAborted();calls.push([project,seconds,seek,normal]);return wave(normal?80:40);
   }};
 return {device,calls};
}
test('Normal SoundFont preserves performed attacks, string cuts, dynamics and selected bank while removing tuning',()=>{
 const {song,t}=example();t.instrument.bankId='custom';
 const plan=buildPlan(song),before=structuredClone(plan),a=normalSoundFont(plan);
 const hits=p=>p.events.filter(x=>!x.control&&!x.companion).map(x=>[x.key,x.time,x.on,attackVelocity(x)]);
 assert.deepEqual(hits(a),hits(plan));
 assert.ok(plan.events.some(e=>e.stroke&&e.touch));assert(!a.events.some(e=>e.stroke||e.touch));
 assert(!a.events.some(e=>e.control?.parameter==='tone'));assert(a.events.some(e=>e.control?.parameter==='volume'));
 assert.deepEqual(plan,before);assert.equal(a.lanes[0].track.instrument.bankId,'custom');
 assert.equal(a.lanes[0].track.sound.tone,50);assert.equal(a.lanes[0].track.sound.attack,0);
 assert.equal(a.lanes[0].track.sound.reverb,0);
 const master={...song,space:{enabled:true},mixEffects:{enabled:true}};
 assert.equal(normalMix(master).space,undefined);assert.equal(normalMix(master).mixEffects,undefined);
 assert.ok(master.space.enabled&&master.mixEffects.enabled);
});
test('Normal SoundFont retains the crossfade split and velocity while dropping unwanted partner attacks',()=>{
 const {song,t}=example();
 t.variation={mode:'velocity',threshold:95,fade:12,alternate:gm(37,'Slap Bass 2')};
 const plan=buildPlan(song);assert(plan.events.some(e=>e.fade));
 const comparison=p=>p.events.filter(e=>e.on&&!e.companion).map(e=>[e.time,e.key,attackVelocity(e),attackVelocity(e)?attackAttenuation(e):null]);
 plan.events.push({...plan.events.find(e=>e.on),companion:{index:0}});
 const a=normalSoundFont(plan);
 assert.deepEqual(comparison(a),comparison(plan));assert(!a.events.some(e=>e.companion));
});
test('Listening uses the same source, seek and duration, and a single non-boosting gain per side',async()=>{
 const {device,calls}=player(),{song}=example();
 const pair=await renderSoundFontPair(song,device,{seconds:2,seek:1.75},new AbortController().signal);
 assert.deepEqual(calls,[[song,2,1.75,true],[song,2,1.75,false]]);
 assert.deepEqual(pair.gains,[.5,1]);assert.equal(pair.identical,false);
 assert.equal(pair.gains[0]*pair.takes[0].rms,pair.gains[1]*pair.takes[1].rms);
});
test('Listening rejects cancellation, silent presets and mid-render bank replacement',async()=>{
 const {device}=player(),{song}=example(),stop=new AbortController();
 const play=()=>renderSoundFontPair(song,device,{seconds:1,seek:0},stop.signal);
 device.renderProbe=async()=>wave(0);await assert.rejects(play(),/silent/);
 device.renderProbe=async()=>{device.profileBanks[0].data=new Blob();return wave(30)};
 await assert.rejects(play(),/bank/);
 device.renderProbe=async()=>{stop.abort();return wave(30)};
 await assert.rejects(play(),{name:'AbortError'});
});
test('Enhance reopens from completed WAVs, decodes a fresh array and checks bank, context, controls and measurements',async()=>{
 const {device,calls}=player(),{t}=example();
 const play=()=>renderRemembered(t,device,new AbortController().signal);
 const a=await play();a.takes[0].left.fill(1);
 assert.notEqual((await play()).takes[0].left[0],1);assert.equal(calls.length,1);
 t.notes[0].key++;await play();assert.equal(calls.length,1); // The five-note example is unchanged.
 for(const change of [()=>t.sound.tone++,()=>device.profileBanks[0].data=new Blob(),()=>device.generalDigest='new',
   ()=>device.voiceContext={sampleRate:48000},()=>device.voiceContext.sampleRate=44100,()=>clearEnhancementCache()]){
   const n=calls.length;change();await play();assert.equal(calls.length,n+1);
 }
 assert.equal(previewUsage(device).clips,6);
});
test('Aborted, stale, failed and silent Enhance renders cannot populate the next comparison',async()=>{
 for(const why of ['cancel','bank','track','error','silent']){
  const {device}=player(),{t}=example(),stop=new AbortController();
  device.renderProbe=async()=>{
    if(why==='cancel')stop.abort();
    if(why==='bank')device.profileBanks[0].data=new Blob();
    if(why==='track')t.sound.tone++;
    if(why==='error')throw Error('offline unavailable');
    return wave(why==='silent'?0:40);
  };
  await assert.rejects(renderRemembered(t,device,stop.signal));
  assert.deepEqual(previewUsage(device),{clips:0,bytes:0});
 }
});

test('Normal playback follows live velocity edits on both sides of hard and crossfaded splits',()=>{
 for (const fade of [0,12]){
  const {song,t}=example();
  t.variation={mode:'velocity',threshold:95,fade,alternate:gm(37,'Slap Bass 2')};
  const source=structuredClone(song),plan=buildPlan(song,true),dry=normalSoundFont(plan);
  assert.equal(dry.attacks,plan.attacks);
  const hits=p=>p.events.filter(e=>e.on&&!e.companion&&!e.control)
    .map(e=>[p.lanes[e.lane].track.instrument.program,e.key,e.time,attackVelocity(e),attackAttenuation(e)]);
  for(const velocity of [0,1,80,92,95,98,110,127]){
   for (const cell of dry.attacks.get(t.id).values())cell.value=velocity;
   assert.deepEqual(hits(dry),hits(plan));
   assert(!dry.events.some(e=>e.stroke||e.touch?.contour||e.touch?.pitch));
  }
  assert.deepEqual(song,source);
 }
});

test('Temporary playback bypass follows the section volume and pitch without reintroducing tone edits',()=>{
 const {LiveSoundState}=load('audio/live-sound');
 const {song,t}=example();
 t.sections=[{id:'one',start:0,sourceStart:0,duration:960,name:'Verse',sound:{...t.sound,pitch:2,volume:54,tone:13}}];
 const raw=buildPlan(song,true),p=normalSoundFont(raw);
 const live=new LiveSoundState(song,p,true),lane=p.lanes[0];
 assert.equal(live.trackAt(lane,0).sound.pitch,2);
 assert.equal(live.trackAt(lane,0).sound.volume,54);
 assert.equal(live.trackAt(lane,0).sound.tone,50);
 live.preview(t.id,{...t.sound,volume:23,attack:77},'one');
 assert.equal(live.trackAt(lane,0).sound.volume,23);
 assert.equal(live.trackAt(lane,0).sound.attack,0);
 live.sync(t);
 assert.equal(live.trackAt(lane,0).sound.reverb,0);
 const tuned=new LiveSoundState(song,raw);
 assert.equal(tuned.trackAt(raw.lanes[0],0).sound.tone,13);
 assert.equal(tuned.trackAt(raw.lanes[0],0).sound.reverb,55);
});
