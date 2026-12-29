#!/usr/bin/env node
// Run against an extracted RC38 lab and RC39 studio with a prepared worklet.
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {createHash}=require('node:crypto');
const [checkout,folder,output,extra]=process.argv.slice(2);
if(!output)throw Error('Usage: node scripts/g2-stage-lab.cjs <RC39 checkout> <RC38 lab> <new report.json> [additional RC39 project]');
if(fs.existsSync(output))throw Error('Choose a new report file.');
const root=path.resolve(checkout),lab=path.resolve(folder);
const resolve=name=>require.resolve(name,{paths:[root,__dirname]});
const {chromium}=require(resolve('playwright-core'));
const {evaluate}=require(path.join(lab,'analysis/rescore.cjs'));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const project=fs.readFileSync(path.join(lab,'G2-RC38.music.json'),'utf8');
const reference=fs.readFileSync(path.join(lab,'original/A.wav'));
const baseline=fs.readFileSync(path.join(lab,'G2-RC38.wav')).subarray(44);
const bank=fs.readFileSync(path.join(root,'public/soundfonts/generaluser.sf2'));

async function render({project,audio,extra}){
  const {AudioEngine}=await import('/src/audio/engine.ts');
  const {auditionProject,auditionInfo,cut}=await import('/src/audio/reference.ts');
  const {parseProject}=await import('/src/core/project.ts');
  const {inspectTrace}=await import('/src/audio/stage-trace.ts');
  const engine=await AudioEngine.create(),signal=new AbortController().signal;
  const seconds=.224;
  const target=cut(await engine.voiceContext.decodeAudioData(Uint8Array.from(atob(audio),s=>s.charCodeAt(0)).buffer),0,seconds);
  const trials={};
  async function test(name,modify,source=project){
    console.log('Running '+name);
    const song=parseProject(source);
    const track=song.tracks.find(t=>t.notes.some(n=>n.key===43 && n.start===8645));
    const note=track.notes.find(n=>n.key===43 && n.start===8645);
    if(modify)modify(track,note);
    const session=auditionProject(song,track,{path:'current',mode:'notes',selection:[note.id],seconds,room:false,master:false});
    const info=auditionInfo(session);
    if(info.key!==43||info.velocity!==96)throw Error('Unexpected performance');
    let trace;
    const blob=await engine.renderWav(session,signal,()=>{},undefined,{seconds,receive:x=>trace=x});
    const report=inspectTrace(target,trace,440*2**((info.key-69)/12));
    if(!report || Math.abs(report.rows.at(-1).delayMs-6)>1e-8)throw Error('Missing trace or incorrect nominal master delay.');
    trials[name]={report,pcm:btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer(),44,10752*4)))};
  }
  try{
    await test('rc38');
    for(const follow of [0,45,45.2,45.4,45.6,45.8,46,46.6])await test('follow'+follow,t=>t.fingerprint.modes[3].follow=follow);
    await test('noCompanion',t=>t.articulation.physical.companion.enabled=false);
    await test('noCompanionFollow0',t=>{t.articulation.physical.companion.enabled=false;t.fingerprint.modes[3].follow=0;});
    await test('noFingerprint',t=>delete t.fingerprint);
    await test('pickup55',(t,n)=>{delete n.noteColour.offsets.pickup;t.articulation.physical.strings.pickup=55;});
    await test('defaultMaterialStiffness',(t,n)=>delete n.noteColour.offsets['material.stiffness']);
    await test('alternatePreset',t=>t.instrument={...t.instrument,name:'Slap Bass 2',program:37});
    if(extra)await test('rc39',undefined,extra);
    return trials;
  }finally{engine.dispose();}
}

(async()=>{
  const {createServer}=await import(pathToFileURL(resolve('vite')).href);
  const server=await createServer({root,configFile:false,logLevel:'error',
    server:{host:'127.0.0.1',port:0,hmr:false}});
  let browser;
  try {
    await server.listen();
    browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--autoplay-policy=no-user-gesture-required']});
    const page=await browser.newPage();
    await page.addInitScript(()=>{const Context=window.AudioContext;window.AudioContext=class extends Context{
      constructor(opts){super({...opts,sampleRate:48000});}}});
    page.on('console',e=>{if(e.type()==='error'||e.text().startsWith('Running '))console.log(e.text());});
    page.on('pageerror',e=>console.error(e.message));
    await page.goto(server.resolvedUrls.local[0]+'package.json');
    const trials=await page.evaluate(render,{project,audio:reference.toString('base64'),extra:extra?fs.readFileSync(extra,'utf8'):null});
    for(const [name,v] of Object.entries(trials)){
      const bytes=Buffer.from(v.pcm,'base64');
      delete v.pcm;
      if(name==='rc38' && !bytes.equals(baseline))throw Error('G2-RC38.wav failed sample verification.');
      const read=offset=>Float32Array.from({length:10752},(_,i)=>{
        const value=bytes.readInt16LE(4*i+offset);
        return value/(value<0?32768:32767);
      });
      const score=evaluate({left:read(0),right:read(2),rate:48000});
      v.frozen={error:score.score,correlation:score.correlation,centroidHz:score.centroidHz};
      v.pcmSHA256=hash(bytes);
      console.log(name,v.frozen.error.toFixed(3),v.frozen.correlation.toFixed(4),
        v.report.rows.at(-1).delta.lower.toFixed(2),v.report.rows.at(-1).delta.upper.toFixed(2));
    }
    if(trials.noCompanion.pcmSHA256!==trials.noCompanionFollow0.pcmSHA256)throw Error('Unexpected shift at the played pitch.');
    const data={browser:browser.version(),bankSHA256:hash(bank),referenceSHA256:hash(reference),trials};
    fs.writeFileSync(output,JSON.stringify(data,null,2)+'\n',{flag:'wx'});
  }finally{await browser?.close();await server.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
