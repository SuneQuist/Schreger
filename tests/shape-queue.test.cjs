'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),ts=require('typescript');
const build=process.env.STUDIO_TEST_BUILD||path.resolve('.test-build');
const load=id=>require(path.join(build,id));
const {createProject,patchId,parseProject}=load('core/project');
const {makeEnhancement}=load('core/enhancement');
const {buildPlan,attackVelocity,attackAttenuation}=load('audio/plan');
const {windowEvents}=load('audio/transport');
const {isolateTrack}=load('audio/track-monitor');
const {InstrumentRoutes}=load('audio/instrument-routes');
const digest='a'.repeat(64);

function piano(order,imported=false){
 const project=createProject(),t=project.tracks[0];
 if(imported)t.instrument.bankId=digest;
 t.enhancement=makeEnhancement({patch:patchId(t.instrument),digest,summary:'Measured',contour:{arcBody2:.2},variation:.14},65);
 t.notes=Array.from(order,(state,i)=>({id:'repeat'+i,key:60,start:240*i,duration:160,velocity:88,...(state==='P'&&{protected:true})}));
 return project;
}

// Use the engine's actual sender and InstrumentRoutes. Hold each scheduled
// note until its whole batch is posted, then consume by channel and key as
// the processor does. tests/shape-queue-browser.cjs covers the real sampler.
function readEngine(){
 const source=fs.readFileSync('src/audio/engine.ts','utf8').replaceAll('import.meta.env.BASE_URL',"'/'");
 const result=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
 const mod={exports:{}};
 new Function('require','exports','module',result.outputText)(id=>id==='spessasynth_lib'?{}:load('audio/'+id),mod.exports,mod);
 return Object.create(mod.exports.AudioEngine.prototype);
}
const engine=readEngine();
function stream(events,batch=Infinity){
 const slots=new Map(),pending=[],actual=[],expected=[];
 let count=0;
 const routes=new InstrumentRoutes({port:{postMessage:m=>{
  if(m.type!=='attackShape')return;
  count++;
  if(!slots.has(m.id))slots.set(m.id,[]);
  slots.get(m.id).push(m.shape);
 }}});
 const synth={noteOff(){},noteOn(channel,key,velocity){
  pending.push({id:channel*128+key,velocity});
 }};
 function flush(){
  for(const {id,velocity} of pending){
   const slot=slots.get(id)?.shift();
   actual.push([id,velocity,slot?.touch?.contour,slot?.attenuation??0]);
  }
  pending.length=0;
 }
 for(const e of events){
  if(e.control)continue;
  const velocity=e.on&&attackVelocity(e);
  if(velocity)expected.push([e.lane*128+e.key,velocity,e.touch?.contour,attackAttenuation(e)]);
  engine.sendEvent({routes,synth},e.lane,e,e.time+.09);
  if(pending.length>=batch)flush();
 }
 flush();
 assert.deepEqual(actual,expected);
 assert.equal([...slots.values()].flat().length,0);
 return count;
}

test('mixed piano repeats keep the private contour on the intended strike in both scheduling orders',()=>{
 for(const bank of [false,true])for(const pattern of ['PE','EP','PPEPEEP']){
  const score=piano(pattern,bank),saved=JSON.stringify(score);
  const plan=buildPlan(parseProject(saved),false,digest),hits=plan.events.filter(e=>e.on);
  assert.equal(hits[1].time-hits[0].time,.125);
  assert.equal(new Set(hits.map(e=>e.lane)).size,1);
  hits.forEach((e,i)=>{
   assert.equal(e.touch?.contour?.arcBody2,pattern[i]==='E' ? .13 : undefined);
   assert.equal(e.reserveShape,pattern[i]==='P'?true:undefined);
   if(pattern[i]==='P')assert.equal(e.touch,undefined);
  });
  for(const n of [1,2,Infinity])assert.equal(stream(plan.events,n),pattern.length);
  assert.equal(JSON.stringify(score),saved);
 }
});

test('reservations survive seek, monitor isolation and a protected final note across the loop boundary',()=>{
 const score=piano('EPP');
 const plan=isolateTrack(buildPlan(score,false,digest),score.tracks[0].id);
 const first=windowEvents(plan.events,.27,.375),cycle=windowEvents(plan.events,0,.375);
 assert.equal(first.find(e=>e.on).reserveShape,true);
 assert.equal(stream([...first,...cycle,...cycle]),7);
});

test('zero, disabled, unavailable and all-protected phrases queue no shapes',()=>{
 for(const state of ['zero','disabled','unavailable','protected']){
  const score=piano(state==='protected'?'PPP':'PEP'),t=score.tracks[0];
  if(state==='zero')t.enhancement.amount=0;
  if(state==='disabled')t.enhancement.enabled=false;
  const plan=buildPlan(score,false,state==='unavailable'?'':digest);
  assert.ok(plan.events.every(e=>!e.reserveShape));
  assert.equal(stream(plan.events),0);
 }
});

test('a different key, held overlap or unrelated lane cannot consume a reserved slot',()=>{
 const score=piano('PEP'),track=score.tracks[0];
 track.notes[0].duration=400;
 track.notes.push({...track.notes[0],id:'different',key:61});
 const other=structuredClone(track);
 other.id='other';delete other.enhancement;
 other.notes.forEach(n=>n.id+='b');score.tracks.push(other);
 const plan=buildPlan(score,false,digest);
 assert.equal(stream(plan.events),1);
 assert.ok(plan.events.every(e=>!e.reserveShape));
});

test('rapid repeats, live velocity edits, inactive splits and crossfades post exactly the sounded slots',()=>{
 for(const fade of [0,16]){
  const score=piano('PEPPE'),track=score.tracks[0];
  track.notes.forEach((n,i)=>{n.duration=50;n.start=i*64});
  track.variation={mode:'velocity',threshold:95,fade,alternate:{name:'Bright',program:1,bankMSB:0,bankLSB:0}};
  const plan=buildPlan(score,true,digest);
  const cells=plan.attacks.get(track.id);
  for(const edits of [[88,88,88,88,88],[0,88,120,88,0],[120,120,120,120,120]]){
   edits.forEach((v,i)=>{cells.get('repeat'+i).value=v});
   const expected=plan.events.filter(e=>e.on&&attackVelocity(e)&&(fade||e.touch||e.reserveShape));
   assert.equal(stream(plan.events),expected.length);
  }
  assert.ok(!plan.events.some(e=>e.reserveShape&&plan.lanes[e.lane].track.instrument.program===1));
 }
});
