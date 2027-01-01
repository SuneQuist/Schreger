// Run from Studio with Chromium, both local SoundFonts and Playwright Core.
// node tests/controller-listening.cjs ../Study/Controller-audio
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const {controllerMidi}=require('./controller-fixture.cjs');
async function initialize(){
  const Base=AudioContext;
  window.AudioContext=class extends Base{constructor(options){super({...options,sampleRate:48000});}};
  const {AudioEngine}=await import('/src/audio/engine.ts');
  document.querySelector('button').onclick=()=>{window.audio=AudioEngine.create();};
}
async function prepare(bank){
  const engine=await window.audio;
  const {downloadMuseScoreGeneral,MUSESCORE_GENERAL}=await import('/src/core/soundfont.ts');
  const {makeTrack}=await import('/src/core/project.ts');
  const {newPart}=await import('/src/core/intelligence.ts');
  const {analyzeInstrument}=await import('/src/audio/instrument-analysis.ts');
  const {default:url}=await import('/src/audio/instrument-worker.ts?worker&url');
  if(bank==='MuseScore')await engine.importSoundFont(await downloadMuseScoreGeneral('/'));
  window.patch=engine.library.find(b=>b.id===(bank==='GeneralUser'?'generaluser':MUSESCORE_GENERAL.id))
    .presets.find(p=>!p.isDrum&&!p.bankMSB&&!p.bankLSB&&!p.program);
  window.profile=await analyzeInstrument(newPart(makeTrack(window.patch)),engine,url,AbortSignal.timeout(90000));
  if(!window.profile)throw Error('Missing preset measurement');
  return [window.patch.name,window.profile.regions.length];
}
async function take({bytes,name,review}){
  const {parseMidi}=await import('/src/core/import/midi.ts');
  const {openImportedScore}=await import('/src/core/import/placement.ts');
  const {newPart}=await import('/src/core/intelligence.ts');
  const {parseProject}=await import('/src/core/project.ts');
  const {naturalOptions,reconstructScore}=await import('/src/core/reconstruct-score.ts');
  const {approveReconstruction}=await import('/src/core/reconstruction.ts');
  const {buildPlan,attackVelocity}=await import('/src/audio/plan.ts');
  const engine=await window.audio;
  const score=parseMidi(new Uint8Array(bytes));
  const {project}=openImportedScore(score,[{part:score.parts[0],instrument:window.patch}]);
  project.tracks=project.tracks.map(newPart);
  project.seed=641;project.name=name;project.masterVolume=35;
  const t=project.tracks[0];t.id='piano';t.intelligence.profile=window.profile;
  t.notes.forEach((n,i)=>n.id='attack-'+i);
  const scope=new Map([[t.id,new Set(t.notes.map(n=>n.id))]]);
  const rows=reconstructScore(project,{...naturalOptions,strength:82},scope);
  const p=parseProject(JSON.stringify(review?approveReconstruction(project,rows,scope):project));
  const plan=buildPlan(p,false,engine.generalDigest,undefined,engine.voiceContext.sampleRate);
  const attacks=plan.events.filter(e=>e.on&&!e.control&&!e.companion).map(e=>attackVelocity(e));
  const wav=await engine.renderWav(p,AbortSignal.timeout(180000),()=>{});
  const data=await new Promise((ok,fail)=>{
    const reader=new FileReader();reader.onload=()=>ok(reader.result);reader.onerror=()=>fail(reader.error);reader.readAsDataURL(wav);
  });
  return {p,attacks,data};
}
(async()=>{
  const {createServer}=await import('vite');
  const target=path.resolve(process.argv[2]||'Controller-audio');
  fs.mkdirSync(target,{recursive:true});
  const cacheDir=fs.mkdtempSync(path.join(os.tmpdir(),'controller-audio-'));
  const server=await createServer({configFile:false,cacheDir,logLevel:'error',optimizeDeps:{include:['spessasynth_lib','spessasynth_core']},
    server:{host:'127.0.0.1',port:0,hmr:false,fs:{allow:[process.cwd(),cacheDir,fs.realpathSync('node_modules')]}}});
  let b;
  try{
    await server.listen();
    b=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
    const p=await b.newPage();
    await p.route('**/__test__.html',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><button>Start</button>'}));
    await p.goto(server.resolvedUrls.local[0]+'__test__.html');
    await p.evaluate(initialize);await p.locator('button').click();
    for(const bank of ['GeneralUser','MuseScore']){
      console.log(bank,await p.evaluate(prepare,bank));
      for(const fixture of ['setup','moving']){
        let before;
        for(const review of [false,true]){
          const name=bank+'-'+fixture+(review?'-2-Reevaluated':'-1-Original');
          const {p:project,attacks,data}=await p.evaluate(take,{name,review,bytes:Array.from(controllerMidi(fixture))});
          assert.equal(attacks.length,63);
          if(!review){before=project.tracks[0];assert(attacks.every(v=>v===126));}
          else{
            assert.deepEqual(project.tracks[0].notes,before.notes);
            assert.deepEqual(project.tracks[0].automation,before.automation);
            assert(new Set(attacks).size>=5);
          }
          fs.writeFileSync(path.join(target,name+'.music.json'),JSON.stringify(project,null,2)+'\n');
          fs.writeFileSync(path.join(target,name+'.wav'),Buffer.from(data.split(',')[1],'base64'));
          console.log(name,attacks.length,Math.min(...attacks),Math.max(...attacks),new Set(attacks).size);
        }
      }
    }
  }finally{await b?.close();await server.close();fs.rmSync(cacheDir,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
