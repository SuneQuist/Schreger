const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {buildPlan}=load('audio/plan');
const {windowEvents}=load('audio/transport');
const {DEFAULT_ARTICULATION}=load('core/articulation');
const {newStringModel}=load('core/modelling');
const {createProject,parseProject,gm,makeNote}=load('core/project');
const {readStringTiming,timingContext,activeTiming}=load('core/string-timing');
const {timingTarget,localVelocities,checkStringTiming,timingCacheSize}=load('audio/check-string-timing');
const {supportScores,pickOffset,verifySupport}=load('audio/string-support');
const {auditionStroke}=load('audio/articulation');
const digest='e'.repeat(64),rate=48000;
function setup(){
 const p=createProject(),t=p.tracks[0],physical=newStringModel('bass');
 p.bpm=120;t.instrument=gm(36,'Slap Bass 1');t.sound.reverb=0;
 t.articulation={...DEFAULT_ARTICULATION,blend:65,physical};physical.presetFirst=true;physical.enabled=true;
 const n=makeNote(43,480,1728,100);t.notes=[n];
 const timing={version:1,digest,rate,frames48:50,note:n.id,low:90,high:106,context:timingContext(p,t)};
 t.stringTiming=timing;
 return {p,t,n,timing};
}
const stroke=p=>buildPlan(p,true,digest).events.find(e=>e.on).stroke;
test('Timing follows one complete stored note, including native reload, but never a live press',()=>{
 const {p,t,timing}=setup();
 assert.deepEqual(readStringTiming(timing),timing);
 const saved=parseProject(JSON.stringify(p));
 for(const song of [p,saved]){
  const s=stroke(song);assert.equal(s.supportDelay48,50);assert.equal(s.supportVelocity,100);assert.equal(s.supportRate,rate);
 }
 assert.equal(auditionStroke(t,43,100)?.supportDelay48,undefined);
 assert(!activeTiming(p,t,'d'.repeat(64)));assert(!activeTiming(p,t));
 for(const frames48 of [-1,0,24,101,NaN])assert(!readStringTiming({...timing,frames48}));
 for(const low of [-1,0,105,107,NaN])assert(!readStringTiming({...timing,low}));
});
test('Changes in bank, rate metadata, phrase or gain cannot silently retarget a saved delay',()=>{
 for(const edit of [
  ({p})=>p.seed++,({p})=>p.bpm++,({p})=>p.masterVolume--,({t})=>t.sound.volume--,({t})=>t.instrument.program++,
  ({t})=>t.instrument.bankId='c'.repeat(64),({t})=>t.articulation.blend++,({t})=>t.articulation.damping++,
  ({t})=>t.articulation.physical.contact.brightness++,({n})=>n.velocity++,({n})=>n.start++,
  ({n})=>n.duration++,({n})=>n.key++,({n})=>n.id+='b',({t})=>t.notes.push(makeNote(42,1600,480,88)),
  ({t})=>t.sound.repetition.voices++,({t})=>t.stringTiming.rate=-1,({t})=>t.sound.reverb=10
 ]){
   const f=setup();edit(f);assert(!activeTiming(f.p,f.t,digest),edit.toString());
 }
});
test('Cropped loops, chased notes and early gate ends use unshifted strokes without mutating the plan',()=>{
 const {p}=setup(),events=buildPlan(p,true,digest).events;
 const value=(a,b)=>windowEvents(events,a,b).find(x=>x.on).stroke.supportDelay48;
 assert.equal(value(0,1.14),undefined);assert.equal(value(.5,2),undefined);
 assert.equal(value(.25,1.15),50);assert.equal(value(0,2),50);
});
test('Only clean sustained notes with a known lift qualify. Links, protected notes, locks and splits stay unchanged',()=>{
 const {p,t}=setup();assert(timingTarget(p,t,false));assert(!timingTarget(p,t,true));
 for(const edit of [
  ({n})=>n.protected=true,({n})=>n.articulation='normal',({n})=>n.articulation='hammer',
  ({n})=>n.autoHold=true,({n})=>n.duration=960,({n})=>n.performanceStart=1,
  ({t})=>t.autoPerformance={enabled:true},({t})=>t.variation={},({t})=>t.feel={timing:1},
  ({t})=>t.automation=[{}],({t})=>t.sound.repetition.voices=2,({t})=>t.articulation.physical.companion.enabled=true,
  ({t})=>t.notes.push(makeNote(47,1800,480,100)),({t})=>t.notes.push({...makeNote(45,2208,240,92),articulation:'hammer'})
 ]){const f=setup();edit(f);assert(!timingTarget(f.p,f.t,false),edit.toString());}
});
test('Each velocity probe stays inside the measured zone with two distinct neighbours and a repeat',()=>{
 for(const velocity of [1,2,68,96,116,126,127]){
  const low=Math.max(1,velocity-2),high=Math.min(127,velocity+2);
  const a=localVelocities(velocity,{low,high});
  assert.equal(new Set(a).size,3);assert.equal(a[0],velocity);assert.equal(a[3],velocity);
  assert(a.every(v=>v>=low&&v<=high));
 }
 assert(!localVelocities(100,{low:100,high:101}));
});
const stereo=(fn,rate=48000,length=Math.round(rate*1.14))=>{
 const left=Float32Array.from({length},(_,i)=>fn(i/rate,i));return {rate,left,right:left.slice()};
};
test('Interference search declines unsupported clips, weak evidence and harmful transfers',()=>{
 const x=stereo(t=>.04*Math.sin(2*Math.PI*180*t)),z=stereo(()=>0);
 for(const a of [stereo(()=>NaN),z,stereo(()=>.001,rate,47000),stereo(()=>.01,44100)])
  assert(!supportScores(a,x,0,.9));
 assert.equal(pickOffset([supportScores(x,z,0,.9)]),0);
 const model=stereo(t=>-.012*Math.sin(2*Math.PI*180*t)*(t<.9?1:0));
 const good=supportScores(x,model,0,.9),offset=pickOffset([good]);assert(offset>0);
 const bad=good.map(r=>({...r,cost:r.offset?10:1}));
 assert.equal(pickOffset([good,bad]),0);assert.equal(pickOffset([]),0);
 assert(!verifySupport(x,x,x,0,.9));
});
test('The phrase guard rejects even a one-frame attack or release edit',()=>{
 const x=stereo(t=>.06*Math.sin(2*Math.PI*240*t));
 const v=stereo((t,i)=>x.left[i]*(t>.05&&t<.84?.8:1));
 const y=stereo((t,i)=>x.left[i]*(t>.05&&t<.84?.98:1));
 assert(verifySupport(x,v,y,0,.9));
 for(const at of [0,.03,.881,.9,1.08]){
  const i=Math.round(rate*at),save=y.left[i];y.left[i]+=.00003;
  assert(!verifySupport(x,v,y,0,.9));y.left[i]=save;
 }
});
test('Cancelled, locked and silent checks cache no suggestions and never change the project',async()=>{
 const {p,t}=setup(),old=JSON.stringify(p),bank=new Blob(['fixture']);
 let calls=0;
 const device={generalDigest:digest,profileBanks:[{id:'generaluser',data:bank}],voiceContext:{sampleRate:rate},
  async renderProbe(score,signal,d,seek,normal,clock){
    assert.equal(clock,'matched');calls++;
    const bytes=4*rate*6,buf=new ArrayBuffer(44+bytes),w=new DataView(buf);
    for(const [i,n] of [[20,1],[22,2],[34,16]])w.setUint16(i,n,true);
    w.setUint32(24,rate,true);w.setUint32(40,bytes,true);return new Blob([buf]);
  }};
 const job=new AbortController();
 const check=locked=>checkStringTiming(p,t,device,job.signal,async()=>({low:1,high:127}),()=>locked);
 assert(!await check(true));assert(!calls);assert(!await check(false));assert.equal(calls,2);
 job.abort();await assert.rejects(check(false),{name:'AbortError'});
 assert.equal(timingCacheSize(device),0);assert.equal(JSON.stringify(p),old);
});

const {intact,cautiousOffset}=load('audio/string-harmonics');
const {timingTargets,zoneReader}=load('audio/check-string-timing');
const {withTimings,activeTimings}=load('core/string-timing');
const {runChecks}=load('audio/string-checks');
test('A strong partial can disappear in only one stereo channel even with a healthy broadband sum',()=>{
 const hz=(h,t)=>Math.sin(2*Math.PI*55*h*t);
 const sound=(level,f=()=>true)=>{
   const x=stereo(t=>.1*hz(1,t));
   x.right=x.right.map((v,i)=>-v+(f(i/rate)?level:.05)*hz(2,i/rate));
   return x;
 };
 const preset=sound(.05),lost=sound(.005),weak=sound(.004);
 assert(!intact(preset,preset,lost,0,.9,33));
 assert(intact(preset,lost,weak,0,.9,33),'pre-existing weakness is not a new loss');
 assert(intact(weak,weak,sound(0),0,.9,33),'minor region ignored');
 assert(!intact(preset,preset,sound(0,t=>t>.716),0,.9,33),'final return window');
 assert(!intact(preset,preset,{...preset,rate:44100},0,.9,33));
 assert(!intact(preset,preset,preset,0,.9,21),'frequency below range');
});
test('X never promotes a W abstention and retains W when only the neighbouring harmonic fails',()=>{
 const sample=stereo(t=>.1*Math.sin(2*Math.PI*220*t)),silence=stereo(()=>0);
 const model=stereo(t=>-.1*Math.sin(2*Math.PI*220*(t+100/rate)));
 const rows=supportScores(sample,silence,0,.9);
 const plain={start:0,sample,model:silence,rows};
 assert.equal(cautiousOffset([plain],45),0);
 const target={...plain,rows:rows.map(r=>({...r,peak:1,cross:r.offset ? .1 : 1,cost:r.offset===100 ? .1 : r.offset===200 ? .2 : 1}))};
 const neighbour={...target,model};
 assert.equal(cautiousOffset([target,neighbour],45),100);
 assert.equal(cautiousOffset([neighbour,target],45),200);
 assert.equal(cautiousOffset([neighbour,{...neighbour,model:stereo(t=>-.1*Math.sin(2*Math.PI*220*(t+200/rate)))}],45),0);
});
test('Every held note owns its approved delay. Exact phrase, bank, zone and overrides survive a save',()=>{
 const {p,t,n,timing}=setup();
 t.notes.push({...n,id:'protected',protected:true,start:2880},{...n,id:'next',start:5280});
 const context=timingContext(p,t);
 const a={...timing,context},b={...timing,context,note:'next',frames48:175};
 p.tracks[0]=withTimings(t,[a,b]);
 assert.deepEqual([...timingTargets(p,p.tracks[0],false)].map(x=>x.index),[0,2]);
 const copy=parseProject(JSON.stringify(p)),track=copy.tracks[0];
 assert.equal(activeTimings(copy,track,digest).size,2);
 const delays=()=>buildPlan(copy,true,digest).events.filter(x=>x.on).map(x=>x.stroke?.supportDelay48);
 assert.deepEqual(delays(),[50,undefined,175]);
 for(const x of [125,150,175,200])assert(readStringTiming({...b,frames48:x}));
 for(const x of [201,225,199,0,Infinity])assert(!readStringTiming({...b,frames48:x}));
 assert.equal(activeTimings(copy,track,'0'.repeat(64)).size,0);
 track.notes[1].start++;
 assert.deepEqual(delays(),[undefined,undefined,undefined]);
 track.notes[1].start--;
 track.stringTimings[0].low=101;
 assert.deepEqual(delays(),[50,undefined,undefined]);
 assert.equal(withTimings(track,[]).stringTimings,undefined);
 assert.throws(()=>withTimings(t,[a,a]),/separate decision/);
 assert.throws(()=>withTimings(t,[a,{...b,rate:44100}]),/same phrase/);
 assert.throws(()=>withTimings(t,[a,{...b,digest:'c'.repeat(64)}]),/same phrase/);
});
test('The native batch check protects all the PCM between two approved bodies',()=>{
 const sample=stereo(t=>.06*Math.sin(2*Math.PI*220*t),rate,rate*3);
 const shape=k=>stereo((t,i)=>sample.left[i]*([0,1.5].some(at=>t>at+.05&&t<at+.84)?k:1),rate,rate*3);
 const plain=shape(.8),candidate=shape(.98);
 const parts=[0,1.5].map(start=>({key:45,start,duration:.9}));
 const check=()=>runChecks({type:'phrase',sample,plain,candidate,parts}).results.map(Boolean);
 assert.deepEqual(check(),[true,true]);
 candidate.right[rate]+=.00003;assert.deepEqual(check(),[false,true]);
 candidate.left[Math.round(2.4*rate)]+=.00003;assert.deepEqual(check(),[false,false]);
});
test('Abort terminates an outstanding spectrum worker and rejects a stale result',async()=>{
 const old=global.Worker;let stopped=0;
 try{
  global.Worker=class{postMessage(){} terminate(){stopped++}};
  const job=new AbortController(),reader=zoneReader('zones.js','pcm.js');
  const check=reader.check({type:'probes'},job.signal);
  job.abort();await assert.rejects(check,{name:'AbortError'});
  assert.equal(stopped,1);
 }finally{global.Worker=old;}
});

test('String timing creates only the worker each job needs and closes it after use',async()=>{
 const old=global.Worker,started=[],closed=[];
 try{
  global.Worker=class{
   constructor(url,options){
    assert.equal(options.type,'module');
    this.url=url;started.push(url);
   }
   terminate(){closed.push(this.url);}
   postMessage(data){
    const reply=data.type==='zones'?data.notes.map(()=>({low:1,high:127})):{type:data.type,results:[]};
    queueMicrotask(()=>this.onmessage({data:reply}));
   }
  };
  const reader=zoneReader('zones.js','pcm.js'),signal=new AbortController().signal;
  assert.deepEqual(started,[]);
  for(const type of ['probes','phrase'])
   assert.deepEqual(await reader.check({type},signal),{type,results:[]});
  assert.deepEqual(started,['pcm.js','pcm.js']);
  const point={key:43,velocity:100};
  assert.deepEqual(await reader(point,signal),{low:1,high:127});
  assert.equal((await reader.many({notes:[point,point]},signal)).length,2);
  assert.deepEqual(started,['pcm.js','pcm.js','zones.js','zones.js']);
  assert.deepEqual(closed,started);
  const cancel=new AbortController();
  const lookup=reader(point,cancel.signal);
  cancel.abort();
  await assert.rejects(lookup,{name:'AbortError'});
  assert.equal(closed.length,5);
  assert.deepEqual(closed,started);
 }finally{global.Worker=old;}
});
