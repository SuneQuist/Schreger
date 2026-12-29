#!/usr/bin/env node
// Run npm run prepare:audio first. Requires local GeneralUser GS, playwright-core
// and Chromium (set CHROMIUM_PATH to use an installed browser).
// node scripts/g2-replay.cjs <RC38 lab> <new folder> <take.music.json> [...]
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
const [lab,out,...files]=process.argv.slice(2);

async function run(){
  if(!lab||!out||!files.length)throw Error('Usage: node scripts/g2-replay.cjs <RC38 lab> <new folder> <take.music.json> [...]');
  if(fs.existsSync(out))throw Error('Choose a new output folder.');
  const names=files.map(file=>{
    const name=path.basename(file);
    if(!/^.+\.music\.json$/i.test(name))throw Error('Expected a saved .music.json project.');
    return name.replace(/\.music\.json$/i,'.wav');
  });
  if(new Set(names.map(n=>n.toLowerCase())).size!==names.length)throw Error('Choose distinct project filenames.');
  const {q,noteId,startTick}=JSON.parse(fs.readFileSync(path.join(lab,'original/method.json'),'utf8'));
  if(startTick!==8645||q.mode!=='notes'||q.selection.length!==1||q.selection[0]!==noteId||
      q.seconds!==.224||q.path!=='current'||q.room||q.master)throw Error('Expected the RC38 G2 Pop method.');
  const expected=fs.readFileSync(path.join(lab,'G2-RC38.wav'));
  const projects=[path.join(lab,'G2-RC38.music.json'),...files].map(f=>fs.readFileSync(f,'utf8'));

  const {chromium}=require('playwright-core');
  const {createServer}=await import('vite');
  const server=await createServer({root,logLevel:'error',server:{host:'127.0.0.1',port:0,hmr:false}});
  let browser;
  try{
    await server.listen();
    browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
      args:['--disable-gpu','--autoplay-policy=no-user-gesture-required']});
    const page=await browser.newPage({serviceWorkers:'block'});
    const url=server.resolvedUrls.local[0];
    await page.route('**/*',r=>r.request().url().startsWith(url)?r.continue():r.abort());
    await page.addInitScript(()=>{
      window.AudioContext=class extends window.AudioContext{
        constructor(opt){super({...opt,sampleRate:48000});}
      };
    });
    await page.goto(url+'package.json');
    const waves=await page.evaluate(async({projects,q,noteId,startTick})=>{
      const {AudioEngine}=await import('/src/audio/engine.ts');
      const {parseProject}=await import('/src/core/project.ts');
      const {auditionProject,auditionInfo}=await import('/src/audio/reference.ts');
      const engine=await AudioEngine.create(),signal=new AbortController().signal;
      const result=[];
      try{
        for(const raw of projects){
          const song=parseProject(raw);
          const track=song.tracks.find(t=>t.notes.some(n=>n.id===noteId&&n.start===startTick));
          if(!track)throw Error('The saved G2 Pop note is missing or moved.');
          const session=auditionProject(song,track,q);
          const info=auditionInfo(session);
          if(info.writtenVelocity!==98||info.velocity!==96||info.key!==43)throw Error('Unexpected G2 performance.');
          const blob=await engine.renderWav(session,signal,()=>{},undefined,undefined,q.seconds);
          // Keep the native PCM16 bytes and discard only the renderer's safety tail.
          const size=4*Math.round(48000*q.seconds);
          const wav=await blob.slice(0,44+size).arrayBuffer(),v=new DataView(wav);
          if(wav.byteLength!==44+size||v.getUint16(20,true)!==1||v.getUint16(22,true)!==2||
              v.getUint32(24,true)!==48000||v.getUint16(34,true)!==16||v.getUint32(36)!==0x64617461)
            throw Error('Expected stereo 48 kHz PCM16 from Schreger.');
          v.setUint32(4,size+36,true);
          v.setUint32(40,size,true);
          result.push(btoa(String.fromCharCode(...new Uint8Array(wav))));
        }
        return result;
      }finally{engine.dispose();}
    },{projects,q,noteId,startTick});
    if(!Buffer.from(waves[0],'base64').equals(expected))
      throw Error('RC38 replay differs. Check the SoundFont, Chromium version and prepared worklet.');
    console.log('RC38 baseline reproduced byte for byte.');
    fs.mkdirSync(out);
    for(const [i,name] of names.entries()){
      fs.writeFileSync(path.join(out,name),Buffer.from(waves[i+1],'base64'),{flag:'wx'});
      console.log(name);
    }
  }finally{await browser?.close();await server.close();}
}
run().catch(e=>{console.error(e.message);process.exitCode=1;});
