#!/usr/bin/env node
// Run node scripts/g2-match-lab.cjs <extracted RC36 or RC38 lab> <new results folder>.
// RC44 paired study: supply the RC43 study after --rc44-baseline, --rc44-seed,
// --rc44-ring, --rc44-returns or --rc44-review (ring plus finalist review). Set SCHREGER_LAB_PCM to an empty directory to
// capture native trials. Reuse that directory only within one controlled suite
// with unchanged renderer sources. Baselines and reopened projects bypass it.
// RC43: node scripts/g2-match-lab.cjs <RC38 lab> <new output> --rc43 <RC42 study>
// Same Ring seed, objective priorities, 124 unlocked controls and remaining
// locks as the RC42 comparison. The opt-in run uses a 300-trial cap.
// RC42: node scripts/g2-match-lab.cjs <RC38 lab> <new output> --rc42 <RC41 study>
// Optional second pass: --rc42-contact <first pass results folder>
// Same Ring seed. Only this lab opts into the expanded set. The app always uses user locks.
// RC41: node scripts/g2-match-lab.cjs <RC38 lab> <new output> --rc41 <RC40 study>
// Start with Ring. No offline correction, manual RC41 patch or test scores enter the search.
// RC40: node scripts/g2-match-lab.cjs <RC38 lab> <new output> --rc40 <RC39 study>
// Start with the revised RC39 note. Hold the spread, focus, global mix,
// SoundFont, H2 and unrelated notes fixed throughout.
// RC39: node scripts/g2-match-lab.cjs <RC38 lab> <new output> --rc39 [config.json]
// Probes: node scripts/g2-match-lab.cjs <RC38 lab> <new output> --rc39-controls
// Compare the native probes to offline edits 01, 02, 03, 04 and 07 with
// node scripts/validate-g2.cjs <RC38 lab> <new tables> <new output> <F folder>/Controls <F folder>/F-offline.wav
// Verify the newly rendered RC38 starting point, then run a note-only search.
// Use scripts/validate-g2.cjs to evaluate the exported files independently.
// Requires the local GeneralUser GS bank, prepared audio worklet, Chromium and playwright-core.
const fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright-core');
const root=path.resolve(__dirname,'..');
const [lab,out,third,fourth]=process.argv.slice(2);
const controls=third==='--rc39-controls';
const polish=third==='--rc42-contact';
const design=({'--rc44-baseline':'original','--rc44-seed':'diverse','--rc44-ring':'reserved','--rc44-review':'reserved','--rc44-returns':'joint'})[third];
const eventAware=third==='--rc43'||!!design;
const from41=eventAware||polish||third==='--rc42';
const from40=from41||third==='--rc41';
if(from40&&!fourth)throw Error('Supply the extracted RC40 study directory after --rc41.');
const from39=third==='--rc40';
const from38=third==='--rc39'||controls,config=from40||from39?undefined:from38?fourth:third;
if(from39&&!fourth)throw Error('Supply the extracted RC39 study directory after --rc40.');
if(controls&&config)throw Error('The isolated controls use fixed settings. Omit the configuration file.');
// Optional third argument is a JSON file of Deep preferences and open fields.
if(!lab||!out)throw Error('Provide the extracted RC36 or RC38 lab directory and an unused output path.');
const read=name=>fs.readFileSync(path.join(lab,name));
const recent=fs.existsSync(path.join(lab,'baseline/G2-RC37.music.json'));
const method=JSON.parse(read(recent?'original/method.json':'method.json'));
if((from40||from39||from38)&&!recent)throw Error('Use the complete RC38 lab for --rc39.');
const options39={
  scope:'notes',naturalness:8,guard:false,
  unlocked:['contour.contactShape','contour.midFront','contour.airFront','contour.lowStart','contour.lowBody',
    'contour.ringSpread','contour.ringFocus','contour.ringRatio',
    'contour.ring','contour.air','contour.phase1','contour.phase2','contour.phase3',
    'contour.impactTrim','contour.attackPresence','fingerprint.follow3',
    'contour.peakRatio','contour.peakGain','contour.ridgeRatio','contour.ridgeGain'],
  priorities:{attack:35,fundamental:25,harmonics:40,decay:50,noise:40,brightness:60,waveform:95,envelope:35,
    balance:85,temporal:65,ring:55,timing:2,contact:40,body:40,peaks:75,energyTiming:94,contactWave:45,
    lowPhase:75,phaseEvolution:10,ringTexture:65}
};
const options40={...options39,
  unlocked:['modeRatio','mainTune','mainLevel','mainDecay','partnerTune','partnerLevel','partnerDecay',
    'lateRatio','lateTune','mainLate','partnerLate','ringMotion','midPulse','airPulse','lowPulseTime','impactAir',
    'lowStart','impactTrim','attackPresence','midFront','airFront'].map(key=>'contour.'+key),
  priorities:{...options39.priorities,ringTexture:100,energyTiming:100,contactWave:80,peaks:75}};
const options41={...options40,
  unlocked:['presence','brilliance','sheen','airBand'].flatMap(band=>['Early','Body','Late'].map(t=>band+t))
    .concat(['lowPulseTime','lowPunch','lowAngle','attackPresence','midFront','airFront',
      ...['mid','air'].flatMap(band=>['Onset','Rise','Hold','Fall','Comp','Angle','Pulse'].map(t=>band+t)),
      ...[1,2,3,4,5].flatMap(h=>['phase','settle','bloom','tail','tune'].map(k=>k+h))]).map(k=>'contour.'+k),
  priorities:{...options40.priorities,brightness:100,temporal:80,harmonics:90,ringTexture:90,phaseEvolution:55}};
const options42={...options41, unlocked:options41.unlocked.concat([
  'impactAir','impactTrim','sampleAttack','modelAttack','h2Body','h2Late','lowBody','sampleSustain','modelSustain','slow',
  'strikeLift','strikeTime','strikeWidth','recovery','recoveryTime','midSecond','airSecond','midReturn','airReturn',
  'tip','woodTip','woodTurn','wireTip','wireTurn','pickTip','pickTurn','gapRatio','gapDepth','gapWidth','bridgeRatio','bridgeMotion',
  ...[1,2,3,4,5,6].flatMap(h=>['Start','Body','End'].flatMap(t=>['arc'+t+h,'turn'+t+h]))
].map(k=>'contour.'+k)),priorities:{...options41.priorities,noise:90,envelope:85,contactWave:100,phaseEvolution:35}};
const study=file=>fs.readFileSync(path.join(fourth,file));
const polishOptions={...options42,unlocked:[...Array.from({length:7},(_,i)=>'contour.touchReturn'+i),
  ...Array.from({length:9},(_,i)=>'contour.freeReturn'+i)]};
const overrides=eventAware?{...options42,eventAware:true,maxTrials:300}:polish?polishOptions:from41?options42:from40?options41:from39?options40:config?JSON.parse(fs.readFileSync(config)):from38?options39:null;
if(design){
  overrides.refinement=design;
  if(third==='--rc44-review')overrides.reviewFinalists=true;
  if(design==='joint')overrides.unlocked=[...new Set([...options42.unlocked,...polishOptions.unlocked])];
}
const open=[...method.unlocked,'contour.fast','contour.transition','contour.slow'];
const priorities={...method.options.priorities,ring:100,timing:20};

async function run(){
 const {createServer}=await import('vite');
 const server=await createServer({root,logLevel:'error',server:{host:'127.0.0.1',port:0,hmr:false}});
 let browser;
 try{
  await server.listen();
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--disable-gpu','--autoplay-policy=no-user-gesture-required']});
  const page=await browser.newPage();
  const pcmDir=design&&process.env.SCHREGER_LAB_PCM;
  const trialFiles=[];
  if(pcmDir){
    fs.mkdirSync(pcmDir,{recursive:true});
    const digest=b=>require('node:crypto').createHash('sha256').update(b).digest('hex');
    const renderer=[browser.version(),...['public/audio/spessasynth_processor.min.js','public/soundfonts/generaluser.sf2'].map(f=>digest(fs.readFileSync(path.join(root,f))))];
    const controls=digest(JSON.stringify([renderer,method.q]));
    await page.exposeFunction('lookupTrial',(index,project)=>{
      const key=digest(controls+project),file=path.join(pcmDir,key+'.wav');
      const hit=fs.existsSync(file);
      trialFiles[index-1]={index,key,hit};
      return hit?fs.readFileSync(file).toString('base64'):null;
    });
    await page.exposeFunction('storeTrial',(index,b64)=>{
      const row=trialFiles[index-1],file=path.join(pcmDir,row.key+'.wav');
      const wav=Buffer.from(b64,'base64');
      if(fs.existsSync(file)){
        if(!wav.equals(fs.readFileSync(file)))throw Error('Non-deterministic PCM');
      }else fs.writeFileSync(file,wav,{flag:'wx'});
    });
  }
  page.on('console',e=>{if(e.text().startsWith('Lab '))console.log(e.text());});
  page.on('pageerror',e=>console.error(e.message));
  await page.addInitScript(()=>{const Context=window.AudioContext;window.AudioContext=class extends Context{
   constructor(opt){super({...opt,sampleRate:48000});}
  };});
  await page.goto(server.resolvedUrls.local[0]+'package.json');
  fs.mkdirSync(out);
  const data=await page.evaluate(async({raw,a,c,method,priorities,open,overrides,controls})=>{
   const {AudioEngine}=await import('/src/audio/engine.ts');
   const {parseProject}=await import('/src/core/project.ts');
   const {auditionProject,auditionInfo,cut}=await import('/src/audio/reference.ts');
   const {applyMatch,matchReference}=await import('/src/audio/match-reference.ts');
   const {matchFields}=await import('/src/audio/match-fields.ts');
   const song=parseProject(raw),q=method.q;
   const source=song.tracks.find(t=>t.notes.some(n=>n.id===method.noteId));
   const session=auditionProject(song,source,q);
   const info=auditionInfo(session);
   if(info.writtenVelocity!==98||info.velocity!==96||info.key!==43)throw Error('Unexpected performance');
   const engine=await AudioEngine.create(),signal=new AbortController().signal;
   const decode=async bytes=>cut(await engine.voiceContext.decodeAudioData(bytes),0,q.seconds);
   const from64=x=>decode(Uint8Array.from(atob(x),c=>c.charCodeAt(0)).buffer);
   const equal=(a,b)=>a.rate===b.rate && ['left','right'].every(ch=>
    a[ch].length===b[ch].length && a[ch].every((v,i)=>v===b[ch][i]));
   // The safety tail extends beyond the analysis window. Save exactly
   // the compared PCM frames without decoding or quantizing them again.
   const bytes=new WeakMap();
   function cropWav(pcm,frames){
    const size=4*frames;
    const out=pcm.slice(0,44+size);
    const v=new DataView(out);
    if(v.byteLength!==44+size || v.getUint32(36)!==0x64617461 || v.getUint16(32,true)!==4)
      throw Error('Expected the stereo PCM16 header from Schreger.');
    v.setUint32(4,size+36,true);
    v.setUint32(40,size,true);
    return out;
   }
   const render=async (project,index,total,label)=>{
    if(index%10===0)console.log('Lab trial',index,'of up to',total,label);
    const save=index>0&&window.lookupTrial;
    if(save){
     const hit=await window.lookupTrial(index,JSON.stringify(project));
     if(hit){
      const wav=Uint8Array.from(atob(hit),c=>c.charCodeAt(0)).buffer;
      const clip=await decode(wav.slice(0));
      bytes.set(clip,wav);
      return clip;
     }
    }
    const blob=await engine.renderWav(project,signal,()=>{},undefined,undefined,q.seconds);
    const pcm=await blob.arrayBuffer();
    const clip=await decode(pcm.slice(0));
    bytes.set(clip,cropWav(pcm,clip.left.length));
    if(save)await window.storeTrial(index,btoa(String.fromCharCode(...new Uint8Array(bytes.get(clip)))));
    return clip;
   };
   try{
    const reference=await from64(a), before=await render(session,0,0,'baseline');
    if(!equal(before,await from64(c)))throw Error('Rendered project does not reproduce the supplied baseline.');
    console.log('Lab baseline matches exactly',info.velocity,info.performanceSeed);
    if(controls){
     // Probe the published peak settings, without fitting or importing any
     // audio from A or F into the synth. These are native phase and gain
     // controls, so their impulses need not match the offline FIR edits.
     const probes={
      '01-low-attack':{lowStart:.8},
      '02-low-later':{lowBody:-.32},
      '03-low-both':{lowStart:.8,lowBody:-.32},
      '04-upper-attack':{midFront:3},
      '07-two-attack-edits':{lowStart:.8,midFront:3}
     };
     const finalists=[];
     for(const [label,changes] of Object.entries(probes)){
      const trial=structuredClone(song);
      const track=trial.tracks.find(t=>t.id===source.id);
      const note=track.notes.find(n=>n.id===method.noteId);
      if(note.protected||note.start!==method.startTick||Object.keys(changes).some(k=>track.contour?.[k]||note.contour?.[k]))
       throw Error('Expected the original unlocked RC38 lab note with neutral development controls.');
      note.contour={...note.contour,...changes};
      const clip=await render(auditionProject(trial,track,q),-1,0,label);
      const project=JSON.stringify(trial,null,2);
      const reopened=parseProject(project);
      const part=reopened.tracks.find(t=>t.id===source.id);
      const saved=part.notes.find(n=>n.id===method.noteId);
      if(Object.entries(changes).some(([k,v])=>saved.contour?.[k]!==v))
       throw Error('Control did not survive reloading '+label);
      const verified=await render(auditionProject(reopened,part,q),-1,0,label);
      if(!equal(clip,verified)||equal(before,verified))throw Error('Inconsistent or inactive control '+label);
      finalists.push({label,project,changes,wav:Array.from(new Uint8Array(bytes.get(verified)))});
     }
     return {info,probes,finalists};
    }
    const options={...method.options,priorities,...overrides};
    if(overrides?.priorities)options.priorities={...priorities,...overrides.priorities};
    const unlocked=overrides?.unlocked??open;
    options.locked=matchFields(source,'deep',options.scope).map(f=>f.id).filter(k=>!unlocked.includes(k));
    const steps=[],trace=[],accepted=[];
    const match=await matchReference({...options,session,original:source,reference,before,seconds:q.seconds,signal,render,
     onAccepted:(trial,branch)=>accepted.push({trial,branch}),
     onTrial:t=>{trace.push(t);console.log('Lab trace '+JSON.stringify(t));},
     onImprovement:r=>{
      const phases=r.diagnostics.examples[0].phaseAfter.perWindow[0];
      const high=phases.rows.filter(x=>['attack','early','sustain'].includes(x.name)).map(x=>x.high.delta);
      console.log('Lab improvement',r.trials,(100*r.diagnostics.after).toFixed(3),high.map(x=>x?.toFixed(2)).join(' / '),r.waveAfter.correlation.toFixed(5));
      steps.push({trial:r.trials,points:100*r.diagnostics.after,high,corr:r.waveAfter.correlation,changes:r.rows});
     }});
    const finalists=[];
    for(const {label,result} of [{label:'Best overall',result:match},...match.alternatives??[]]){
     const edited={...song,tracks:song.tracks.map(t=>t===source?applyMatch(t,result.patch):t)};
     const project=JSON.stringify(edited,null,2);
     const opened=parseProject(project);
     const kept=auditionProject(opened,opened.tracks.find(t=>t.id===source.id),q);
     const verified=await render(kept,-1,-1,'Reopen');
     if(!equal(verified,result.clip))throw Error('Audition did not survive reloading '+label);
     finalists.push({label,project,changes:result.rows,diagnostics:result.diagnostics,wave:result.waveAfter,
      wav:Array.from(new Uint8Array(bytes.get(verified)))});
    }
    return {options,unlocked,info,steps,accepted,trace,trials:match.trials,finalists};
   }finally{engine.dispose();}
  },{raw:(polish?study('0-best-overall.music.json'):from40?study('Projects/08-RC40.music.json'):from39?study('Projects/05-RC39-revised.music.json'):read(from38?'G2-RC38.music.json':recent?'baseline/G2-RC37.music.json':'C-first-pass.music.json')).toString('utf8'),a:read(recent?'original/A.wav':'A.wav').toString('base64'),
     c:(polish?study('0-best-overall.wav'):from40?study('Audio/08-RC40.wav'):from39?study('Audio/05-RC39-revised.wav'):read(from38?'G2-RC38.wav':recent?'baseline/G2-RC37.wav':'C.wav')).toString('base64'),method,priorities,open,overrides,controls});
  const {finalists,...search}=data;
  const write=(name,body)=>fs.writeFileSync(path.join(out,name),body,{flag:'wx'});
  if(pcmDir)write('trial-index.json',JSON.stringify(trialFiles));
  write(controls?'controls.json':'search.json',JSON.stringify({...search,browser:browser.version()},null,2));
  for(const [i,{label,project,wav,...rest}] of finalists.entries()){
    const name=controls?label:String(i)+'-'+label.toLowerCase().replace(/ /g,'-');
    write(name+'.wav',Buffer.from(wav));
    write(name+'.music.json',project);
    write(name+'.json',JSON.stringify({label,...rest},null,2));
    if(controls)console.log(name,rest.changes,wav.length);
    else console.log(name,rest.diagnostics.after*100,rest.wave.correlation,wav.length);
  }
  console.log('Verified the saved project and preview for each of',finalists.length,controls?'native controls.':'finalists.');
 }finally{await browser?.close();await server.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
