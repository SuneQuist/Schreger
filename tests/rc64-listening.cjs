// Run from the Studio root with Playwright, Chromium and both supplied banks.
// node tests/rc64-listening.cjs <studio-root> <raw-dir> <listening-dir> baseline|candidate
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),os=require('node:os');
const {pathToFileURL}=require('node:url'),{createRequire}=require('node:module');
const [rootArg,rawArg,targetArg,stage]=process.argv.slice(2);
if(!['baseline','candidate'].includes(stage)) throw Error('Expected baseline or candidate');
const root=path.resolve(rootArg),raw=path.resolve(rawArg),target=path.resolve(targetArg);
const load=createRequire(path.join(root,'package.json'));
for(const dir of [raw,...['Data','Projects','Audio'].map(x=>path.join(target,x))])fs.mkdirSync(dir,{recursive:true});
const save=(name,data)=>fs.writeFileSync(path.join(target,name+'.json'),JSON.stringify(data,null,2)+'\n');
const digest=fp=>crypto.createHash('sha256').update(fs.readFileSync(path.join(root,fp))).digest('hex');
const cache=fs.mkdtempSync(path.join(os.tmpdir(),'schreger-listening-'));
const banks=(process.env.RC64_BANKS||'GeneralUser,MuseScore').split(',');
async function init(){
  const Native=AudioContext;
  window.AudioContext=class extends Native {constructor(o){super({...o,sampleRate:48000});}};
  const {AudioEngine}=await import('/src/audio/engine.ts');
  document.body.innerHTML='<button>Start audio</button>';
  document.querySelector('button').onclick=()=>{window.running=AudioEngine.create()};
}
async function fixture({bank,source}){
  const engine=await window.running;
  const {createProject,makeTrack,makeNote,parseProject,PPQ}=await import('/src/core/project.ts');
  const {withInterpretation}=await import('/src/core/intelligence.ts');
  const {downloadMuseScoreGeneral,MUSESCORE_GENERAL}=await import('/src/core/soundfont.ts');
  const {analyzeInstrument}=await import('/src/audio/instrument-analysis.ts');
  const {default:workerUrl}=await import('/src/audio/instrument-worker.ts?worker&url');
  if(bank==='MuseScore')await engine.importSoundFont(await downloadMuseScoreGeneral('/'));
  if(source)return (window.base=parseProject(JSON.stringify(source)));
  const presets=engine.library.find(b=>b.id===(bank==='GeneralUser'?'generaluser':MUSESCORE_GENERAL.id)).presets;
  const score={...createProject(),name:bank+' | 02 Natural',seed:646363,bars:5,bpm:120,masterVolume:38,tracks:[]};
  function voice(id,program,velocity,events,drums=false){
    const patch=presets.find(p=>p.isDrum===drums&&p.bankMSB===0&&p.bankLSB===0&&p.program===program)
      ||presets.find(p=>p.isDrum===drums&&p.program===program);
    if(!patch)throw Error('Missing preset '+id);
    const t=withInterpretation(makeTrack(patch),'natural');
    t.id=id;
    for(const [at,key,len,v=velocity] of events)for(const pitch of [key].flat()){
      const n=makeNote(pitch,Math.round(at*PPQ),Math.round(len*PPQ),v);
      t.notes.push({...n,id:id+'-'+t.notes.length,entryVelocity:'authored',entryDuration:'authored'});
    }
    score.tracks.push(t);
  }
  // Original diagnostics. An isolated held D, a repeated bow and a
  // contrasting answer. The keyboard part deliberately uses velocity 126.
  voice('violin',40,94,[[.25,74,3.38],[4,72,.72],[5,72,.77],[6,72,.54],[6.75,74,.48],[7.5,77,2.1],
    [10,76,.82],[11,74,.7],[12,72,1.35],[13.5,71,.41],[14,74,.86],[15,77,.56],[16,76,1.25],[17.5,72,.4],[18,74,1.65]]);
  voice('piano',0,126,[[4,[50,57,65],1.26],[5.5,69,.45],[6,[53,60,67],.78],[7,64,.55],
    [8,[46,57,65],1.3],[9.5,69,.4],[10,[48,55,64],1.2],[11.5,67,.4],
    [12,[43,53,59,64],1.25],[13.5,62,.45],[14,[46,53,60,65],1.55],
    [16,[45,55,61,64],1.38],[17.5,69,.32],[18,[50,57,65,69],1.7]]);
  voice('bass',33,64,[[4,38,.85],[5.5,38,.39],[6,41,.75],[7,41,.44],[7.5,40,.35],[8,34,1.22],[9.5,41,.36],[10,36,1.1],
    [11.5,35,.34],[12,31,.85],[13,38,.48],[14,34,1.55],[16,33,.93],[17,40,.43],[17.5,37,.36],[18,38,1.5]]);
  voice('nylon',24,92,[[4.5,[57,62,65],.65],[6.5,[57,60,65],.63],[8.5,[53,58,62],.6],[10.5,[55,60,64],.67],
    [12.5,[55,59,64],.7],[14.5,[53,58,62],.5],[15.25,[53,58,62],.47],[16.5,[55,61,64],.64],[18.5,[57,62,65],.87]]);
  voice('flute',73,58,[[8.25,81,.57],[9,77,.47],[9.75,76,.83],[11,79,.64],[12.25,83,1.22],[13.75,81,.39],
    [14.5,77,.78],[16.5,79,.82],[17.5,76,.4],[18,77,1.43]]);
  const kit=[];
  for(let b=4;b<19;b++){
    if(b%2===0)kit.push([b,36,.26,90]);else kit.push([b,38,.25,82]);
    kit.push([b,42,.16,62]);
    if(b<18)kit.push([b+.5,42,.12,48]);
    if(b===5||b===9||b===17)kit.push([b+.5,36,.22,78]);
  }
  kit.sort((a,b)=>a[0]-b[0]);voice('kit',0,80,kit,true);
  for(const t of score.tracks){
    const p=await analyzeInstrument(t,engine,workerUrl,AbortSignal.timeout(90000));
    if(p)t.intelligence.profile=p;
    console.log(bank,t.name,p?.family,p?.regions.length||0,'regions');
  }
  return (window.base=parseProject(JSON.stringify(score)));
}
async function version({bank,label,approved}){
  const engine=await window.running;
  const {parseProject}=await import('/src/core/project.ts');
  const {bareProject}=await import('/src/audio/soundfont-comparison.ts');
  const {withInterpretation}=await import('/src/core/intelligence.ts');
  const base=window.base;
  let p=base,balance,computeMs;
  if(label==='01-Bare')p=bareProject(base);
  if(label==='03-Expressive')p={...base,tracks:base.tracks.map(t=>withInterpretation(t,'expressive'))};
  if(['04-Reconstructed','06-Timing','07-No-expression'].includes(label)){
    const {reconstructScore,naturalOptions}=await import('/src/core/reconstruct-score.ts');
    const {approveReconstruction}=await import('/src/core/reconstruction.ts');
    const start=performance.now();
    const settings=label==='06-Timing'?{...naturalOptions,timing:true,length:true}:
      label==='07-No-expression'?{...naturalOptions,expression:false}:naturalOptions;
    const proposal=reconstructScore(base,settings);
    p=approveReconstruction(base,proposal);computeMs=performance.now()-start;
  }
  if(label==='05-Balanced'){
    const {analyzeBalance}=await import('/src/audio/balance-analysis.ts');
    const result=await analyzeBalance(parseProject(JSON.stringify(approved)),engine,AbortSignal.timeout(240000),
      msg=>console.log(msg),{seconds:10,seek:0});
    p=result.project;
    balance={rows:result.rows,before:result.before,after:result.after,seek:result.seek,seconds:result.seconds};
  }
  if(!p?.tracks?.length)throw Error('Missing interpretation');
  p=parseProject(JSON.stringify({...p,name:bank+' | '+label.replace('-',' ')}));
  return {p,balance,computeMs};
}
async function render(p){
  const engine=await window.running;
  const {parseProject}=await import('/src/core/project.ts');
  const {buildPlan,attackVelocity}=await import('/src/audio/plan.ts');
  const {regionFor}=await import('/src/core/instrument-profile.ts');
  p=parseProject(JSON.stringify(p));
  const json=JSON.stringify(p),noteMap=new Map(),events=[];
  const rate=engine.voiceContext.sampleRate;
  const plan=buildPlan(p,false,engine.generalDigest, (ev,n)=>noteMap.set(ev,n.id),rate);
  for(const e of plan.events){
    if(e.control||e.companion)continue;
    const track=plan.lanes[e.lane].sourceTrackId;
    const vel=attackVelocity(e);
    const r=regionFor(window.base.tracks.find(t=>t.id===track)?.intelligence?.profile,e.key,vel);
    events.push({track,note:noteMap.get(e),key:e.key,on:e.on,time:e.time,velocity:vel,voice:e.lane,
      ...(e.on&&{stroke:e.stroke?.strike,contour:e.touch?.contour,region:r?[r.low,r.high]:null})});
  }
  const start=performance.now();
  const wav=await engine.renderWav(p,AbortSignal.timeout(180000),()=>{});
  if(JSON.stringify(p)!==json)throw Error('Score changed during export');
  const ms=performance.now()-start;
  const audio=await new Promise((ok,fail)=>{
    const reader=new FileReader();reader.onload=()=>ok(reader.result);reader.onerror=()=>fail(reader.error);reader.readAsDataURL(wav);
  });
  return {events,rate,duration:plan.end,ms,audio};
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
      engine:digest('src/audio/engine.ts'),processor:digest('public/audio/spessasynth_processor.min.js'),
      generalUser:digest('public/soundfonts/generaluser.sf2'),museScore:digest('public/soundfonts/musescore-general.sf3')};
    save('Data/'+stage,manifest);
    for(const bank of banks){
      const page=await browser.newPage();
      const errors=[];
      page.on('pageerror',err=>{errors.push(err.message);console.error(err.message)});
      page.on('console',m=>{if(['log','error'].includes(m.type()))console.log(m.type(),m.text().slice(0,200))});
      try{
        await page.route('**/__studio__.html',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'}));
        await page.goto(server.resolvedUrls.local[0]+'__studio__.html');
        await page.evaluate(init);await page.locator('button').click();
        const get=label=>JSON.parse(fs.readFileSync(path.join(target,'Projects',bank+'-'+label+'.music.json')));
        const source=stage==='candidate'?get('02-Natural'):undefined;
        const base=await page.evaluate(fixture,{bank,source});
        if(!source)save('Projects/'+bank+'-02-Natural.music',base);
        const versions=stage==='baseline'?'01-Bare,02-Natural,03-Expressive':'04-Reconstructed,05-Balanced,06-Timing,07-No-expression';
        for(const label of (process.env.RC64_LABELS||versions).split(',')){
          const id=bank+'-'+label;
          const {p,...meta}=await page.evaluate(version,{bank,label,approved:label==='05-Balanced'?get('04-Reconstructed'):undefined});
          save('Projects/'+id+'.music',p);
          if(label==='04-Reconstructed'&&!p.tracks.some(t=>t.reconstruction?.notes?.length))throw Error('Missing reconstruction after load');
          const {audio,...info}=await page.evaluate(render,p);
          if(label==='04-Reconstructed'&&!info.events.some(e=>e.track==='piano'&&e.on&&e.velocity!==126))
            throw Error('Approved reconstruction absent from playback plan');
          const data=Buffer.from(audio.split(',')[1],'base64');
          fs.writeFileSync(path.join(raw,id+'.wav'),data);
          const digest=crypto.createHash('sha256').update(data).digest('hex');
          save('Data/'+id,{...meta,...info,sha256:digest,errors});
          console.log(id,info.rate,info.duration,info.events.length,Math.round(info.ms),'ms',errors);
        }
        if(errors.length)throw Error(JSON.stringify(errors));
      }finally{await page.close();}
    }
  }finally{await browser?.close();await server.close();fs.rmSync(cache,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
