const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,createProject,parseProject,patchId}=load('core/project');
const {makeEnhancement,enhancementFor,readEnhancement}=load('core/enhancement');
const {layerSession,readLayers,estimateRecovery,probeLayers,instrumentProbe,phrase}=load('audio/layer-analysis');
const {buildPlan}=load('audio/plan');
const {ContourVoice,ContourBlock}=load('audio/contour-voice');
const {matchedGains,renderComparison}=load('audio/phrase-comparison');
const {random01}=load('audio/feel');
const digest='a'.repeat(64);
function make(){
 const score=createProject(),track=score.tracks[0];track.instrument=gm(36,'Slap Bass 1');
 track.notes=[{id:'pop',velocity:98,key:43,start:0,duration:480,articulation:'pop'}];
 const rows=[41,45,48].map(key=>({key,velocity:95,sample:[-10,-9,-9],hybrid:[-14,-12,-12],model:[-25,-26,-28]}));
 const recovery=estimateRecovery(track,'pop',rows);
 const profile={summary:'Test',patch:patchId(track.instrument),digest,confidence:.7,metrics:{attackMs:5},variation:0,contour:{},recovery};
 return {score,track,profile,rows};
}
function active(s,d=digest){return buildPlan(s,false,d).events.find(e=>e.on).touch?.contour;}
test('layer measurement requires useful sample detail, a darker model, multiple keys and sustained evidence',()=>{
 const {track,rows,profile}=make();
 assert(profile.recovery.body.every(x=>x>2&&x<=4));
 for(const changes of [{sample:[-36,-36,-36]},{hybrid:[-13,-8,-8]},{hybrid:[-5,-5,-5]},{model:[-6,-7,-7]},{hybrid:[NaN,NaN,NaN]}]){
  assert.equal(estimateRecovery(track,'pop',rows.map((r,i)=>i?{...r,...changes}:r)),undefined);
 }
 for(const name of ['Muted Pick','Slap Bass Synth','Warm Pop','Soft Slap','Slap Bass 808']){
  assert.equal(instrumentProbe({...track,instrument:gm(36,name)}),undefined);
 }
});
test('stereo measurements ignore phase cancellation, silence cannot recommend boosting a preset',()=>{
 const {track}=make(),session=layerSession(track,'pop');
 const rate=24000,n=rate*4.4;
 const left=Float32Array.from({length:n},(_,i)=>.1*Math.sin(2*Math.PI*180*i/rate)+[.045,.001,.025][Math.floor(i/rate/1.5)]*Math.sin(2*Math.PI*2050*i/rate));
 const out=readLayers(session,left,left.map(x=>-x),rate);
 assert(estimateRecovery(track,'pop',out));
 left.fill(0);
 assert.equal(estimateRecovery(track,'pop',readLayers(session,left,left,rate)),undefined);
});
test('manual tone, protected notes, changed model, soft and remote registers and other gestures bypass the fit',()=>{
 const {track,score,profile}=make();
 track.enhancement=makeEnhancement(profile);
 assert(active(score).autoBody>0);
 const saved=JSON.stringify(score);
 assert.deepEqual(active(parseProject(saved)),active(score));
 assert(!active(score,'d'.repeat(64)));
 for(const edit of [{protected:true},{velocity:47},{key:69},{articulation:'finger'},{articulation:'palmMute'},{contour:{ring:1}}]){
  const copy=parseProject(saved);
  Object.assign(copy.tracks[0].notes[0],edit);
  assert(!active(copy)?.autoBody,JSON.stringify(edit));
 }
 track.sound.tone--;
 assert(!active(score)?.autoBody);
 track.sound.tone++;
 for(const locks of [['panel:Shaping'],['contour.sampleSustain'],['contour.ring']]){
  track.enhancement=makeEnhancement(profile,65,'natural',locks);
  assert.equal(track.enhancement.recovery,undefined);
 }
 track.enhancement=makeEnhancement(profile,0);
 assert.equal(active(score),undefined);
});
test('recovery fields are strictly bounded and old saved profiles retain legacy variation',()=>{
 const {track,profile}=make();
 const e=makeEnhancement(profile);
 for(const change of [{kind:'finger'},{center:1},{context:3},{body:[5,5,5]},{tail:[0,0]},{tail:[NaN,0,1]}])
  assert.throws(()=>readEnhancement({...e,recovery:{...e.recovery,...change}}));
 assert.throws(()=>readEnhancement({...e,response:'arbitrary'}));
 track.enhancement=makeEnhancement({...profile,recovery:undefined,metrics:undefined,variation:.5},100);
 assert.equal(enhancementFor(track,undefined,undefined,1).impactTrim,.225);
});
test('per-voice blend stays causal at four rates and matches scalar, block and irregular input sizes',()=>{
 for(const rate of [22050,44100,48000,96000])for(const mode of ['sample','model']){
  const makeVoice=()=>new ContourVoice(rate,45,{autoBody:3.2,autoTail:1.9},undefined,95,undefined,mode);
  const x=Float64Array.from({length:Math.ceil(.36*rate)},(_,i)=>Math.sin(.36*i)*.19+Math.sin(.022*i)*.37);
  const one=makeVoice(),block=makeVoice(),buf=new ContourBlock();
  const y=x.map(v=>one.process(v));
  let n=0;
  for(let i=0;i<x.length;){
   const count=Math.min([4,127,11,45,128][n++%5],x.length-i);
   buf.data.set(x.subarray(i,i+count));block.processBlock(buf,count);
   for(let j=0;j<count;j++)assert.equal(buf.data[j],y[i+j]);
   i+=count;
  }
  const start=Math.floor(rate*.012),end=Math.ceil(rate*.32);
  assert.deepEqual(x.slice(0,start),y.slice(0,start));assert.deepEqual(x.slice(end),y.slice(end));
  assert.notDeepEqual(x.slice(start,end),y.slice(start,end));assert(y.every(v=>Number.isFinite(v)&&Math.abs(v)<1));
 }
});
test('a variation-only pluck or swell moves on every attack with the exact written seed on both passes',()=>{
 const {track,profile}=make();
 for(const ms of [10,130]){
  track.enhancement=makeEnhancement({...profile,recovery:undefined,variation:.3,metrics:{attackMs:ms}});
  const original=JSON.stringify(track);
  const a=phrase(track,false),b=phrase(track,true);
  assert.deepEqual(a.tracks[0].notes,b.tracks[0].notes);
  assert.equal(a.seed,b.seed);
  const plan=buildPlan(b,false,digest).events.filter(e=>e.on);
  assert.equal(plan.length,5);
  for(const [i,n] of b.tracks[0].notes.entries()){
   const c=enhancementFor(track,n,undefined,random01(b.seed,n.id,0)*2-1,digest);
   assert(c[ms>35?'arcBody2':'impactTrim']);assert.deepEqual(plan[i].touch.contour,c);
  }
  assert.equal(JSON.stringify(track),original);
 }
 assert.deepEqual(matchedGains(.12,.06),[.5,1]);
 assert.throws(()=>matchedGains(0,.01));
});
test('unavailable evidence, cancelled probes and blocked model settings never modify the score',async()=>{
 const {track,profile}=make();
 const none=async()=>{throw Error('Must not render')},c=new AbortController();
 for(const update of [{variation:{}},{contour:{}},{articulation:{enabled:false}},{fingerprint:{}}])
   assert.equal(await probeLayers({...track,...update},profile,none,c.signal),undefined);
 c.abort();
 await assert.rejects(probeLayers(track,profile,none,c.signal),{name:'AbortError'});
 await assert.rejects(renderComparison(track,async(p,signal)=>signal.throwIfAborted(),c.signal),{name:'AbortError'});
});

const {calibration}=load('audio/layer-session');
const {measureBody,fitBody}=load('audio/body-analysis');
const {auditionProject}=load('audio/reference');
const zones=Array.from({length:8},(_,i)=>[i<4?0:1,72,110]);
const partials={start:[24,38,38],body:[[2,4,1],[3,0,0],[4,0,0]],tail:[[3,5,4],[2,0,0],[1,0,0]],zones,
  mix:[1,.8,.5],sustainMix:[1.2,.9,.7],trim:[.8,.7,.5]};
function enhanced(){
 const t=make();
 t.profile.recovery={...t.profile.recovery,body:[2,0,0],tail:[2.5,0,0],partials:structuredClone(partials)};
 t.track.enhancement=makeEnhancement(t.profile);
 return t;
}
test('stem auditions preserve the scheduled seed, generator and attenuation and never enter saved tracks',()=>{
 const {score,track}=enhanced();
 const opts={mode:'notes',selection:['pop'],seconds:.224,room:false,projectTiming:true};
 const first=path=>buildPlan(auditionProject(score,track,{...opts,path}),false,digest).events.find(e=>e.on);
 const blend=first('current');
 for(const stem of ['sampleStem','modelStem']){
  const e=first(stem);
  assert.equal(e.stem,stem);assert.deepEqual(e.stroke,blend.stroke);assert.deepEqual(e.touch,blend.touch);
  const reopened=parseProject(JSON.stringify(auditionProject(score,track,{...opts,path:stem})));
  assert(!buildPlan(reopened).events.find(e=>e.on).stem);
 }
 assert.equal(first('model').stroke.settings.physical.enabled,true);
 assert.equal(first('model').stroke.settings.blend,100);
 assert(!first('sample').stroke);
});
test('equal-touch probes and calibration stems use the same event, G2/98 stays unseen',()=>{
 const {track}=make(),sequence=path=>buildPlan(calibration(track,'pop',path)).events.filter(e=>e.on);
 const wet=sequence('current');
 assert.deepEqual(wet.map(e=>[e.key,e.velocity]),[[41,96],[45,96],[48,96],[45,78],[45,114],[42,96],[46,96]]);
 for(const path of ['sampleStem','modelStem']){
  const solo=sequence(path);assert.deepEqual(solo.map(e=>e.stroke),wet.map(e=>e.stroke));
  assert(solo.every(e=>e.stem===path));
 }
});
test('moving recovery survives serialization and stops exactly at sample and touch boundaries',()=>{
 const {track,score}=enhanced(),n=track.notes[0],initial=active(score);
 assert.equal(initial.autoH3,2.6);
 assert.deepEqual(active(parseProject(JSON.stringify(score))),initial);
 n.key=44;assert.equal(active(score).autoH3,initial.autoH3);
 n.key=45;assert.equal(active(score).autoH3,0);
 n.key=49;assert.equal(active(score),undefined);
 n.key=43;n.velocity=111;assert.equal(active(score),undefined);
 n.velocity=110;assert(active(score).autoMotion);
 n.protected=true;assert.equal(active(score),undefined);
 delete n.protected;track.enhancement.amount=0;assert.equal(active(score),undefined);
});
test('imported harmonic targets and region bounds reject invalid evidence',()=>{
 const {track}=enhanced();
 for(const corrupt of [p=>p.mix[1]=-1,p=>p.tail[2][1]=6.01,p=>p.zones[1][1]=105,
  p=>p.zones[2][2]=Infinity,p=>p.body[1]=[0],p=>p.trim[0]=1.8,p=>p.zones.pop(),p=>p.start[2]=0]){
  const e=structuredClone(track.enhancement);corrupt(e.recovery.partials);
  assert.throws(()=>readEnhancement(e),/layer measurement/);
 }
});
test('silence, mismatched stems and an isolated hole stay uncorrected',()=>{
 const {track}=make(),s=calibration(track,'pop','current'),rate=24000;
 const x=Float32Array.from({length:rate*3.5},(_,i)=>.1*Math.sin(i*.08)+.05*Math.sin(i*.67));
 const signal=v=>({left:v,right:v.map(x=>-x),rate});
 const zero=signal(new Float32Array(x.length)),a=signal(x);
 for(const clips of [[a,a,a,a],[a,a,zero,a],[zero,zero,zero,zero]]){
  const rows=measureBody(s,clips,zones);
  assert.equal(fitBody(rows),undefined);
  rows[0].evidence.residual=[[2,3,4,2],[2,3,4,2]];
  assert.equal(fitBody(rows),undefined);
 }
});
test('body recovery is causal, block invariant and retires in sustained and released voices',()=>{
 const {score}=enhanced(),c=active(score);
 for(const rate of [22050,44100,48000,96000])for(const mode of ['sample','model']){
  const voice=()=>new ContourVoice(rate,43,c,undefined,98,undefined,mode);
  const a=voice(),b=voice(),buf=new ContourBlock();
  const x=Float64Array.from({length:Math.ceil(.36*rate)},(_,i)=>.08*Math.sin(2*Math.PI*294*i/rate));
  const y=x.map(v=>a.process(v));
  let i=0;
  while(i<x.length){
   const count=Math.min(i%2?128:73,x.length-i);
   buf.data.set(x.subarray(i,i+count));b.processBlock(buf,count);
   for(let j=0;j<count;j++)assert.equal(buf.data[j],y[i+j]);
   i+=count;
  }
  const dry=new ContourVoice(rate,43,{...c,autoMotion:0,autoBody:0,autoTail:0},undefined,98,undefined,mode);
  const baseline=x.map(v=>dry.process(v));
  assert.deepEqual(y.slice(0,Math.floor(rate*.013)),baseline.slice(0,Math.floor(rate*.013)));
  assert.deepEqual(y.slice(Math.ceil(rate*.314)),baseline.slice(Math.ceil(rate*.314)));
  assert.notDeepEqual(y,baseline);assert(y.every(v=>Number.isFinite(v)&&Math.abs(v)<.5));
  const silent=voice();for(let j=0;j<rate*.32;j++)assert.equal(silent.process(0),0);
 }
});
