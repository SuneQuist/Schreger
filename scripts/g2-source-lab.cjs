#!/usr/bin/env node
// Run npm run prepare:audio before this diagnostic. Use a local Chromium
// executable via CHROMIUM_PATH and install playwright-core for the harness.
// node scripts/g2-source-lab.cjs [project.music.json [reference.wav]] [--quick]
// With no files, use a synthetic single-note control based on the browser test.
// G2_REPORT chooses the output path. G2_CAPTURE_DIR optionally saves raw
// 224 ms WAVs and simultaneous taps. G2_METHOD supplies the lab method.json.
// G2_DYNAMICS=1 also probes the compressor on each of the two blends.
// No edits are made to project or bank files.
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createHash } = require('node:crypto');
const studio = path.resolve(process.env.SCHREGER_STUDIO || path.join(__dirname, '..'));
const resolveModule = name => require.resolve(name, { paths:[studio, __dirname] });
const { chromium } = require(resolveModule('playwright-core'));
const quick = process.argv.includes('--quick');
const args = process.argv.slice(2).filter(v => v !== '--quick');
const [file,ref] = args;
const out = process.env.G2_REPORT || (file ? 'g2-project-diagnostic.json' : 'g2-synthetic-control.json');
const captureDir = process.env.G2_CAPTURE_DIR;
const priorities = process.env.G2_METHOD ? JSON.parse(fs.readFileSync(process.env.G2_METHOD,'utf8')).options?.priorities : undefined;
if(process.env.G2_METHOD && !priorities) throw Error('Expected options.priorities in G2_METHOD.');
const ID = '4a84ceaf-6997-4c72-87f4-6b99d95e903a';
const ALT = { strike:-4, ring:2, air:10, transition:35, slow:58 };
const fixtureName = 'Synthetic single-note control from the Schreger browser-test fixture. No RC36 project or reference recording used.';
const levels = values => values.slice(0,3).map(v => v.toFixed(2)).join(' / ');

async function examine(browser, project, kind) {
  const page = await browser.newPage();
  try {
    page.on('pageerror', e => console.error(e.message));
    page.on('console', e => {
      if (['warning','error'].includes(e.type()) || e.text().startsWith('G2 ')) console.error(e.text());
    });
    await page.addInitScript(() => {
      const Context = window.AudioContext;
      window.AudioContext = class extends Context {
        constructor(options) { super({...options, sampleRate:48000}); }
      };
    });
    await page.goto('http://127.0.0.1:5723/package.json');
    return await page.evaluate(analyze, {
      raw:project, dynamics:!!process.env.G2_DYNAMICS, capture:!!captureDir, priorities, synthetic:!file, id:ID, alt:ALT, kind, sweep:!quick,
      reference:ref && kind==='control' ? fs.readFileSync(ref).toString('base64') : undefined
    });
  } finally { await page.close(); }
}

async function run() {
  if (args.length > 2 || args.some(s => s.startsWith('--'))) throw Error('Expected [project.music.json [reference.wav]] [--quick].');
  if (fs.existsSync(out)) throw Error('Choose a new G2_REPORT output file. Already present: ' + out);
  if (captureDir && fs.existsSync(captureDir)) throw Error('Choose a fresh G2_CAPTURE_DIR folder.');
  if (!fs.existsSync(path.join(studio,'public/audio/spessasynth_processor.min.js'))) throw Error('Run npm run prepare:audio first.');
  const bank = fs.readFileSync(path.join(studio,'public/soundfonts/generaluser.sf2'));
  const project = file ? JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')) : synthetic();
  const {createServer} = await import(pathToFileURL(resolveModule('vite')).href);
  const server = await createServer({root:studio,logLevel:'error',server:{host:'127.0.0.1',port:5723,strictPort:true,hmr:false}});
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--autoplay-policy=no-user-gesture-required']});
    const result = await examine(browser,project,'control');
    if(captureDir) {
      fs.mkdirSync(captureDir,{recursive:true});
      for(const [name,bytes] of Object.entries(result.wavBytes)) {
        const filename=name.replace(/[^A-Za-z0-9_-]/g,'-')+'.wav';
        fs.writeFileSync(path.join(captureDir,filename),Buffer.from(bytes,'base64'),{flag:'wx'});
      }
    }
    delete result.wavBytes;
    result.input = file ? path.basename(file) : fixtureName;
    result.browser = browser.version();
    result.bankSHA256 = createHash('sha256').update(bank).digest('hex');
    result.host = 'Schreger WAV export with inspection taps, GeneralUser GS, room and master effects off, output safety retained.';
    console.log(result.input);
    for(const key of ['current','model','sample','trial','zeroTrims','reference']){
      const row = result[key];
      if(row) console.log(key, levels(row.wav.thresholds[0].highDb),'dBFS at −20 dBFS whole-clip RMS');
    }
    if(!quick) result.variations = (await examine(browser,project,'variations')).variations;
    const compact = (_,v) => typeof v==='number' && !Number.isInteger(v) ? Number(v.toPrecision(8)) : v;
    fs.writeFileSync(out,JSON.stringify(result,compact)+'\n',{flag:'wx'});
    console.log('Report written to',out);
  } finally {
    await browser?.close();
    await server.close();
  }
}

function synthetic() {
  const p = fixture(true);
  Object.assign(p,{name:'Synthetic control',seed:12345,bpm:135,bars:4});
  const t = p.tracks[0];
  t.notes = [{...t.notes[0],id:ID,start:8645,duration:480,contour:{strike:3}}];
  t.articulation.blend = 50;
  t.articulation.physical.strings.action = 43;
  return p;
}

async function analyze({raw,synthetic,id,alt,reference,kind,sweep,capture,priorities,dynamics}){
 const {AudioEngine}=await import('/src/audio/engine.ts');
 const {auditionProject,auditionInfo,analyse,cut}=await import('/src/audio/reference.ts');
 const {buildPlan}=await import('/src/audio/plan.ts');
 const {parseProject}=await import('/src/core/project.ts');
 const {contourKnobs,contourValue,setContour}=await import('/src/core/contour.ts');
 const {bandPower,inspectStage}=await import('/src/audio/inspection-analysis.ts');
 const {spectrumFrames}=await import('/src/audio/spectrum.ts');
 const {stringKnobs, offsetStrings}=await import('/src/core/note-colour.ts');
 const {straight}=await import('/src/core/mix.ts');
 const {defaultFrets}=await import('/src/core/physical.ts');

 if(synthetic){
   const t=raw.tracks[0];
   t.feel={...straight,velocity:4};
   t.articulation.physical.frets=defaultFrets();
   // Chosen once so this fixture has the requested 98 written, 96 played.
   t.id='control-5';
 }
 const song=parseProject(JSON.stringify(raw));
 const tr=song.tracks.find(t=>t.notes.some(n=>n.id===id));
 const note=tr?.notes.find(n=>n.id===id);
 if(!note || note.key!==43 || note.start!==8645)throw Error('Target G2 note at tick 8645 is missing.');
 if(note.velocity!==98 || song.seed!==12345 || tr.articulation?.blend!==50)throw Error('Unexpected starting note, seed or blend. Verify the input project.');
 if(tr.instrument.bankId && tr.instrument.bankId!=='generaluser')throw Error('Expected the GeneralUser GS bank.');
 const effective=offsetStrings(tr.articulation,note.noteColour?.offsets??{});
 const windows=[[0,40],[40,80],[80,180],[0,10],[10,25],[25,40]];
 const bands=[[5000,20000],[5000,8000],[8000,12000],[12000,20000],[20,5000]];
 const thresholds=[.01,.05,.1],seconds=.224;
 const profile=Object.fromEntries(contourKnobs.map(k=>[k.key,contourValue(k,tr.contour,note.contour)]));
 const trims=contourKnobs.filter(k=>k.group==='Layers' && /^(sample|model)(Attack|Sustain)$/.test(k.key));
 const results={
  synthetic, windowsMs:windows, normalization:'WAV and source summaries use each 224 ms whole-clip stereo mean square at −20 dBFS. Trace values use raw pre-quantization taps without normalization or independent shifts. Signed cross power = combined − sample − model on the same frames, including any sample returns in the sample branch.',
  note:{key:note.key,start:note.start,duration:note.duration,seed:song.seed,velocity:note.velocity,position:effective.position,trackId:tr.id,instrument:tr.instrument,feel:tr.feel,blend:tr.articulation?.blend,settings:Object.fromEntries([...Object.keys(alt),'fast',...trims.map(k=>k.key)].map(k=>[k,profile[k]])),trial:alt},
  trims:trims.length?'Layer knobs available.':'Source predates explicit layer trims, equivalent to unity gain on both branches. No active trims can be tested here.'
 };
 const {stereoWav,pcmWav}=await import('/src/export/wav.ts');
 const encode=async b=>btoa(String.fromCharCode(...new Uint8Array(await b.arrayBuffer())));
 results.wavBytes={};
 const engine=await AudioEngine.create(),signal=new AbortController().signal;
 let target,insertKey;
 const recordings = new Map();
 const db=x=>x>0?10*Math.log10(x):null;
 function onset(c,threshold=.01){
  let peak=0; for(let i=0;i<c.left.length;i++)peak=Math.max(peak,Math.abs(c.left[i]),Math.abs(c.right[i]));
  return c.left.findIndex((v,i)=>Math.max(Math.abs(v),Math.abs(c.right[i]))>=peak*threshold);
 }
 function range(c,origin,[a,b]){
  const i=origin+Math.round(a*c.rate/1000),j=origin+Math.round(b*c.rate/1000);
  if(j>c.left.length || i<0)throw Error('Incomplete phase window.');
  const L=c.left.subarray(i,j),R=c.right.subarray(i,j);
  let total=0;for(let k=0;k<L.length;k++)total+=(L[k]**2+R[k]**2)*.5;
  const {step,power}=spectrumFrames(L,R,c.rate);
  return {rmsDb:db(total/L.length),bands:bands.map(([lo,hi])=>bandPower(power,step,lo,hi))};
 }
 function summarize(c){
  const q=analyse(c),m=q.frames[0],s=spectrumFrames(c.left,c.right,c.rate);
  return {sampleRate:c.rate,samples:c.left.length,rmsDb:q.level,centroid:m.centroid,above1kPct:100*10**(m.high/10),above5kPct:100*bandPower(s.power,s.step,5000,20000)/bandPower(s.power,s.step,20,20000),riseMs:q.attack,sidePct:q.width,
   thresholds:thresholds.map(frac=>{
    const i=onset(c,frac),parts=windows.map(w=>range(c,i,w));
    const highDb=parts.map(p=>p.bands[0]>0?db(p.bands[0])-20-q.level:null);
    return {pct:100*frac,onsetMs:1000*i/c.rate,highDb,rmsDb:parts.map(p=>p.rmsDb-20-q.level),highDecayDb:highDb[2]-highDb[0]};
   })};
 }
 function crossing(S,M,C){
  let max=0,ss=0;
  for(const ch of ['left','right'])for(let i=0;i<C[ch].length;i++){
   const e=C[ch][i]-M[ch][i]-S[ch][i];
   max=Math.max(max,Math.abs(e));ss+=e**2;
  }
  const i=results.current?Math.round(results.current.traceOriginMs*C.rate/1000):onset(C);
  const powers=windows.map(w=>[S,M,C].map(c=>range(c,i,w).bands));
  return {maxReconstructionError:max,rmsReconstructionError:Math.sqrt(ss/(2*C.left.length)),originMs:1000*i/C.rate,
    bands:Object.fromEntries(bands.map(([a,b],k)=>[a+'–'+b,powers.map(([S,M,C])=>{
     const x=C[k]-S[k]-M[k];
     return {samplePower:S[k],modelPower:M[k],combinedPower:C[k],crossPower:x,normalizedCross:S[k]*M[k]?x/(2*Math.sqrt(S[k]*M[k])):null,changeDb:S[k]+M[k]>0?db(C[k]/(S[k]+M[k])):null};
    })]))};
 }
 function modal(a){
  if(!a)return;
  const d=a.diagnostics,f=d?.contact;
  const high=v=>a.partials.reduce((sum,p,i)=>sum+(p.hz>=5000 && p.hz<=20000?(v[i]||0):0),0);
  return {modes:a.modes,highestHz:a.highestHz,quality:d?.quality,evolving:a.evolving,velocityPickup:d?.velocityPickup,contacts:a.impacts,open:a.open,fret:a.fret,initialEnergy:d?.initialEnergy,
    contact:f&&{firstMs:f.firstMs,impulses:f.points.map(x=>x.impacts),peakImpulse:f.maxImpulse,transferred:f.transferred,dissipated:f.dissipated,stored:f.stored,highBefore:high(f.before),highAfter:high(f.after)},
    frames:d&&[0,4,5,8,10,20,40,60,80,120,180].map(ms=>d.frames.reduce((a,b)=>Math.abs(a.ms-ms)<Math.abs(b.ms-ms)?a:b)).map(x=>({ms:x.ms,hz:x.fundamental,active:x.active,actualHigh:high(x.actual),freeHigh:high(x.free)}))};
 }
 async function render(path,settings={},override,variation,insert){
  const track=structuredClone(tr),n=track.notes.find(n=>n.id===id);
  // A note offset can mask or clamp the shared control. Change only the
  // requested effective parameter on this private copy.
  function vary(group,key,value){
   const knob=stringKnobs.find(k=>k.section===group && k.key===key);
   if(knob && n.noteColour?.offsets)delete n.noteColour.offsets[knob.id];
   if(group==='articulation')track.articulation[key]=value;
   else track.articulation.physical[group][key]=value;
  }
  if(insert)Object.assign(track.mixEffects.processing.compressor,insert);
  if(variation){
   if(variation.velocity)n.velocity=variation.velocity;
   if(variation.key){n.key=variation.key;n.fingering={string:variation.string};}
   if(variation.position)vary('articulation','position',variation.position);
   if(variation.strike){n.actions={...n.actions,strike:variation.strike};n.articulation=variation.strike;}
  }
  if(override)vary(...override);
  for(const [key,value] of Object.entries(settings)){
   const k=contourKnobs.find(k=>k.key===key);
   n.contour=setContour(n.contour,k,value,contourValue(k,track.contour));
  }
  const session=auditionProject(song,track,{path,mode:'notes',selection:[id],seconds,room:false,master:false});
  const event=buildPlan(session).events.find(e=>e.on),info=auditionInfo(session);
  if(info.velocity!==(variation?.velocity??98)-2 || info.key!==(variation?.key??43))throw Error('Unexpected note or velocity: '+JSON.stringify(info));
  let trace;
  const blob=await engine.renderWav(session,signal,()=>{},undefined,{seconds,receive:t=>trace=t});
  const pcm=cut(await engine.voiceContext.decodeAudioData(await blob.arrayBuffer()),0,seconds);
  if(!variation&&!override){
   const key=insert?insertKey:path!=='current'?path:settings===alt?'trial':Object.keys(settings).length?'zeroTrims':'current';
   if(!recordings.has(key)){
    recordings.set(key,pcm);
    if(capture) {
    if(pcm.rate!==48000 || pcm.left.length!==10752)throw Error('Expected 224 ms at 48 kHz.');
    const bytes=(await blob.arrayBuffer()).slice(44,44+10752*4);
    results.wavBytes[key]=await encode(pcmWav([bytes],48000,10752));
    if(key==='current'||key==='trial'){
      for(const s of trace.stages)results.wavBytes[key+'-'+s.name.replaceAll(' ','-')]=await encode(stereoWav(s.audio,0));
    }
   }
   }
  }
  const taps=Object.fromEntries(trace.stages.map(s=>[s.name,cut(s.audio,0,seconds)]));
  const C=taps['Combined signal'],M=taps['Physical model'],S=taps['Mechanical contact']||taps.SoundFont;
  const origin=(path==='current'?results.current?.traceOriginMs:null)??1000*onset(C||M||S)/(C||M||S).rate;
  if(path==='current' && (!C || !M || !S))throw Error('Expected both source layers on this G2.');
  const stages={};
  for(const stage of trace.stages){
   const c=taps[stage.name],p=windows.map(([a,b])=>inspectStage(stage,{align:false,startMs:origin+a,endMs:origin+b,pitchHz:440*2**((info.key-69)/12),lowHz:5000,highHz:20000}));
   stages[stage.name]={onsetMs:1000*onset(c)/c.rate,rmsDb:p.map(x=>x.level),highDb:p.map(x=>x.bandDb),edgeSensitive:p.map(x=>x.edgeSensitive)};
  }
  const cross=C&&crossing(S,M,C);
  if(cross?.maxReconstructionError>1e-6)throw Error('Source reconstruction exceeded 1e-6 peak.');
  return {info,seed:event.touch?.seed,contour:event.touch?.contour,sampleAttacks:trace.sampleAttacks,releaseMs:trace.releaseMs,modal:modal(trace.attacks[0]),source:summarize(C||M||S),wav:summarize(pcm),cross,traceOriginMs:origin,stages};
 }
 try{
  if(kind==='variations'){
  results.variations=[];
  for(const variation of [{key:38,string:1},{key:50,string:0},{key:43,string:1},{velocity:62},{velocity:122},{position:20},{position:85},{strike:'finger'},{strike:'slap'},{strike:'pick'}]){
   const a=await render('current',{},undefined,variation);
   const b=await render('current',alt,undefined,variation);
   if(a.seed!==b.seed || a.info.velocity!==b.info.velocity || a.info.key!==b.info.key)throw Error('Paired settings differ.');
   const compact=v=>({key:v.info.key,velocity:v.info.velocity,open:v.info.open,fret:v.info.fret,technique:v.info.technique,contacts:v.modal.contacts,centroid:v.wav.centroid,highDb:v.wav.thresholds[0].highDb.slice(0,3),rmsDb:v.wav.thresholds[0].rmsDb.slice(0,3),crossDb:v.cross?.bands?.['5000–20000'].slice(0,3).map(x=>x.changeDb),maxError:v.cross?.maxReconstructionError});
   const before=compact(a),after=compact(b);
   const deltaHighDb=before.highDb.map((x,i)=>after.highDb[i]-x);
   results.variations.push({variation,before,after,deltaHighDb});
   console.log('G2 variation',JSON.stringify(variation));
  }
   return results;
  }
  results.current=await render('current');
  results.model=await render('model');
  results.sample=await render('sample');
  results.trial=await render('current',alt);
  if(trims.length)results.zeroTrims=await render('current',Object.fromEntries(trims.map(k=>[k.key,0])));
  for(const key of ['model','sample','trial','zeroTrims']) {
   if(results[key] && results[key].seed!==results.current.seed) throw Error('Seed changed between renders.');
  }
  if(trims.length) {
   const a=recordings.get('current'),b=recordings.get('zeroTrims');
   let peak=0;
   for(const channel of ['left','right'])for(let i=0;i<a.left.length;i++) peak=Math.max(peak,Math.abs(a[channel][i]-b[channel][i]));
   results.zeroTrimPeakDelta=peak;
   if(peak && trims.every(k=>profile[k.key]===0))throw Error('Unchanged trim settings did not render identically.');
  }
  if(dynamics && tr.mixEffects?.processing?.compressor?.enabled) {
   results.compressorSettings={...tr.mixEffects.processing.compressor};
   results.dynamics=[];
   const variants={bypass:{enabled:false},quickAttack:{attack:1},quickRelease:{release:8},both:{attack:1,release:8},half:{mix:50}};
   for(const [name,settings] of Object.entries(variants)) {
    for(const trial of [false,true]) {
      insertKey=name+(trial?'-trial':'-current');
      console.log('G2 compressor',insertKey);
      const q=await render('current',trial?alt:{},undefined,undefined,settings);
      results.dynamics.push(insertKey);
      results[insertKey]={settings,trial,source:q.source.thresholds[0],wav:q.wav};
    }
   }
  }
  if(reference) {
   const audio=await engine.voiceContext.decodeAudioData(Uint8Array.from(atob(reference),v=>v.charCodeAt(0)).buffer);
   if(audio.length<Math.round(audio.sampleRate*seconds))throw Error('Reference shorter than 224 ms.');
   target=cut(audio,0,seconds);
   results.reference={wav:summarize(target)};
   const {compareWave}=await import('/src/audio/match-wave.ts');
   const {describeObjectives,compareObjectives,defaultPriorities}=await import('/src/audio/match-objectives.ts');
   const {matchSegments}=await import('/src/audio/match-reference.ts');
   const segments=matchSegments(auditionProject(song,tr,{path:'current',mode:'notes',selection:[id],seconds,room:false,master:false}),seconds);
   const expected=describeObjectives(target,segments);
   results.priorities=priorities ? Object.fromEntries(Object.keys(defaultPriorities).map(k=>[k,priorities[k]??0])) : defaultPriorities;
   for(const [key,pcm] of recordings) {
    const wave=compareWave(target,pcm);
    const {error,components}=compareObjectives(expected,describeObjectives(pcm,segments),results.priorities,wave);
    results[key].comparison={wave,weightedError100:error*100,components,
     highDeltasDb:results[key].wav.thresholds.map((w,i)=>w.highDb.map((v,j)=>v-results.reference.wav.thresholds[i].highDb[j]))};
   }
  }
  if(sweep){
   results.sensitivity=[];
   const current=results.current,base=current.wav.thresholds[0];
   const options=[
    ['material.decay',effective.physical.material.decay===0?15:0],['material.decay',40],['material.damping',40],
    ['strings.pickup',15],['strings.pickup',55],['strings.action',46],
    ['contact.duration',80],['frets.enabled',false],['frets.residual',80],['frets.reboundTime',80],
    ['vibration.coupling',0],['vibration.body',0],['companion.enabled',false],
    ...trims.map(k=>[k.key,k.key.endsWith('Attack')?-3:3])
   ];
   for(const [key,value] of options){
    console.log('G2 probe',key,value);
    const [group,param]=key.split('.');
    const obj=effective.physical[group];
    if(param&&!obj)continue;
    const before=param?obj[param]??0:profile[key];
    if(before===value)continue;
    const v=await render('current',param?{}:{[key]:value},param?[group,param,value]:undefined);
    if(v.seed!==current.seed || v.info.velocity!==current.info.velocity)throw Error('Control seed or velocity changed.');
    const w=v.wav.thresholds[0];
    const delta=(x,y)=>x.slice(0,3).map((u,i)=>u-y[i]);
    const residual=q=>q.highDb[1]-.5*(q.highDb[0]+q.highDb[2]);
    results.sensitivity.push({key,before,value,contacts:v.modal?.contacts,
     deltaHighDb:delta(w.highDb,base.highDb),deltaRmsDb:delta(w.rmsDb,base.rmsDb),
     deltaRingVsFlanksDb:residual(w)-residual(base),
     fixedModelHighDbChange:delta(v.stages['Physical model'].highDb,current.stages['Physical model'].highDb),
     fixedSampleHighDbChange:delta(v.stages.SoundFont.highDb,current.stages.SoundFont.highDb),
     deltaOnsetMs:w.onsetMs-base.onsetMs,deltaCentroidHz:v.wav.centroid-current.wav.centroid,
     signedCrossEffectDb:v.cross.bands['5000–20000'].slice(0,3).map(x=>x.changeDb)});
   }
  }
  return results;
 }finally{engine?.dispose();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
// Adapted from tests/reference-match-browser.cjs.
function fixture(target) {
  const name = target ? 'Reference target' : 'Reference source';
  const notes = [0, 960, 2880].map((start, i) => ({
    id: 'hit' + i, key: 43, start, duration: 430, velocity: 98, articulation: 'pop',
    actions: { strike: 'pop', mute: 'none', transition: 'normal', bend: 2 },
    fingering: { string: 0 },
    ...(target && i === 1 && { noteColour: { profile: 'bass:material', offsets: { harmonics: -64 } } })
  }));
  const physical = {
    enabled: true, quality: 'high',
    vibration: { enabled: true, coupling: 42, body: 45 },
    material: { preset: 'custom', stiffness: 83, density: 73, damping: 15, roughness: 64,
      hardness: 87, harmonics: target ? 72 : 40, decay: 6, inharmonicity: 58, resonance: 78 },
    strings: { gauge: 50, tension: 41, scale: 34.21, action: 90, sympathy: 30, pickup: 28, winding: 'round' },
    contact: { hardness: 85, duration: 33, displacement: 65, impact: 50, brightness: 50, tail: 50, releaseNoise: 15 },
    companion: { enabled: false, count: 1, material: 'steel', interval: 12, volume: 35, velocity: 50,
      offset: 2.5, detune: 3, duration: 90, damping: 42, attack: 23, release: 41, pan: 0, noise: 18, strike: 'shared' }
  };
  return {
    version: 2, name, bpm: 120, timeSignature: [4, 4], bars: 1, seed: 634, masterVolume: 65,
    tracks: [{
      id: 'bass', name: 'Slap Bass 1', muted: false, solo: false, notes, modelling: { override: 'bass' },
      instrument: { name: 'Slap Bass 1', program: 36, bankMSB: 0, bankLSB: 0, isDrum: false },
      sound: { volume: 80, pan: 0, reverb: 0, echo: 0, pitch: 0, tone: 50,
        repetition: { voices: 1, offsetMs: 0, random: false } },
      articulation: { enabled: true, blend: 100, strength: 55, stiffness: 33, damping: 14, buzz: 35,
        contact: 45, friction: 30, position: 64, legato: 80, variation: 0, physical }
    }]
  };
}
