// Run from Studio after preparing the audio processor:
// node tests/rc643-study.cjs ../Study/Listening
// The Inputs folder contains six original RC64.2 diagnostic exercises.
// Start with the existing Natural performance, including its verified profile.
// Leave alternative banks and structural edits unchecked in the listening pairs.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {pathToFileURL}=require('node:url');
const {createHash}=require('node:crypto');
const assert=require('node:assert/strict');
const root=process.cwd();
if(!process.argv[2])throw Error('Provide the study Listening directory.');
const target=path.resolve(process.argv[2]);
const parts=['Flute','Brass','Bass','Guitar','Violin','Piano'];
const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'schreger-study-'));
const input=part=>JSON.parse(fs.readFileSync(path.join(target,'Inputs',part+'-01-Natural.music.json'),'utf8'));
const sha=data=>createHash('sha256').update(data).digest('hex');
const digest=file=>sha(fs.readFileSync(path.join(root,file)));
const save=(name,data)=>fs.writeFileSync(path.join(target,name+'.json'),JSON.stringify(data,null,2)+'\n');
for(const folder of ['Audio','Projects','Data'])fs.mkdirSync(path.join(target,folder),{recursive:true});

async function init(){
  const Native=AudioContext;
  window.AudioContext=class extends Native {constructor(o){super({...o,sampleRate:48000});}};
  const {AudioEngine}=await import('/src/audio/engine.ts');
  document.body.innerHTML='<button>Start audio</button>';
  document.querySelector('button').onclick=()=>{window.running=AudioEngine.create()};
}
async function loadBanks(){
  const engine=await window.running;
  const {soundFontId}=await import('/src/core/soundfont.ts');
  const data=await fetch('/soundfonts/musescore-general.sf3').then(r=>r.blob());
  const id=await soundFontId(await data.arrayBuffer());
  await engine.importSoundFont({id,name:'MuseScore General',data});
  const {analyzeBank}=await import('/src/audio/preset-search.ts');
  const worker=async name=>(await import('/src/audio/'+name+'.ts?worker&url')).default;
  window.urls={instrument:await worker('instrument-worker'),zones:await worker('string-zone-worker'),
    check:await worker('string-check-worker'),preset:await worker('preset-worker'),analyze:analyzeBank};
  return {general:engine.generalDigest,musescore:id,rate:engine.voiceContext.sampleRate};
}

async function evaluate({sources,title}){
  const engine=await window.running;
  const {parseProject,PPQ}=await import('/src/core/project.ts');
  const {planPerformance}=await import('/src/core/humanize-performance.ts');
  const {reviewScope,measuredScore,applyHumanize,restoreHumanize}=await import('/src/core/humanize-review.ts');
  const {reviewSound,reviewBalance}=await import('/src/audio/humanize-analysis.ts');
  const {fitPreset}=await import('/src/core/recommend-presets.ts');
  const {inferRole}=await import('/src/core/reconstruct-score.ts');
  const {balanceLevel,levelTake,mixWindow}=await import('/src/audio/balance-analysis.ts');
  const clean=p=>parseProject(JSON.stringify(p));
  const mix=sources.length>1;
  const base=clean({...sources[0],name:title+' · Original',tracks:sources.flatMap(p=>p.tracks)});
  const snapshot=JSON.stringify(base);
  const started=performance.now();
  const signal=AbortSignal.timeout(240000);
  const options={style:'automatic',strength:85,velocity:true,articulation:true,expression:true,timing:false,length:false};
  const {ids,whole}=reviewScope(base,base.tracks[0],mix?'Arrangement':'Instrument',undefined,[],0,()=>false);
  const sounds=[],evidence=[],log=[];
  for(const t of base.tracks){
    const sound=await reviewSound(base,t,ids.get(t.id),whole.has(t.id),engine.library,engine,window.urls,signal,s=>log.push(s));
    if(!sound.profile||sound.profile.digest!==engine.generalDigest)throw Error('Missing current preset response');
    sounds.push(sound);
    const fit=profile=>fitPreset(t,t.notes,inferRole(t),profile,PPQ);
    const a=sound.alternative;
    evidence.push({id:t.id,reasons:sound.reasons,current:{name:t.instrument.name,patch:sound.profile.patch,
      digest:sound.profile.digest,fit:fit(sound.profile),tone:sound.enhancement},
      ...(a&&{unapprovedAlternative:{...a.option,digest:a.profile.digest,fit:fit(a.profile),reason:a.reason,tone:a.enhancement}})});
  }
  const presets=new Set(),tones=new Set(sounds.filter(s=>s.enhancement).map(s=>s.id));
  const context=measuredScore(base,sounds,presets,whole);
  const decisions=planPerformance(context,options,ids);
  const approved=rows=>applyHumanize(base,decisions,ids,whole,sounds,presets,tones,rows);
  const next=approved([]);
  let rows=[],measurements;
  if(mix){
    rows=await reviewBalance(next,engine,new Set(),signal,s=>log.push(s));
    const {seconds,seek}=mixWindow(next,4);
    const levels=[];
    for(const p of [base,next,approved(rows)])levels.push(balanceLevel(await levelTake(engine,p,signal,seconds,seek)));
    measurements={seconds,seek,before:levels[0],withNotesAndTone:levels[1],withBalance:levels[2]};
  }
  const result=clean({...approved(rows),name:title+' · Automatic'});
  const restored=clean(restoreHumanize(result,ids,whole));
  if(JSON.stringify(restored.tracks)!==JSON.stringify(base.tracks))throw Error('Restoring '+title+' did not reproduce the original part');
  if(!mix&&sounds[0].alternative){
    const alt=sounds[0].alternative;
    const accepted=new Set([sounds[0].id]);
    const revised=planPerformance(measuredScore(base,sounds,accepted,whole),options,ids);
    const option=clean(applyHumanize(base,revised,ids,whole,sounds,accepted,accepted,[]));
    const track=option.tracks[0];
    if(track.instrument.bankId!==alt.option.instrument.bankId||
        track.intelligence.profile.digest!==alt.profile.digest||
        track.enhancement?.digest!==alt.enhancement?.digest)throw Error('Alternative treatment mismatch');
    const back=clean(restoreHumanize(option,ids,whole));
    if(JSON.stringify(back.tracks)!==JSON.stringify(base.tracks))throw Error('Restoring the alternative failed');
    evidence[0].alternativeRoundTrip=true;
  }
  if(snapshot!==JSON.stringify(base))throw Error('Modified original score');
  return {base,result,details:{options,decisions,evidence,rows,measurements,roundTrip:true,elapsedMs:performance.now()-started,log}};
}

async function renderPair(projects){
  const engine=await window.running;
  const {parseProject}=await import('/src/core/project.ts');
  const {buildPlan,attackVelocity}=await import('/src/audio/plan.ts');
  const {activeStroke,replacesSample}=await import('/src/audio/articulation.ts');
  const {balanceLevel,compareLevels}=await import('/src/audio/balance-analysis.ts');
  const {readProbe}=await import('/src/audio/layer-analysis.ts');
  const rate=engine.voiceContext.sampleRate,all=[],takes=[],buffers=[];
  for(const project of projects){
    const p=parseProject(JSON.stringify(project));
    const fingerprint=JSON.stringify(p),noteMap=new Map();
    const plan=buildPlan(p,false,engine.generalDigest,(ev,n)=>noteMap.set(ev,n.id),rate);
    const events=plan.events.filter(e=>!e.control&&!e.companion).map(e=>{
      const model=!!activeStroke(e.stroke);
      return {id:noteMap.get(e),key:e.key,on:e.on,time:e.time,velocity:attackVelocity(e),
        ...(e.on&&{model,replaced:model&&replacesSample(e.stroke),actions:e.touch?.gesture?.actions,contour:e.touch?.contour})};
    });
    const planMs=[];
    for(let i=0;i<5;i++){
      const now=performance.now(),repeat=buildPlan(p,false,engine.generalDigest,undefined,rate);
      planMs.push(performance.now()-now);
      if(repeat.events.length!==plan.events.length||repeat.events.some((e,j)=>
          e.time!==plan.events[j].time||e.key!==plan.events[j].key||attackVelocity(e)!==attackVelocity(plan.events[j])))
        throw Error('Playback plan changed between runs');
    }
    const now=performance.now();
    const wav=await engine.renderWav(p,AbortSignal.timeout(180000),()=>{});
    const renderMs=performance.now()-now;
    if(fingerprint!==JSON.stringify(p))throw Error('Export modified the score');
    const take=await readProbe(wav);
    takes.push(take);
    buffers.push(await wav.arrayBuffer());
    all.push({events,planMs,renderMs,rate,frames:take.left.length,originalLevel:balanceLevel(take)});
  }
  const pair=compareLevels(takes,all.map(x=>x.originalLevel));
  if(pair.identical)throw Error('Identical original and recommended renders');
  const maxPeak=Math.max(...all.map((x,i)=>x.originalLevel.peak+20*Math.log10(pair.gains[i])));
  const headroom=Math.min(1,10**((-1-maxPeak)/20));
  for(const [i,row] of all.entries()){
    row.gain=pair.gains[i]*headroom;
    const pcm=new DataView(buffers[i]);
    for(let offset=44;offset<pcm.byteLength;offset+=2)
      pcm.setInt16(offset,Math.round(pcm.getInt16(offset,true)*row.gain),true);
    const wav=new Blob([buffers[i]],{type:'audio/wav'});
    row.listeningLevel=balanceLevel(await readProbe(wav));
    row.file=await new Promise((ok,fail)=>{
      const r=new FileReader();r.onload=()=>ok(r.result);r.onerror=()=>fail(r.error);r.readAsDataURL(wav);
    });
  }
  return all;
}

(async()=>{
  const {createServer}=await import(pathToFileURL(require.resolve('vite')));
  const server=await createServer({root,configFile:false,cacheDir,logLevel:'error',optimizeDeps:{include:['spessasynth_lib','spessasynth_core']},
    server:{host:'127.0.0.1',port:0,hmr:false,fs:{allow:[root,cacheDir,fs.realpathSync(path.join(root,'node_modules'))]}}});
  let browser;
  try{
    await server.listen();
    browser=await require('playwright-core').chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--disable-dev-shm-usage']});
    const page=await browser.newPage(),errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    page.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,200));});
    await page.route('**/__studio__.html',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'}));
    await page.goto(server.resolvedUrls.local[0]+'__studio__.html');
    await page.evaluate(init);await page.locator('button').click();
    const banks=await page.evaluate(loadBanks);
    assert.equal(banks.general,digest('public/soundfonts/generaluser.sf2'));
    assert.equal(banks.musescore,digest('public/soundfonts/musescore-general.sf3'));
    assert.equal(banks.rate,48000);
    const sourceHashes=Object.fromEntries(['src/core/humanize-review.ts','src/core/humanize-performance.ts','src/audio/humanize-analysis.ts',
      'src/audio/recommend-analysis.ts','src/audio/engine.ts','public/audio/spessasynth_processor.min.js'].map(file=>[file,digest(file)]));
    console.log('Chromium',browser.version(),banks);
    const summary=[];
    const shape=t=>t.notes.map(n=>[n.id,n.key,n.start,n.duration]);
    for(const title of [...parts,'Mixture']){
      const mix=title==='Mixture';
      const sources=(mix?['Flute','Bass','Piano']:[title]).map(input);
      const {base,result,details}=await page.evaluate(evaluate,{sources,title});
      for(const [i,t] of base.tracks.entries()){
        assert.deepEqual(shape(t),shape(result.tracks[i]));
        assert.deepEqual(t.instrument,result.tracks[i].instrument);
      }
      const changed=result.tracks.flatMap(t=>t.notes).filter(n=>n.rebuilt);
      const score={title,notes:base.tracks.reduce((acc,t)=>acc+t.notes.length,0),changed:changed.length,
        actions:changed.filter(n=>n.actions).length,velocity:changed.filter(n=>n.velocity!==n.rebuilt.velocity).length,
        swells:changed.filter(n=>n.swell).length,tones:result.tracks.filter(t=>t.enhancement?.enabled).length,
        alternatives:details.evidence.filter(e=>e.unapprovedAlternative).length,mix:details.rows.length};
      if(!mix){
        const projects=[base,result];
        const rows=await page.evaluate(renderPair,projects);
        for(const [i,row] of rows.entries()){
          const id=title+(i?'-02-Automatic':'-01-Original');
          const {file,...measured}=row;
          const wav=Buffer.from(file.split(',')[1],'base64');
          assert.equal(wav.length,44+row.frames*4);
          const attacks=row.events.filter(e=>e.on);
          assert.equal(attacks.length,score.notes);
          assert.equal(row.events.length,score.notes*2);
          assert(!attacks.some(e=>e.model||e.replaced),'Unexpected physical layer on '+id);
          const project=projects[i];
          if(i)for(const e of attacks){
            const n=project.tracks[0].notes.find(n=>n.id===e.id);
            if(n?.actions)assert.deepEqual(e.actions,n.actions,'Gesture playback '+n.id);
          }
          assert.ok(row.listeningLevel.peak<=-.99);
          save('Projects/'+id+'.music',project);
          fs.writeFileSync(path.join(target,'Audio',id+'.wav'),wav);
          save('Data/'+id,{...measured,sha256:sha(wav)});
        }
        score.lufs=rows.map(r=>r.listeningLevel.lufs);
        score.peaks=rows.map(r=>r.listeningLevel.peak);
        assert(Math.abs(score.lufs[0]-score.lufs[1])<.1,'Level difference above 0.1 LU');
      }
      assert.equal(errors.length,0,errors.join('\n'));
      save('Data/'+title,{...score,...details});
      summary.push(score);console.log(JSON.stringify(score));
    }
    save('Data/summary',{note:'Original is the input with Natural still active. Automatic retains the original bank and accepts measured Enhance where offered. The three-part mixture is a technical check only.',banks,
      chromium:browser.version(),node:process.version,sourceHashes,summary});
    console.log('All pairs and mix checks passed.');
    await page.close();
  }finally{await browser?.close();await server.close();fs.rmSync(cacheDir,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
