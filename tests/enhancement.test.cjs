const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,patchId}=load('core/project');
const {presetDetail,validProfile,probeKey,profileKey}=load('audio/preset-profile');
const {analyzeEnhancement,enhancementProbes,recommendEnhancement}=load('audio/enhancement');
const patch=gm(33,'Finger Bass');
const zones={voices:2,loops:2,adjacent:true,changes:0};
function fixture(){
  const profile=(level)=>({
    level,attack:20,crest:7,envelope:[0,-2,-4,-4,-4,-4],
    frames:[0,1,2,3].map(i=>({level:-2*i,centroid:1300,texture:.12,width:.03,
      bands:[.5,.4,.3,.2,.1,.1,.1,.1,.08,.02,.01],harmonics:[.66,.35,.3,.22,.21,.17,0,0,0,0,0,0]}))
  });
  const detail={...zones,phase:1,repeat:1,releaseDb:-22};
  return [-30,-23,-17,-22,-24,-23,-23,-24].map((level,i)=>i<6?profile(level):{...profile(level),detail:{...detail}});
}

test('enhancement keys isolate released probes and retain the existing dry calibration cache',()=>{
  const probes=enhancementProbes(patch);
  assert.equal(probes.length,8);
  assert.equal(new Set(probes.map(probeKey)).size,8);
  assert.equal(probeKey(probes[0]),'45:48:420');
  const a=probes[6],id=profileKey('abc',patch,a);
  for(const off of [undefined,500])assert.notEqual(profileKey('abc',patch,{...a,releaseMs:off}),id);
  assert.notEqual(profileKey('def',patch,a),id);
  assert.notEqual(profileKey('abc',{...patch,program:34},a),id);
  assert.notEqual(enhancementProbes(gm(0,'Piano'))[0].key,probes[0].key);
});

test('release power, sign and repeatability remain distinguishable without storing waveforms',()=>{
  const rate=32000,left=Float32Array.from({length:rate},(_,i)=>i<rate*.56?.5:.05);
  const x={rate,left,right:left.map(v=>-v)},y={rate,left:x.right,right:x.left};
  const detail=presetDetail(x,y,560,zones);
  assert(Math.abs(detail.releaseDb+20)<.00001);
  assert.equal(detail.phase,-1);
  assert.equal(detail.repeat,-1);
  assert.equal(presetDetail(x,x,560,zones).repeat,1);
  const p={...fixture()[0],detail};
  assert(validProfile(p));
  for(const bad of [{phase:1.5},{releaseDb:Infinity},{loops:3},{changes:-2},{repeat:NaN}]){
    assert(!validProfile({...p,detail:{...detail,...bad}}));
  }
  assert(!('left' in detail||'right' in detail));
});

test('a static repeated acoustic sample gets restrained changes only where measured',()=>{
  const rows=fixture(),original=JSON.stringify(rows);
  const out=recommendEnhancement(patch,rows);
  assert(out.variation>0&&out.variation<=1);
  assert(out.contour.arcBody2>0&&out.contour.arcEnd4<0&&out.contour.impactTrim>0);
  assert(!out.contour.sheenLate&&!out.contour.brillianceLate);
  assert(Object.values(out.contour).every(x=>Math.abs(x)<=1.2));
  assert.equal(JSON.stringify(rows),original);
  for(const p of rows){
    p.attack=0;
    for(const f of p.frames){f.bands[9]=.65;f.harmonics[3]=0;}
  }
  const bright=recommendEnhancement(patch,rows);
  assert(bright.contour.sheenLate<0&&bright.contour.brillianceLate<0);
  assert(!bright.contour.impactTrim&&!bright.contour.arcEnd4);
});

test('synthesis, drums, unusual sounds, expressive samples and weak evidence keep their original character',()=>{
  const unchanged=r=>{ assert.deepEqual(r.contour,{});assert.equal(r.variation,0); };
  for(const p of [gm(38,'Synth Bass'),gm(33,'Analog Bass'),{...patch,isDrum:true},
    { ...patch,bankId:'a'.repeat(64),name:'Unlisted 01' }])unchanged(recommendEnhancement(p,fixture()));
  for(const edit of [r=>r[6].detail.repeat=.75,r=>r.slice(6).forEach(p=>p.detail.changes=4),
    r=>r.forEach(p=>p.frames[3].harmonics.fill(0)),r=>r[1]=null,r=>r[0].frames=[],
    r=>r.forEach(p=>p.frames[3].texture=.95),r=>r[0].frames[1].bands.fill(0),
    r=>r.slice(6).forEach(p=>p.detail.phase=-.5)]){
    const rows=fixture();edit(rows);unchanged(recommendEnhancement(patch,rows));
  }
});

test('worker jobs target one patch, memory follows immutable bank identity and failures never poison reuse',async()=>{
  const other=gm(34,'Pick Bass');
  const bank={id:'generaluser',name:'test',data:new Blob(['original']),presets:[patch,other]};
  let calls=0,failed=0;
  const worker=async(b,probes,signal)=>{
    calls++;
    assert.equal(b.presets.length,1);
    assert.equal(probes.length,8);
    assert(!signal.aborted);
    return {kind:'complete',stored:true,rendered:8,cached:0,failed,digest:'d'.repeat(64),
      rows:[{patch:b.presets[0],profiles:fixture()}]};
  };
  const run=(b,p=patch,signal=new AbortController().signal)=>analyzeEnhancement([b],p,signal,()=>{},worker);
  const first=await run(bank),next=await run(bank);
  assert.equal(calls,1);assert.equal(next.cached,8);assert.equal(next.rendered,0);
  assert.equal(first.patch,patchId(patch));assert.deepEqual(first.contour,next.contour);
  await run(bank,other);
  await run({...bank,data:new Blob(['changed'])});
  assert.equal(calls,3);
  assert.equal(bank.presets.length,2);
  await assert.rejects(run(bank,{...patch,bankId:'missing'}));
  await assert.rejects(run(bank,patch,AbortSignal.abort()));
  assert.equal(calls,3);
  const retry={...bank,data:new Blob(['failed'])};
  failed=8;
  await assert.rejects(run(retry));
  failed=0;
  await run(retry);
  assert.equal(calls,5);
});

const {BackgroundPass}=load('audio/shared-probes');
const {clearEnhancementCache,probeLayers,fitLayers}=load('audio/layer-analysis');
const {layerContext}=load('core/layer-recovery');
const {recallFit,rememberFit}=load('audio/layer-cache');
const {createProject}=load('core/project');
const {pcmWav}=load('export/wav');
const {PROFILE_VERSION}=load('audio/preset-profile');
const {abortable}=load('audio/abort');
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('identical dry work shares progress and cancellation detaches only the requesting editor',async()=>{
  const bank={id:'generaluser',name:'test',data:new Blob(['unchanged']),presets:[patch]};
  let renders=0,stopped=0,release,notify;
  const worker=async(b,probes,signal,progress)=>{
    renders++;
    signal.addEventListener('abort',()=>stopped++);
    notify=progress;
    await abortable(new Promise(resolve=>{release=resolve;}),signal);
    return {kind:'complete',stored:true,rendered:8,cached:0,failed:0,digest:'d'.repeat(64),
      rows:[{patch:b.presets[0],profiles:fixture()}]};
  };
  const run=(c,seen=[])=>analyzeEnhancement([bank],patch,c.signal,x=>seen.push(x),worker);
  const a=new AbortController(),b=new AbortController(),left=[],right=[];
  const one=run(a,left),two=run(b,right);
  await tick();notify('partial');a.abort();notify('ready');
  await assert.rejects(one,{name:'AbortError'});
  assert.equal(stopped,0);release();
  assert.equal((await two).rendered,8);
  assert.deepEqual(left,['partial']);assert.deepEqual(right,['partial','ready']);
  assert.equal((await run(b)).cached,8);
  assert.equal(renders,1);clearEnhancementCache();
  const three=run(b);
  await tick();b.abort();
  await assert.rejects(three,{name:'AbortError'});
  assert.equal(stopped,1);
  const four=run(new AbortController());
  await tick();release();await four;
  assert.equal(renders,3);
});

test('transport interrupts just one disposable pass, then resumes without blocking cancellation',async()=>{
  const gate=new BackgroundPass(),job=new AbortController();
  let passes=0;
  const render=async signal=>{
    if(++passes===1)return abortable(new Promise(()=>{}),signal);
    return 'result';
  };
  gate.pause(true);
  const task=gate.run(job.signal,render);
  await tick();assert.equal(passes,0);
  gate.pause(false);await tick();assert.equal(passes,1);
  gate.pause(true);await tick();assert.equal(passes,1);
  gate.pause(false);assert.equal(await task,'result');assert.equal(passes,2);
  await assert.rejects(gate.run(job.signal,async()=>{throw Error('real failure');}),/real failure/);
  gate.pause(true);
  const paused=gate.run(job.signal,render);
  job.abort();
  await assert.rejects(paused,{name:'AbortError'});
  gate.pause(false);await tick();
  assert.equal(passes,2);
});

function withSession(t){
  const before=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage'),items=new Map();
  Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{
    setItem:(k,v)=>items.set(k,v),getItem:k=>items.get(k)??null,removeItem:k=>items.delete(k)}});
  t.after(()=>{
    clearEnhancementCache();
    if(before)Object.defineProperty(globalThis,'sessionStorage',before);
    else delete globalThis.sessionStorage;
  });
  return items;
}
function layerFixture(){
  const track=createProject().tracks[0];
  track.instrument=gm(36,'Slap Bass 1');
  const profile={patch:patchId(track.instrument),confidence:.7,digest:'d'.repeat(64),
    metrics:{harmonicMotion:.03,velocityDistance:.03,sampleSetChanges:1,repeatCorrelation:.999},
    zones:Array.from({length:8},(_,i)=>[i<4?0:1,64,120])};
  return {track,profile};
}

test('repeated notes share four layer passes, stale bank, settings, zones, sample rate or version cannot reuse them',async t=>{
  const items=withSession(t),{track,profile}=layerFixture();
  const cancel=new AbortController(),other=new AbortController();
  const rate=24000;
  let renders=0;
  const render=async(_session,signal,seconds)=>{
    renders++;
    await tick();signal.throwIfAborted();
    const length=seconds*rate;
    return pcmWav([new Int16Array(length*2).buffer],rate,length);
  };
  const one=probeLayers(track,profile,render,cancel.signal,rate);
  const two=fitLayers(track,profile,render,other.signal,rate);
  await tick();cancel.abort();
  await assert.rejects(one,{name:'AbortError'});
  assert.deepEqual(await two,{cached:false,recovery:undefined});
  assert.equal(renders,4);
  const edited={...track,notes:[{id:'secret note',key:43,start:2,duration:456,velocity:72}]};
  const retry=(input,p,r=rate)=>fitLayers(input,p,async()=>{renders++;throw Error('cache miss');},other.signal,r);
  assert.deepEqual(await retry(edited,profile),{cached:true,recovery:undefined});
  assert.equal(renders,4);assert.equal(items.size,1);
  const entry=[...items.values()][0];
  assert(entry.includes(PROFILE_VERSION)&&entry.includes(profile.digest)&&entry.includes(profile.patch));
  assert(!entry.includes('secret note'));
  const zone=structuredClone(profile);zone.zones[1][1]=70;
  const different={...track,sound:{...track.sound,tone:track.sound.tone-1}};
  for(const args of [[track,zone],[track,{...profile,digest:'b'.repeat(64)}],[track,profile,48000],[different,profile]]){
    const before=renders;
    await assert.rejects(retry(...args),/cache miss/);
    assert.equal(renders,before+1);
  }
  assert.equal(await retry({...track,contour:{arcBody2:.5}},profile),undefined);
  clearEnhancementCache();assert.equal(items.size,0);
  await assert.rejects(retry(track,profile),/cache miss/);
});

test('session fits are bounded and checked against the live context and sample boundaries after reload',t=>{
  const items=withSession(t),{track,profile}=layerFixture();
  const p={start:[23,24,24],body:[[1,2,3],[1,1,1],[1,1,1]],tail:[[1,1,1],[2,1,1],[1,1,1]],
    mix:[1,.8,1],sustainMix:[1,.8,1],trim:[.5,.5,.5],zones:profile.zones};
  const value={kind:'pop',center:45,body:[2,0,0],tail:[1,0,0],partials:p,context:layerContext(track)};
  const get=()=>recallFit('key',track,'pop',45,profile.zones);
  for(let i=0;i<42;i++)rememberFit(String(i),value);
  rememberFit('key',value);
  const [id,body]=[...items.entries()][0];assert.equal(JSON.parse(body).length,32);
  assert.deepEqual(get(),{cached:true,recovery:value});
  const altered=structuredClone(profile.zones);altered[3][0]=1;
  assert.equal(recallFit('key',track,'pop',45,altered),undefined);
  assert.equal(recallFit('key',track,'pick',45,profile.zones),undefined);
  track.sound.tone--;assert.equal(get(),undefined);track.sound.tone++;
  value.partials.mix[1]=100;
  items.set(id,JSON.stringify([['key',value]]));assert.equal(get(),undefined);
  items.set(id,'garbled');assert.equal(get(),undefined);
  Object.defineProperty(globalThis,'sessionStorage',{configurable:true,get(){throw Error('private session');}});
  assert.equal(get(),undefined);
  assert.doesNotThrow(()=>rememberFit('key',value));
});

test('restoring an older profile keeps its response when applying current locks',()=>{
  const {makeEnhancement}=load('core/enhancement');
  const profile={summary:'Saved',patch:patchId(patch),digest:'e'.repeat(64),contour:{arcBody2:.2},variation:.4};
  for(const ms of [undefined,5,45]){
    const saved=makeEnhancement({...profile,metrics:ms===undefined?undefined:{attackMs:ms}},73,'faithful');
    const restored=makeEnhancement({...saved,enabled:false},73,'faithful',['contour.sheenLate']);
    assert.deepEqual(restored,saved);
    const locked=makeEnhancement(saved,73,'faithful',['panel:Shaping']);
    assert.equal(locked.response,undefined);assert.equal(locked.variation,0);assert.deepEqual(locked.contour,{});
  }
});

test('first audition policy uses the verified preset, not the user-facing name or a copy of the bank',()=>{
  const {preservesOriginal,verifiedPreset}=load('audio/enhancement');
  const digest='9'.repeat(64),muted={...gm(28,'Muted Guitar'),bankId:digest};
  const source={id:digest,name:'verified',data:new Blob(['original']),presets:[muted]};
  const live={bank:source,digest,workerUrl:'/assets/preset-worker-Abcdef12.js'};
  const alias={...muted,name:'Steel Guitar'};
  assert(!preservesOriginal(alias));
  assert(preservesOriginal(verifiedPreset(source,alias,live)));
  for(const candidate of [undefined,{...live,digest:''},{...live,digest:'a'.repeat(64)},
    {...live,bank:{...source,presets:[]}}, {...live,bank:{...source,data:source.data.slice()}},
    {...live,bank:{...source,id:'generaluser'}}])assert.equal(verifiedPreset(source,muted,candidate),undefined);
  assert.equal(verifiedPreset(source,patch,live),undefined);
  for(const name of ['Muted bass','Warm pad','Synth Bass 1','Dark Piano','Distortion Guitar']){
    const instrument=gm(34,name),result=recommendEnhancement(instrument,fixture());
    assert(preservesOriginal(instrument));
    assert.deepEqual(result.contour,{});assert.equal(result.confidence,0);assert.equal(result.variation,0);
  }
  assert(!preservesOriginal(patch));
});

test('verified disk hits require the production bundle, live bytes and a complete set of held and release profiles',async t=>{
  const storage=load('storage/preset-cache'),digest='b'.repeat(64);
  const bank={id:'generaluser',name:'verified',data:new Blob(['original']),presets:[patch]};
  const workerFile='preset-worker-AbcdE123.js';
  const live={bank,digest,workerUrl:'/assets/'+workerFile};
  const expected=enhancementProbes(patch).map(p=>profileKey(digest,patch,p,PROFILE_VERSION+'/'+workerFile));
  const profiles=fixture();
  const response={kind:'complete',digest,stored:true,failed:0,rendered:8,cached:0,rows:[{patch,profiles}]};
  const original=storage.readProfiles;
  t.after(()=>{storage.readProfiles=original;clearEnhancementCache();});
  const run=async(verified,read,expectedCalls,signal=new AbortController().signal)=>{
    clearEnhancementCache();
    let calls=0;
    storage.readProfiles=read;
    const r=await analyzeEnhancement([bank],patch,signal,()=>{},async()=>{calls++;return response;},verified);
    assert.equal(calls,expectedCalls);
    assert.equal(r.cached,calls?0:8);
    assert.deepEqual(r.contour,recommendEnhancement(patch,profiles).contour);
  };
  const lookup=async keys=>new Map(expected.filter(k=>keys.includes(k)).map((k,i)=>[k,profiles[i]]));
  await run(live,lookup,0);
  await run({...live,workerUrl:'/src/preset-worker.ts'},lookup,1);
  await run({...live,workerUrl:'/assets/preset-worker-An0th3r0.js'},lookup,1);
  await run({...live,bank:{...bank,data:bank.data.slice()}},lookup,1);
  await run(undefined,lookup,1);
  await run(live,async()=>{throw Error('Storage disabled')},1);
  await run(live,async()=>new Map(),1);
  for(const invalid of [undefined,null,{...profiles[6],detail:undefined},{...profiles[6],attack:NaN}]){
    await run(live,async keys=>(await lookup(keys)).set(expected[6],invalid),1);
  }
  const cancel=new AbortController();
  await assert.rejects(run(live,async keys=>{cancel.abort();return lookup(keys);},0,cancel.signal),{name:'AbortError'});
});
