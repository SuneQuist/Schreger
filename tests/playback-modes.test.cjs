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
test('String readouts stop at both gates and require clean, complete windows',()=>{
 const x=wave(.4);
 assert.equal(stringWindows(x,0,.075).upper,undefined);
 assert.ok(stringWindows(x,0,.1).upper>0);
 const short=stringWindows(x,0,.3,.05,.334);
 assert.ok(short.attack<0 && short.release<0);
 assert.equal(short.upper,undefined);
 assert.equal(short.body,undefined);
 assert.equal(short.next,undefined);
 assert.equal(short.releaseVsGate,undefined);
 assert.equal(stringWindows(x,0,.249,.05).release,undefined);
 assert.equal(stringWindows(x,0,undefined,.801).release,undefined);
 assert.ok(stringWindows(x,0,undefined,.8).release<0);
 assert.equal(stringWindows(x,0,undefined,.799).late,undefined);
 assert.equal(stringWindows(x,0,.8,.6,undefined,false).release,undefined);
 x.left.fill(1e-5,9600);
 assert.equal(stringWindows(x,0,.8,.6).release,undefined);
 x.left.fill(.01,9600);x.left.fill(.1,11600);
 assert.equal(stringWindows(x,0,.8,.6).release,undefined);
});
test('Symmetric Hann one-shot spectrum includes DC and Nyquist without changing periodic scoring bins',()=>{
 const {frameMeter}=load('audio/spectrum');
 const left=Float32Array.from([1,1,1,1,1]),right=Float32Array.from([1,-1,1,-1,1]);
 const before=frameMeter(8)(left,right);
 const powers=frameMeter(8,'readout')(left,right);
 assert.equal(powers.length,5);
 assert.equal(before.length,4);assert.equal(before[0],0);
 for(let i=0;i<5;i++){
   const h=Math.cos(Math.PI*i/4);
   assert.ok(Math.abs(powers[i]-((1+h)**2+(1-h)**2))<1e-10);
 }
 assert.deepEqual(frameMeter(8)(left,right),before);
});
test('String timings use the played gate and lookahead, including a second note in the same scoring group',()=>{
 const {stringTimes,stringProbeSeconds,stringReadout}=load('audio/string-readout');
 const {matchSegments}=load('audio/match-reference');
 const {p,t}=setup();t.sound.reverb=0;
 t.notes=[makeNote(43,0,1728,100)];
 assert.equal(stringProbeSeconds(p,48000),1.11);
 assert.equal(stringProbeSeconds(p,44100),1.11);
 const times=stringTimes(p,48000);
 assert.equal(times.end,.906);assert.equal(times.at,.006);
 p.mixEffects={processing:{limiter:{enabled:true,lookahead:10,truePeak:true}}};
 assert.equal(stringProbeSeconds(p,48000),1.12);
 assert.equal(stringTimes(p,48000).at,800/48000);
 p.mixEffects=undefined;
 t.notes=[makeNote(43,0,48,100),makeNote(46,48,144,90)];
 assert.equal(matchSegments(p,1).length,1);
 const rapid=stringTimes(p,16000);
 assert.equal(rapid.next,.031);
 const w=stringReadout(wave(.4),rapid);
 assert.equal(w.attack,undefined);assert.equal(w.release,undefined);assert.ok(w.next<0);
 assert.equal(stringProbeSeconds(p,16000),1);
 t.sound.echo=20;assert.equal(stringTimes(p,16000).clean,false);
});
test('Key-up contrast ignores gain, abstains on uncertain alignments and rejects a noisy lead-in',()=>{
 const {stringReadout,referenceRelease}=load('audio/string-readout');
 const clock={at:.01,end:.61,clean:true},alignment={correlation:1,lagMs:0};
 for(const gain of [1,.25,-.2]){
   const x=wave(.4);
   x.left.fill(0,0,160);
   for(let i=160;i<x.left.length;i++)x.left[i]*=gain*(i<9760?1:.5);
   const reading=stringReadout(x,clock);
   assert.ok(Math.abs(reading.releaseVsGate-20*Math.log10(.5))<1e-6);
   assert.equal(referenceRelease(x,clock,alignment),reading.releaseVsGate);
   assert.equal(referenceRelease(x,clock,{lagMs:1,correlation:.3}),undefined);
   assert.equal(referenceRelease(x,clock,{lagMs:-8,correlation:.95}),undefined);
   assert.equal(referenceRelease(x,{...clock,next:.96},alignment),undefined);
   x.left.fill(.1,0,160);
   assert.equal(referenceRelease(x,clock,alignment),undefined);
 }
});
test('A lift warning preserves the assumed reading, manual correction and two separate sensitivity checks',()=>{
 const {referenceLift,measureLift}=load('audio/string-readout');
 const clock={at:.01,end:.61,clean:true},wave={correlation:.97,lagMs:0};
 for(const rate of [16000,44100,48000]){
   function clip(ms,gain=1){
     const x=Float32Array.from({length:rate},(_,i)=>{
       const d=i*1000/rate-ms;
       return i<Math.round(rate*.01)?0:d<0?.2:.12*gain*Math.exp(-d/12);
     });
     return {left:x,right:x,rate};
   }
   const nominal=clip(610);
   const initial=referenceLift(nominal,clock,wave,nominal);
   assert.equal(initial.confidence,'assumed');
   assert.equal(initial.anchor.assumedMs,610);
   for(const gain of [.5,2]){
     const edited=referenceLift(clip(610,gain),clock,wave,nominal);
     assert.equal(edited.confidence,'assumed');
     assert.ok(Math.abs((edited.db-initial.db)-20*Math.log10(gain))<1e-5);
   }
   for(const ms of [590,630]){
     const x=clip(ms);
     const guessed=referenceLift(x,clock,wave,nominal);
     const copy=structuredClone(guessed);
     assert.equal(guessed.confidence,'uncertain');
     assert.equal(guessed.db,stringWindows(x,.01,undefined,.61).releaseVsGate);
     const marked=measureLift(x,guessed.anchor,ms);
     assert.equal(marked.confidence,'marked');
     assert.equal(marked.markerMs,ms);
     assert.equal(marked.db,stringWindows(x,.01,undefined,ms/1000).releaseVsGate);
     assert.equal(marked.earlierDb,stringWindows(x,.01,undefined,(ms-5)/1000).releaseVsGate);
     assert.equal(marked.laterDb,stringWindows(x,.01,undefined,(ms+5)/1000).releaseVsGate);
     assert.deepEqual(guessed,copy);
   }
 }
});
test('Lift controls use the trimmed clock and keep isolation, alignment, noise and window limits',()=>{
 const {referenceLift,measureLift}=load('audio/string-readout');
 const rate=48000,clock={at:.01,end:.61,clean:true},alignment={correlation:-.92,lagMs:2};
 const left=new Float32Array(Math.round(rate*.81)).fill(.2,384);
 const x={left,right:left,rate};
 const lift=referenceLift(x,clock,alignment,x);
 assert.equal(lift.anchor.assumedMs,608);
 assert.equal(lift.anchor.attackMs,8);
 assert.equal(lift.db,0);
 assert.equal(lift.laterDb,undefined);
 assert.equal(measureLift(x,lift.anchor,610).db,0);
 for(const mark of [NaN,-1,207,611,950]){
   const value=measureLift(x,lift.anchor,mark);
   assert.equal(value.db,undefined);
   assert.equal(value.confidence,'unavailable');
 }
 for(const bad of [{correlation:NaN,lagMs:0},{correlation:.7,lagMs:0},{correlation:.99,lagMs:8}]){
   assert.equal(referenceLift(x,clock,bad,x),undefined);
 }
 assert.equal(referenceLift(x,{...clock,clean:false},alignment,x),undefined);
 assert.equal(referenceLift(x,{...clock,next:.95},alignment,x),undefined);
 left.fill(.2,0,384);
 assert.equal(measureLift(x,lift.anchor,609).db,undefined);
});
