// Run from the Studio root. Use the same output folders in successive runs.
// node tests/rc642-phrases.cjs studio-source-root raw-wav-dir Listening rc633|rc64|candidate
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {pathToFileURL}=require('node:url'),{createRequire}=require('node:module');
const assert=require('node:assert/strict');
const [rootArg,rawArg,targetArg,stage]=process.argv.slice(2);
const variants={rc633:['01-Natural','02-Expressive'],rc64:['03-Velocity'],candidate:['04-Gestures','05-Complete']};
if(!Object.hasOwn(variants,stage))throw Error('Choose rc633, rc64 or candidate');
const root=path.resolve(rootArg),raw=path.resolve(rawArg),target=path.resolve(targetArg);
const load=createRequire(path.join(root,'package.json'));
for(const dir of [raw,...['Data','Projects','Audio'].map(x=>path.join(target,x))])fs.mkdirSync(dir,{recursive:true});
const save=(name,data)=>fs.writeFileSync(path.join(target,name+'.json'),JSON.stringify(data,null,2)+'\n');
const digest=fp=>crypto.createHash('sha256').update(fs.readFileSync(path.join(root,fp))).digest('hex');
const cache=fs.mkdtempSync(path.join(os.tmpdir(),'schreger-phrases-'));
// Original diagnostic exercises. [onset in quarter notes, MIDI pitch(es), written length].
// Within each part attacks start at the same velocity to expose changes made by each stage.
const phrases={
 Violin:[40,92,[[0,67,1.48],[1.5,71,.48],[2,72,.99],[3,74,1],[4,77,3.35],[8,76,.75],[8.75,74,.72],[9.5,69,1.44],[11,71,.49],[11.5,72,1.45],[13,67,2.52]]],
 Flute:[73,84,[[0,74,.99],[1,76,1.5],[2.5,79,1.48],[4,83,2.34],[6.5,81,.69],[8,76,1],[9,77,1.98],[11.75,74,3.72]]],
 Brass:[56,98,[[0,60,.55],[1,60,.38],[1.5,64,.46],[2,67,1.9],[4,72,2.45],[7,69,.55],[8,67,.55],[9,65,.92],[10,64,.96],[11,62,.91],[12,60,3.18]]],
 Bass:[33,86,[[0,38,.78],[1,38,.35],[1.5,45,.38],[2,41,.82],[3,43,.48],[3.5,45,.35],[4,36,1.3],[5.5,43,.41],[6,41,.68],[7,36,.57],[8,34,1.49],[9.5,36,.48],[10,38,.92],[11,38,.33],[11.5,45,.38],[12,38,2.65]]],
 Guitar:[24,89,[[0,52,.49],[.5,59,.49],[1,64,.99],[2,65,.49],[2.5,67,1.25],[4,[52,59,64],1.2],[5.5,64,.39],[6,62,.86],[7,59,.5],[8,57,.49],[8.5,60,.48],[9,64,.48],[9.5,65,1.3],[11,62,.87],[12,[52,59,64],2.65]]],
 Piano:[0,115,[[0,[48,55,64],1.41],[1.5,67,.45],[2,69,.92],[3,71,.95],[4,[50,57,72],1.3],[5.5,74,.4],[6,72,1.29],[8,[53,60,69],1.28],[9.5,67,.43],[10,65,.95],[11,64,.8],[12,[48,55,62,64],2.88]]]
};
async function init(){
 const Native=AudioContext;
 window.AudioContext=class extends Native {constructor(o){super({...o,sampleRate:48000});}};
 const {AudioEngine}=await import('/src/audio/engine.ts');
 document.body.innerHTML='<button>Start audio</button>';
 document.querySelector('button').onclick=()=>{window.running=AudioEngine.create()};
}
async function fixture({part,spec,source}){
 const engine=await window.running;
 const {createProject,makeTrack,makeNote,parseProject,PPQ}=await import('/src/core/project.ts');
 if(source)return (window.base=parseProject(JSON.stringify(source)));
 const {withInterpretation}=await import('/src/core/intelligence.ts');
 const {analyzeInstrument}=await import('/src/audio/instrument-analysis.ts');
 const {default:workerUrl}=await import('/src/audio/instrument-worker.ts?worker&url');
 const [program,velocity,events]=spec;
 const presets=engine.library.find(b=>b.id==='generaluser').presets;
 const patch=presets.find(p=>!p.isDrum&&!p.bankMSB&&!p.bankLSB&&p.program===program);
 if(!patch)throw Error('Missing preset '+part);
 const t=withInterpretation(makeTrack(patch),'natural');
 t.id=part.toLowerCase();t.name=part;
 // Hold the optional string layer off to isolate the preset and actions.
 t.intelligence.autoStrings=false;
 for(const [at,key,len] of events)for(const pitch of [key].flat()){
    const n=makeNote(pitch,Math.round(at*PPQ),Math.round(len*PPQ),velocity);
    t.notes.push({...n,id:t.id+'-'+t.notes.length,entryVelocity:'authored',entryDuration:'authored'});
 }
 const profile=await analyzeInstrument(t,engine,workerUrl,AbortSignal.timeout(90000));
 if(!profile)throw Error('No profile for '+part);
 t.intelligence.profile=profile;
 const score={...createProject(),name:part+' study',seed:64231,bars:4,bpm:120,masterVolume:32,tracks:[t]};
 return (window.base=parseProject(JSON.stringify(score)));
}
async function version({label}){
 const engine=await window.running;
 const {parseProject}=await import('/src/core/project.ts');
 const {withInterpretation}=await import('/src/core/intelligence.ts');
 const {interpretPhrase}=await import('/src/core/phrase-performance.ts');
 const {actionLabel}=await import('/src/core/articulation.ts');
 const base=window.base,t=base.tracks[0],fingerprint=JSON.stringify(base);
 const clean=p=>parseProject(JSON.stringify(p));
 let p=base,rows=[],options,diagnosis,checkRestore;
 const start=performance.now();
 if(label==='01-Natural'||label==='02-Expressive'){
  if(label==='02-Expressive')p={...base,tracks:[withInterpretation(t,'expressive')]};
  rows=interpretPhrase(p,p.tracks[0],engine.generalDigest,48000);
 }else{
  const {reconstructScore,naturalOptions}=await import('/src/core/reconstruct-score.ts');
  const {approveReconstruction,bakeReconstruction,restoreRebuilt}=await import('/src/core/reconstruction.ts');
  const velocities=label==='03-Velocity',gestures=label==='04-Gestures';
  if(velocities)p={...base,tracks:[{...t,intelligence:{...t.intelligence,performance:false,enhancement:false}}]};
  options={...naturalOptions,velocity:!gestures,articulation:!velocities,expression:!velocities};
  const proposal=reconstructScore(p,options);
  diagnosis=proposal[0].diagnosis;
  rows=proposal[0].notes;
  if(gestures){
    rows=rows.filter(n=>n.actions).map(({id,actions,reason})=>({id,actions,reason}));
    proposal[0].notes=rows;
    // Unchanged notes retain only measured preset treatment under this ablation.
    p={...p,tracks:[{...t,intelligence:{...t.intelligence,performance:false}}]};
  }
  p=approveReconstruction(p,proposal);
  if(!velocities){
    p=clean(bakeReconstruction(p,undefined,true));
    const restored=restoreRebuilt(p.tracks[0]);
    checkRestore=JSON.stringify(restored.notes.map(n=>[n.id,n.key,n.start,n.duration,n.velocity,n.actions]))===
      JSON.stringify(t.notes.map(n=>[n.id,n.key,n.start,n.duration,n.velocity,n.actions]));
  }
 }
 if(JSON.stringify(base)!==fingerprint)throw Error('Modified original score');
 p=clean({...p,name:t.name+' · '+label});
 return {p,options,diagnosis,checkRestore,rows:rows.map(r=>({...r,...(r.actions&&{label:actionLabel(r.actions)})})),elapsedMs:performance.now()-start};
}
async function render(p){
 const engine=await window.running;
 const {parseProject}=await import('/src/core/project.ts');
 const {buildPlan,attackVelocity}=await import('/src/audio/plan.ts');
 const {activeStroke,replacesSample}=await import('/src/audio/articulation.ts');
 const {realizePhrase}=await import('/src/core/phrase-performance.ts');
 const {actionLabel}=await import('/src/core/articulation.ts');
 p=parseProject(JSON.stringify(p));
 const json=JSON.stringify(p),noteMap=new Map(),events=[];
 const rate=engine.voiceContext.sampleRate;
 const plan=buildPlan(p,false,engine.generalDigest,(ev,n)=>noteMap.set(ev,n.id),rate);
 const track=realizePhrase(p,p.tracks[0],engine.generalDigest,rate);
 const byId=new Map(track.notes.map(n=>[n.id,n]));
 for(const e of plan.events){
   if(e.control||e.companion)continue;
   const note=noteMap.get(e),n=byId.get(note);
   const model=!!activeStroke(e.stroke);
   events.push({note,key:e.key,on:e.on,time:e.time,velocity:attackVelocity(e),voice:e.lane,
     ...(e.on&&{model,replaced:model&&replacesSample(e.stroke),actions:n?.actions,label:n?.actions&&actionLabel(n.actions),swell:n?.swell,contour:e.touch?.contour,gesture:e.touch?.gesture})});
 }
 const planTimes=[];
 for(let run=0;run<13;run++){
   const tick=performance.now();const other=buildPlan(p,false,engine.generalDigest,undefined,rate);
   planTimes.push(performance.now()-tick);
   if(other.events.length!==plan.events.length||other.events.some((e,i)=>e.key!==plan.events[i].key||e.time!==plan.events[i].time||attackVelocity(e)!==attackVelocity(plan.events[i])))
     throw Error('Unstable scheduling');
 }
 const start=performance.now();
 const wav=await engine.renderWav(p,AbortSignal.timeout(180000),()=>{});
 if(JSON.stringify(p)!==json)throw Error('Score changed during export');
 const ms=performance.now()-start;
 const audio=await new Promise((ok,fail)=>{
   const reader=new FileReader();reader.onload=()=>ok(reader.result);reader.onerror=()=>fail(reader.error);reader.readAsDataURL(wav);
 });
 return {events,rate,duration:plan.end,planTimes,ms,audio};
}
(async()=>{
 const {createServer}=await import(pathToFileURL(load.resolve('vite')));
 const server=await createServer({root,configFile:false,cacheDir:cache,logLevel:'error',optimizeDeps:{include:['spessasynth_lib','spessasynth_core']},
  server:{host:'127.0.0.1',port:0,hmr:false,fs:{allow:[root,cache,fs.realpathSync(path.join(root,'node_modules'))]}}});
 let browser;
 try{
  await server.listen();
  browser=await load('playwright-core').chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--disable-dev-shm-usage']});
  const manifest={stage,version:load('./package.json').version,browser:browser.version(),node:process.version,
    engine:digest('src/audio/engine.ts'),processor:digest('public/audio/spessasynth_processor.min.js'),generalUser:digest('public/soundfonts/generaluser.sf2')};
  save('Data/'+stage,manifest);
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',err=>{errors.push(err.message);console.error(err.message)});
  page.on('console',m=>{if(m.type()==='error')console.error(m.text().slice(0,200))});
  await page.route('**/__studio__.html',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'}));
  await page.goto(server.resolvedUrls.local[0]+'__studio__.html');
  await page.evaluate(init);await page.locator('button').click();
  for(const [part,spec] of Object.entries(phrases)){
   if(process.env.PHRASES&&!process.env.PHRASES.split(',').includes(part))continue;
   const source=stage==='rc633'?undefined:JSON.parse(fs.readFileSync(path.join(target,'Projects',part+'-01-Natural.music.json')));
   const base=await page.evaluate(fixture,{part,spec,source});
   const t=base.tracks[0];
   assert(t.intelligence.profile?.regions.length);
   for(const label of variants[stage]){
    const id=part+'-'+label;
    const {p,...meta}=await page.evaluate(version,{label});
    const sameNotes=t=>t.notes.map(n=>[n.id,n.key,n.start,n.duration]);
    assert.deepEqual(sameNotes(p.tracks[0]),sameNotes(t));
    assert.deepEqual(p.tracks[0].instrument,t.instrument);
    assert.deepEqual(p.tracks[0].intelligence.profile,t.intelligence.profile);
    if(stage==='candidate')assert.equal(meta.checkRestore,true,'Reopen and restore '+id);
    save('Projects/'+id+'.music',p);
    const {audio,...info}=await page.evaluate(render,p);
    const on=info.events.filter(e=>e.on);
    assert.equal(on.length,t.notes.length);assert.equal(info.events.length,on.length*2);
    assert(!on.some(e=>e.replaced),'Sample replacement '+id);
    assert(!on.some(e=>e.model),'Unexpected model '+id);
    if(stage==='candidate'){
     assert(on.some(e=>e.actions),'No performed actions '+id);
     for(const e of on.filter(e=>e.actions)){
      const n=p.tracks[0].notes.find(n=>n.id===e.note);
      if(n.actions)assert(n.inferredAction&&n.rebuilt,'Missing inference marker '+n.id);
      assert.deepEqual(e.gesture?.actions,e.actions,'Performed gesture '+e.note);
     }
    }
    if(stage==='rc64')assert(on.every(e=>!e.actions&&!e.contour),'Unexpected extra layers '+id);
    const data=Buffer.from(audio.split(',')[1],'base64');
    fs.writeFileSync(path.join(raw,id+'.wav'),data);
    const sha256=crypto.createHash('sha256').update(data).digest('hex');
    if(label==='04-Gestures'){
      // Exact paired ablation. Keep source velocity, measured contours, seed, gain and routing.
      // Remove only the inferred action and its marker. No replacement interpretation runs.
      const off=structuredClone(p);
      for(const n of off.tracks[0].notes){delete n.actions;delete n.inferredAction;}
      const dry=await page.evaluate(render,off);
      const stripped=ev=>ev.map(({model,replaced,gesture,actions,label,...rest})=>rest);
      assert.deepEqual(stripped(dry.events),stripped(info.events),'Unexpected ablation change '+part);
      assert(!dry.events.some(e=>e.gesture||e.model||e.replaced),'Bypass failed '+part);
      const bypass=Buffer.from(dry.audio.split(',')[1],'base64');
      fs.writeFileSync(path.join(raw,part+'-bypass.wav'),bypass);
      info.bypass=crypto.createHash('sha256').update(bypass).digest('hex');
    }
    save('Data/'+id,{...meta,...info,sha256,errors});
    console.log(id,t.instrument.name,info.events.length,'events',on.filter(e=>e.actions).length,'actions',Math.round(info.ms),'ms',errors);
    if(errors.length)throw Error(JSON.stringify(errors));
   }
  }
  await page.close();
 }finally{await browser?.close();await server.close();fs.rmSync(cache,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
