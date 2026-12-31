const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,createProject,makeTrack,makeNote,parseProject}=load('core/project');
const {buildPlan,attackVelocity}=load('audio/plan');
const {DEFAULT_ARTICULATION}=load('core/articulation');
const {newStringModel}=load('core/modelling');
const {normalSoundFont,bareProject,bareTrack,playbackChoices}=load('audio/soundfont-comparison');
const {LiveSoundState}=load('audio/live-sound');
const {physicalTrack,chooseStrings,stringChoice,stringWindows,matchableStrings}=load('audio/string-choice');
const {renderSoundFontPair,startComparison}=load('audio/phrase-comparison');
const {matchReference,applyMatch}=load('audio/match-reference');
const {sharedAdjustment}=load('audio/match-phrase');
const {pcmWav}=load('export/wav');
function setup(){
  const p=createProject(),t=makeTrack(gm(36,'Slap Bass 1'));
  p.bpm=120;p.tracks=[t];
  t.notes=[makeNote(43,0,480,108),makeNote(47,480,480,76)];
  t.articulation={...DEFAULT_ARTICULATION,physical:newStringModel('bass')};
  return {p,t};
}
function complex(){
  const {p,t}=setup();
  t.notes[0].articulation='slap';t.notes[0].contour={strike:4};
  t.notes[1].articulation='hammer';
  t.notes[0].duration=640;
  t.variation={mode:'velocity',threshold:90,fade:5,alternate:gm(37,'Slap Bass 2')};
  t.sound.repetition={voices:2,offsetMs:15,random:false};
  t.sound.volume=48;t.sound.pan=17;t.sound.pitch=3;
  t.automation=[{tick:0,parameter:'pitch',value:1,curve:'step'}];
  t.feel={timing:10,pitch:1,velocity:8,tone:10,decay:1,attack:2,release:1,start:1};
  t.mixEffects={model:'amp',drive:30,blend:100,body:0};
  p.mixEffects=t.mixEffects;
  return {p,t};
}
test('Bare plans only written gates and velocities on the main bank, Normal retains the performed timing and split',()=>{
  const {p,t}=complex();const original=structuredClone(p);
  assert.deepEqual(playbackChoices.map(x=>x.label),['Toned','Normal','Bare']);
  const played=buildPlan(p),normal=normalSoundFont(played),dry=bareProject(p),bare=buildPlan(dry,true);
  assert.deepEqual(p,original);
  assert.equal(played.events.filter(e=>e.on).length,8);
  assert.deepEqual(played.events.filter(e=>e.on).map(e=>[e.time,attackVelocity(e)]),normal.events.filter(e=>e.on).map(e=>[e.time,attackVelocity(e)]));
  assert.deepEqual(bare.events.filter(e=>e.on).map(e=>[e.key,e.time,attackVelocity(e)]),[[43,0,108],[47,.25,76]]);
  assert.deepEqual(bare.events.filter(e=>!e.on).map(e=>e.time),[1/3,.5]);
  assert(bare.events.every(e=>!e.control&&!e.touch&&!e.stroke&&!e.companion&&!e.fade));
  assert(bare.lanes.every(l=>l.track.instrument.program===36&&l.voice===0&&!l.track.mixEffects));
  assert.equal(dry.mixEffects,undefined);
  assert.deepEqual([dry.tracks[0].sound.volume,dry.tracks[0].sound.pan,dry.tracks[0].sound.pitch],[48,17,0]);
  bare.attacks.get(t.id).get(t.notes[0].id).value=0;
  assert.equal(attackVelocity(bare.events[0]),0);
  assert.deepEqual(p,original);
});
test('Bare keeps arrangements, tempo, solos, static faders, silent notes and recorded clips while ignoring live pitch and tone',()=>{
  const {p,t}=complex();
  p.tempoChanges=[{tick:480,bpm:60}];
  t.sections=[{id:'one',start:480,sourceStart:0,duration:960,name:'Verse',sound:{...t.sound,pitch:4,volume:22},automation:t.automation}];
  t.solo=true;p.tracks.push({...t,id:'silent',solo:false});p.audioTracks=[{id:'clip'}];
  t.notes[1].velocity=0;
  const dry=bareProject(p),plan=buildPlan(dry);
  assert.equal(dry.audioTracks,p.audioTracks);
  assert.deepEqual(plan.events.map(e=>e.time),[.25,.25+640/960]);
  const lane=plan.lanes[0],live=new LiveSoundState(dry,plan,true,true);
  assert.equal(live.trackAt(lane,.25).sound.volume,22);
  live.sync(t);live.preview(t.id,{...t.sound,volume:33,pitch:6,tone:0},'one');
  const sound=live.trackAt(lane,.4).sound;
  assert.deepEqual([sound.pitch,sound.volume,sound.tone,sound.repetition.voices],[0,33,50,1]);
  assert.equal(bareTrack(t,true).variation,undefined);assert.equal(bareTrack(t,true).notes.length,0);
});
test('Local three-way comparison uses equal RMS and a shared clock, safely cancels and leaves the score alone',async()=>{
  const {p}=complex(),before=structuredClone(p);
  const seen=[],controller=new AbortController();
  const device={voiceContext:{},profileBanks:[],generalDigest:'a',renderProbe:async(song,sig,seconds,seek,normal)=>{
    seen.push([song.tracks[0].sound.repetition.voices,normal,seek,seconds]);
    return pcmWav([new Int16Array(80).fill(240*seen.length).buffer],48000,40);
  }};
  const set=await renderSoundFontPair(p,device,{seek:.4,seconds:1},controller.signal,undefined,true);
  assert.deepEqual(seen,[[2,true,.4,1],[2,false,.4,1],[1,false,.4,1]]);
  assert.deepEqual(set.gains,[1,.5,1/3]);assert.deepEqual(p,before);
  const clocks=[],ramps=[],sources=[],connect=node=>node;
  const ctx={currentTime:3,createBuffer:(n,size)=>({getChannelData:()=>new Float32Array(size)}),
    createBufferSource:()=>({connect,disconnect(){},start(at){clocks.push(at)},stop(){sources.push(1)}}),
    createGain:()=>({connect,disconnect(){},gain:{cancelScheduledValues(){},setValueAtTime(){},linearRampToValueAtTime(v){ramps.push(v)}}})};
  const control=startComparison(ctx,set,2,()=>{});control.select(1);control.select(0);
  assert.deepEqual(ramps,[0,.5,0,1,0,0]);assert.equal(clocks.length,3);assert.equal(new Set(clocks).size,1);
  control.close();control.close();assert.equal(sources.length,3);
  controller.abort();
  await assert.rejects(renderSoundFontPair(p,device,{seek:.4,seconds:1},controller.signal,undefined,true),{name:'AbortError'});
});
test('String selection is explicit, reversible and bank-specific. Unsupported choices cannot silently change a track',()=>{
 const {p,t}=setup();const saved=structuredClone(t);
 const v=chooseStrings(t,2),off=chooseStrings(v,0);
 assert.equal(stringChoice(v),2);assert.equal(stringChoice(off),0);
 assert.deepEqual(chooseStrings(v,1),t);
 assert.equal(stringChoice(physicalTrack(v,false)),0);
 assert.equal(stringChoice(physicalTrack(physicalTrack(v,false),true)),2);
 p.tracks=[v];assert.equal(stringChoice(parseProject(JSON.stringify(p)).tracks[0]),2);
 assert.throws(()=>chooseStrings({...t,instrument:gm(0,'Piano')},2));
 assert.deepEqual(t,saved);
 for (const edit of [{articulation:'normal'},{protected:true},{contour:{strike:4}},{actions:{mute:'dead'}},{autoHold:true}])
   assert(!matchableStrings({...t,notes:[{...t.notes[0],...edit}]}));
});
function wave(scale){
 const left=Float32Array.from({length:16000},(_,i)=>.3*(Math.sin(i*Math.PI/80)+scale*Math.sin(i*Math.PI/5)));
 return {left,right:left,rate:16000};
}
test('Level and tone measurements respect the next attack and return no invented value for silence',()=>{
 const a=stringWindows(wave(.1),0,.25),b=stringWindows(wave(.6),0,.25);
 assert(a.attack<0&&a.body<0&&a.next<0&&a.upper<b.upper);
 assert.equal(b.late,undefined);
 assert.equal(stringWindows(wave(.4),0,.02).attack,undefined);
 const mute=wave(0);mute.left.fill(0);assert.equal(stringWindows(mute,0).upper,undefined);
});
test('Deep compares plain electric string alternatives against the reference and requires shared review. Locks and authored playing exclude them',async()=>{
 const {p,t}=setup();
 t.notes=[makeNote(43,0,1728,100)];
 const before=structuredClone(p);
 for(const target of [0,2]){
   const labels=[];
   const render=async(trial,i,limit,name)=>{labels.push(name);return wave([.05,.48,.21][stringChoice(trial.tracks[0])]);};
   const options={scope:'instrument',depth:'deep',session:p,seconds:1,before:wave(.48),reference:wave([.05,0,.21][target]),
    signal:new AbortController().signal,maxTrials:2,render};
   const match=await matchReference(options);
   assert.deepEqual(labels,['Original','Preset first']);
   assert.equal(match.trials,2);assert.equal(match.patch.stringChoice.to,target);
   assert(sharedAdjustment(match.patch,false));
   assert.equal(stringChoice(applyMatch(t,match.patch)),target);
   assert(match.error<match.initialError);
   assert.equal(match.diagnostics.stringTests.length,3);
   const other={...p,tracks:[{...t,notes:[{...t.notes[0],articulation:'slap'}]}]};
   const withCheck=await matchReference({...options,examples:[{label:'check',session:other,reference:wave(.12),
     before:wave(.48),seconds:1,validation:true}]});
   assert.equal(withCheck.patch.stringChoice.to,target);
   assert.equal(withCheck.diagnostics.examples.at(-1).validation,true);
   assert.throws(()=>applyMatch({...t,notes:[{...t.notes[0],protected:true}]},match.patch));
   for(const opt of [{locked:['model.blend']},{locked:['panel:Material']},{original:{...t,notes:[{...t.notes[0],articulation:'slap'}]}}]){
     labels.length=0;const r=await matchReference({...options,...opt});
     assert.equal(r.patch.stringChoice,undefined);assert(!labels.includes('Original')&&!labels.includes('Preset first'));
   }
 }
 assert.deepEqual(p,before);
});
