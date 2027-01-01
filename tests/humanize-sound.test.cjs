const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,makeTrack,makeNote,patchId,createProject,PPQ}=load('core/project');
const {INSTRUMENT_REVISION,readInstrumentProfile}=load('core/instrument-profile');
const {enhancementFor,readEnhancement}=load('core/enhancement');
const {reviewSound,wholeSoundAllowed,reviewBalance}=load('audio/humanize-analysis');
const {applyBalance}=load('core/balance-mix');
const {pcmWav}=load('export/wav');
const digest='a'.repeat(64),rate=48000;
const original=gm(33,'Finger Bass');
const candidate={...gm(33,'Fingered Bass'),bankId:'b'.repeat(64)};
const noop=()=>{};
const signal=new AbortController().signal;
const ids=t=>new Set(t.notes.map(n=>n.id));
const bank=patch=>({id:patch.bankId??'generaluser',name:patch.name,size:4,presets:[patch],data:new Blob(['bank'])});
function profile(patch,attackMs=20){
  const regions=Array.from({length:6},(_,i)=>({
    key:43+3*i,firstKey:42+3*i,lastKey:44+3*i,velocity:88,low:1,high:127,
    voices:1,loops:1,root:43,stretch:0,level:-20,crest:7,attackMs,decayDb:-3,releaseDb:-35,
    centroid:800,texture:.12,harmonics:[.32,.08,.07,0,0,.03],motion:.04,width:.15,phase:.89,repeat:1,
    pitchSpan:3,deviation:1,body:true,strike:false,confidence:.85
  }));
  return readInstrumentProfile({version:1,revision:INSTRUMENT_REVISION,digest:patch.bankId??digest,
    patch:patchId(patch),rate,family:'bass',regions});
}
function dry(patch,repeat=1){
  const profiles=[-30,-23,-17,-22,-24,-23,-23,-24].map((level,i)=>({
    level,attack:20,crest:7,envelope:[0,-2,-4,-4,-4,-4],
    frames:[0,1,2,3].map(j=>({level:-2*j,centroid:1300,texture:.12,width:.03,
      bands:[.5,.4,.3,.2,.1,.1,.1,.1,.08,.02,.01],harmonics:[.66,.35,.3,.22,.21,.17,0,0,0,0,0,0]})),
    ...(i>=6&&{detail:{voices:2,loops:2,adjacent:true,changes:0,phase:1,repeat,releaseDb:-22}})
  }));
  return {digest:patch.bankId??digest,rows:[{patch,profiles}],cached:0,rendered:8,stored:false,failed:0};
}
// Fixed calibration tones exercise level comparisons and silent renders.
function probe(amplitude,hz=440){
  const frames=rate/2;
  const samples=Int16Array.from({length:frames*2},(_,i)=>amplitude*Math.sin(Math.floor(i/2)*hz*2*Math.PI/rate));
  return pcmWav([samples.buffer],rate,frames);
}
function setup(alternative){
  const t={...makeTrack(original),intelligence:{version:1,mode:'natural',profile:profile(original,108)},
    notes:[43,46,43].map((key,i)=>makeNote(key,i*PPQ,PPQ,88))};
  const p={...createProject(),bpm:120,tracks:[t]};
  const banks=[bank(original),...(alternative?[bank(alternative)]:[])];
  const engine={profileBanks:banks,generalDigest:digest,voiceContext:{sampleRate:rate},
    renderProbe:async project=>probe(2000,project.tracks[0].instrument.bankId?800:440)};
  const urls={instrument:'instrument',zones:'zones',check:'check',analyze:async b=>dry(b.presets[0])};
  const run=(whole=true,selection=ids(t),token=signal)=>reviewSound(p,t,selection,whole,banks,engine,urls,token,noop);
  return {p,t,banks,engine,urls,run};
}

test('empty scope has no work and smaller scopes use only authenticated current response',async()=>{
  const {p,t,banks,run,engine,urls}=setup(candidate),saved=JSON.stringify(p);
  let jobs=0;
  urls.analyze=engine.renderProbe=()=>{jobs++;throw Error('outside selection');};
  assert.deepEqual(await run(true,new Set()),{id:t.id,reasons:[]});
  for(const scope of [[false,ids(t)],[true,new Set([t.notes[0].id])],[false,new Set([t.notes[0].id])]]){
    const review=await run(...scope);
    assert.deepEqual(review.profile,t.intelligence.profile);
    assert.equal(review.alternative,undefined);
    assert.equal(review.enhancement,undefined);
  }
  assert.equal(jobs,0);
  assert.equal(JSON.stringify(p),saved);
  banks[0].presets=[];
  assert.equal((await run()).profile,undefined);
  await assert.rejects(run(true,ids(t),AbortSignal.abort()),{name:'AbortError'});
});

test('one approved or labelled note, parked setting or active controller holds the whole instrument',async()=>{
  const {t,urls,run}=setup();
  let calls=0;
  urls.analyze=()=>{calls++;throw Error('unexpected');};
  assert.ok(wholeSoundAllowed(t));
  for(const stamp of [{protected:true},{autoKept:{}},{autoHold:true},{actions:{}},{writtenDynamic:true},
    {writtenControl:true},{articulation:'normal'},{rebuilt:{}},{contour:{impactTrim:.5}}]){
    assert.equal(wholeSoundAllowed({...t,notes:[{...t.notes[0],...stamp},...t.notes.slice(1)]}),false);
  }
  const lane=[{parameter:'expression',tick:0,value:100,curve:'step'},
    {parameter:'expression',tick:PPQ,value:50,curve:'linear'}];
  for(const state of [{variation:{}},{modelling:{}},{articulation:{}},{enhancement:{enabled:false}},
    {enhancement:{enabled:true}},{musician:{}},{contour:{}},{automation:lane},
    {sound:{...t.sound,tone:55}},{intelligence:{decisions:[{choice:'written'}]}},
    {intelligence:{enabled:false}},{intelligence:{enhancement:false}},{instrument:gm(32,'Synth Bass')}]){
    assert.equal(wholeSoundAllowed({...t,...state}),false);
  }
  t.notes[1].protected=true;
  const review=await run();
  assert.ok(review.profile);
  assert.equal(calls,0);
  assert.equal(review.enhancement,undefined);
});

test('measured Enhance remains editable and deterministic, and never enables a new physical layer',async()=>{
  const {p,t,run}=setup(),saved=JSON.stringify(p);
  const review=await run(),e=review.enhancement;
  assert.ok(e.contour.arcEnd4&&e.contour.impactTrim);
  assert.equal(e.variation,0);
  assert.doesNotMatch(e.summary,/repeat/);
  assert.deepEqual(readEnhancement(e),e);
  const chosen={...t,enhancement:e};
  const note={...t.notes[0],actions:{attack:'soft'}};
  const gains=enhancementFor(chosen,note,undefined,1,digest);
  assert.ok(gains.arcEnd4<0&&gains.impactTrim>0);
  assert.deepEqual(gains,enhancementFor(chosen,note,undefined,-1,digest));
  assert.equal(enhancementFor(chosen,note,undefined,1,'c'.repeat(64)),undefined);
  assert.equal(chosen.modelling,undefined);
  assert.equal(wholeSoundAllowed(chosen),false);
  assert.equal(JSON.stringify(p),saved);
  assert.deepEqual((await run()).enhancement,e);
});

test('short, varied and stale samples do not get inappropriate sustain processing',async()=>{
  const short=setup();
  short.t.notes.forEach(n=>n.duration=PPQ/8);
  assert.deepEqual(Object.keys((await short.run()).enhancement.contour),['impactTrim']);
  const varied=setup();
  varied.urls.analyze=async b=>dry(b.presets[0],.72);
  assert.equal((await varied.run()).enhancement,undefined);
  const stale=setup();
  stale.urls.analyze=async b=>({...dry(b.presets[0]),digest:'f'.repeat(64)});
  assert.equal((await stale.run()).enhancement,undefined);
  const stopped=setup(),job=new AbortController();
  stopped.urls.analyze=async()=>{job.abort();return dry(original);};
  await assert.rejects(stopped.run(true,ids(stopped.t),job.signal),{name:'AbortError'});
});

test('automatic comparison rerenders a stronger equivalent only after verifying every played pitch and velocity',async ctx=>{
  const before=global.Worker;
  ctx.after(()=>{if(before===undefined)delete global.Worker;else global.Worker=before;});
  let closed=0,probes=0,checks=0,gap=false;
  global.Worker=class {
    postMessage(data){
      let reply;
      if(data.type==='zones'){
        checks++;
        reply=data.notes.map(({velocity})=>gap?(velocity<87?{low:1,high:86}:{low:88,high:127}):{low:1,high:127});
      }else{
        probes++;
        reply={profile:profile(data.patch)};
      }
      queueMicrotask(()=>this.onmessage({data:reply}));
    }
    terminate(){closed++;}
  };
  const foreign=setup({...candidate,name:'Jazz Bass'});
  assert.equal((await foreign.run()).alternative,undefined);
  assert.equal(probes,0);
  const equivalent=setup(candidate);
  equivalent.t.intelligence.profile=profile(original);
  assert.equal((await equivalent.run()).alternative,undefined);
  const sparse=setup(candidate);
  sparse.t.intelligence.profile=profile(original);
  sparse.t.intelligence.profile.regions[1].high=85;
  assert.equal((await sparse.run()).alternative,undefined,'Coverage alone is not an acoustic improvement');
  assert.equal(checks,0);
  const complete=setup(candidate);
  const result=await complete.run();
  assert.equal(result.alternative.option.id,patchId(candidate));
  assert.equal(result.alternative.profile.digest,candidate.bankId);
  assert.equal(result.alternative.enhancement.digest,candidate.bankId);
  assert.equal(result.enhancement.digest,digest);
  assert.equal(checks,1);
  const silent=setup(candidate);
  silent.engine.renderProbe=async p=>probe(p.tracks[0].instrument.bankId?0:2000);
  assert.equal((await silent.run()).alternative,undefined);
  gap=true;
  const missing=setup(candidate);
  let renders=0;
  missing.engine.renderProbe=()=>{renders++;throw Error('unexpected');};
  assert.equal((await missing.run()).alternative,undefined);
  assert.equal(renders,0);
  assert.equal(checks,3);
  assert.equal(closed,probes+checks);
});

test('balance uses held stems as references, retaining existing automation, accepted and custom levels',async()=>{
  const {p,t}=setup();
  p.tracks.push(...Array.from({length:4},()=>setup().t));
  const [lead,held,automated,custom,approved]=p.tracks;
  held.notes[0].protected=true;
  automated.automation=[{tick:0,value:50,parameter:'volume',curve:'step'}];
  custom.sound.volume=92;
  approved.balance={version:1,original:72,applied:80,role:'bass'};
  const saved=JSON.stringify(p);
  let renders=0;
  const engine={renderProbe:async song=>{
    renders++;
    return probe(song.tracks.filter(o=>!o.muted).reduce((a,o)=>a+(o.id===t.id?100:1800)*o.sound.volume/80,0));
  }};
  assert.deepEqual(await reviewBalance(p,engine,new Set([lead.id]),signal,noop),[]);
  assert.equal(renders,0);
  const rows=await reviewBalance(p,engine,new Set(),signal,noop);
  assert.ok(renders>=7);
  assert.equal(rows.length,1);
  assert.equal(rows[0].id,t.id);
  assert.ok(rows[0].to>80);
  const accepted=applyBalance(p,rows);
  assert.deepEqual(accepted.tracks.slice(1),p.tracks.slice(1));
  assert.equal(JSON.stringify(p),saved);
  await assert.rejects(reviewBalance(p,engine,new Set(),AbortSignal.abort(),noop),{name:'AbortError'});
});
