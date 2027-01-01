const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,makeTrack,createProject,parseProject,patchId}=load('core/project');
const {INSTRUMENT_REVISION,readInstrumentProfile,profileFor,regionFor,sampleContour}=load('core/instrument-profile');
const {analyzeInstrument,instrumentCacheKey}=load('audio/instrument-analysis');
const {initialProbes,refineProbes,pitchMovement,passesComparison}=load('audio/instrument-probes');
const {clearProfiles}=load('storage/preset-cache');
const patch=gm(33,'Finger Bass'),digest='a'.repeat(64),rate=48000;
const row={key:43,firstKey:42,lastKey:44,velocity:88,low:64,high:96,
  voices:1,loops:1,root:43,stretch:0,level:-20,crest:7,attackMs:5,decayDb:-3,releaseDb:-35,
  centroid:800,texture:.12,harmonics:[.32,.08,.07,0,0,.03],motion:.04,width:.15,phase:.89,repeat:1,
  pitchSpan:3,deviation:1,body:true,strike:false,confidence:.85};
const fixture=()=>readInstrumentProfile({version:1,revision:INSTRUMENT_REVISION,digest,patch:patchId(patch),rate,
  family:'bass',regions:Array.from({length:6},(_,i)=>({...row,key:43+3*i,firstKey:42+3*i,lastKey:44+3*i}))});
const track=()=>({...makeTrack(patch),intelligence:{version:1,mode:'natural',profile:fixture()}});
const note={id:'n',start:0,duration:960,velocity:90,key:43};

test('a saved profile has a version, exact address, authenticated bank, specified clock and family',()=>{
  const t=track(),p=fixture(),project=createProject();
  project.tracks=[t];
  const restored=parseProject(JSON.stringify(project)).tracks[0];
  assert.deepEqual(profileFor(restored,digest,rate),p);
  assert.equal(profileFor(t,'b'.repeat(64),rate),undefined);
  assert.equal(profileFor(t,digest,44100),undefined);
  assert.equal(profileFor({...t,instrument:{...patch,program:34}}),undefined);
  assert.equal(profileFor({...t,modelling:{override:'bowed'}}),undefined);
  const external={...patch,bankId:digest};
  t.instrument=external;
  t.intelligence.profile.patch=patchId(external);
  assert(profileFor(t,'b'.repeat(64),rate));
  assert.equal(readInstrumentProfile({...t.intelligence.profile,digest:'b'.repeat(64)}),undefined);
  const candidate={...p,summary:'ignored',audio:[1,2],confidence:0,regions:p.regions.map(r=>({...r,pcm:[42]}))};
  assert.deepEqual(readInstrumentProfile(candidate),p);
});

test('damaged, oversized and future profiles fail closed and the score survives',()=>{
  const p=fixture();
  for(const x of [{version:2},{revision:'legacy'},{rate:NaN},{digest:'z'.repeat(64)},{patch:'generaluser:0:1:0:200'},
    {family:'unknown'},{regions:[row,row]},{regions:Array(25).fill(row)},{regions:[]}])
    assert.equal(readInstrumentProfile({...p,...x}),undefined);
  for(const r of [{low:90},{lastKey:42},{lastKey:90},{high:87},{motion:NaN},{harmonics:Array(6)},
    {harmonics:[1]},{phase:Infinity},{loops:2},{strike:true},{velocity:42.5}]){
    assert.equal(readInstrumentProfile({...p,regions:[{...row,...r}]}),undefined);
  }
  const project=createProject();
  project.tracks=[track()];
  project.tracks[0].intelligence.profile.revision='old';
  assert.equal(parseProject(JSON.stringify(project)).tracks[0].intelligence.profile,undefined);
});

test('registered rectangles and authorship checks prevent broad contour transfer',()=>{
  const p=fixture(),t=track(),apply=(n=note,duration=500)=>sampleContour(p,n,1,t,duration);
  assert.equal(regionFor(p,42,96),p.regions[0]);
  for(const [k,v] of [[41,90],[42,97],[43,63],[43.5,90],[42,NaN]])assert.equal(regionFor(p,k,v),undefined);
  assert.deepEqual(Object.keys(apply()),['arcEnd2','arcEnd3']);
  assert.equal(apply(note,310),undefined);
  assert.equal(sampleContour(p,note,1,t),undefined);
  for(const m of [{protected:true},{contour:{}},{actions:{}},{autoHold:true},{fingerprint:{}},{articulation:'slap'}]){
    assert.equal(apply({...note,...m}),undefined);
  }
  for(const key of ['enabled','enhancement']){
    t.intelligence[key]=false;
    assert.equal(apply(),undefined);
    delete t.intelligence[key];
  }
  p.regions[0].motion=.3;
  assert.equal(apply(),undefined);
  Object.assign(p.regions[0],{body:false,strike:true});
  assert.equal(sampleContour(p,note,0,t,400),undefined);
  assert.deepEqual(apply(),{impactTrim:-.8});
  p.regions[0].repeat=.83;
  assert.equal(apply(),undefined);
});

test('bounded refinement prioritizes the opposite side of a resolved layer edge',()=>{
  const probes=initialProbes('bass',false);
  const more=refineProbes(probes,[row],false);
  assert(more.length&&more.length+probes.length<=24);
  assert(more.some(r=>r.key===43&&r.velocity===97));
  assert(more.some(r=>r.key===43&&r.velocity===63));
  assert.deepEqual(more,refineProbes(probes,[row],false));
});

test('dry comparisons reject absent, excessive and tail-changing interventions',()=>{
  const left=Float32Array.from({length:rate},(_,i)=>.3*Math.sin(2*Math.PI*440*i/rate));
  const dry={left,right:left,rate};
  const trial=fn=>{const left=dry.left.map((x,i)=>x*fn(i/rate));return {left,right:left,rate};};
  const pitch=pitchMovement(dry,69,[1,0,0,0,0,0]);
  assert(pitch.pitchSpan>=0&&pitch.pitchSpan<.02);
  assert.equal(pitch.deviation,-1);
  assert.equal(passesComparison(dry,dry,69,true),false);
  assert.equal(passesComparison(dry,trial(x=>x<.013?.94:1),69,true),true);
  assert.equal(passesComparison(dry,trial(x=>x<.013?.65:1),69,true),false);
  assert.equal(passesComparison(dry,trial(x=>x<.013||x>.42?.94:1),69,true),false);
});

test('probe cache namespaces include immutable bank, preset address, rate, family and worker',()=>{
  const job={digest,patch,rate,family:'bass'};
  const key=instrumentCacheKey(job,'worker.js');
  for(const x of [{digest:'b'.repeat(64)},{rate:44100},{family:'electric'},{patch:{...patch,bankLSB:2}}])
    assert.notEqual(instrumentCacheKey({...job,...x},'worker.js'),key);
  assert.notEqual(instrumentCacheKey(job,'worker2.js'),key);
});

test('immutable bank jobs share work, isolate returned data, respect eviction and stop disposed requests',async t=>{
  const before=globalThis.Worker;
  t.after(()=>{globalThis.Worker=before;});
  let starts=0,stops=0;
  globalThis.Worker=class {
    postMessage(){
      starts++;
      this.timer=setTimeout(()=>{
        this.onmessage({data:{progress:{stage:'sampling',done:1,total:1,cached:false}}});
        this.onmessage({data:{profile:fixture()}});
      },8);
    }
    terminate(){clearTimeout(this.timer);stops++;}
  };
  const bank={id:'generaluser',data:new Blob(['mock']),presets:[patch]};
  const device={profileBanks:[bank],generalDigest:digest,voiceContext:{sampleRate:rate}};
  const a=new AbortController(),b=new AbortController();
  const run=(s=a.signal,progress)=>analyzeInstrument(track(),device,'instrument-worker.ts',s,progress);
  const first=run(b.signal),second=run();
  b.abort();
  await assert.rejects(first,{name:'AbortError'});
  const p=await second;
  assert.equal(starts,1);
  p.regions[0].velocity=1;
  let event;
  assert.deepEqual(await run(a.signal,e=>event=e),fixture());
  assert(event.cached);
  await clearProfiles().catch(()=>{});
  await run();
  assert.equal(starts,2);
  bank.data=new Blob(['changed']);
  const pending=run();
  await new Promise(resolve=>setTimeout(resolve,1));
  a.abort();
  await assert.rejects(pending,{name:'AbortError'});
  assert.equal(stops,3);
  assert.equal(starts,3);
});
