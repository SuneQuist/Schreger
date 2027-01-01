// Verify six full phrases scheduled together on a live Chromium AudioContext.
// node tests/rc642-live.cjs source-root Listening rc633|rc64|candidate
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {pathToFileURL}=require('node:url'),{createRequire}=require('node:module');
const assert=require('node:assert/strict');
const [rootArg,folderArg,stage]=process.argv.slice(2);
const variants={rc633:['01-Natural','02-Expressive'],rc64:['03-Velocity'],candidate:['04-Gestures','05-Complete']};
if(!Object.hasOwn(variants,stage))throw Error('Choose rc633, rc64 or candidate');
const root=path.resolve(rootArg),folder=path.resolve(folderArg),load=createRequire(path.join(root,'package.json'));
const cache=fs.mkdtempSync(path.join(os.tmpdir(),'schreger-live-'));
async function live(project){
 const engine=await window.running;
 const {parseProject}=await import('/src/core/project.ts');
 const {buildPlan,attackVelocity}=await import('/src/audio/plan.ts');
 const {activeStroke,replacesSample}=await import('/src/audio/articulation.ts');
 const p=parseProject(JSON.stringify(project));
 const json=JSON.stringify(p);
 const plan=buildPlan(p,false,engine.generalDigest,undefined,engine.voiceContext.sampleRate);
 const events=plan.events.filter(e=>!e.control&&!e.companion);
 const output={rate:engine.voiceContext.sampleRate,channels:plan.lanes.length,
   written:p.tracks.reduce((n,t)=>n+t.notes.length,0),planned:events.length,
   replaced:events.filter(e=>e.on&&activeStroke(e.stroke)&&replacesSample(e.stroke)).length,lateDispatches:0,maxStartErrorMs:0,peak:-120};
 const log=[];
 const previous=engine.sendEvent;
 engine.sendEvent=function(bank,channel,e,time){
   if(!e.control&&!e.companion){
     log.push([e.key,e.on,attackVelocity(e),time]);
     if(time<engine.voiceContext.currentTime-.005)output.lateDispatches++;
   }
   return previous.call(this,bank,channel,e,time);
 };
 const sample=setInterval(()=>output.peak=Math.max(output.peak,engine.healthMeters?.peak??-120),80);
 let finish,timeout,at;
 const ended=new Promise((resolve,reject)=>{
    finish=resolve;timeout=setTimeout(()=>reject(Error('Timed out during live playback')),30000);
 });
 try{
   if(!await engine.play(p,finish,{loop:false,metronome:false},(start,duration)=>{at=start;output.duration=duration;}))throw Error('Transport refused');
   await ended;
 }finally{clearTimeout(timeout);clearInterval(sample);engine.sendEvent=previous;}
 if(log.length!==events.length)throw Error('Dispatch mismatch '+log.length+' / '+events.length);
 for(let i=0;i<log.length;i++){
   const e=events[i],[key,on,v,time]=log[i];
   if(e.key!==key||e.on!==on||v!==attackVelocity(e))throw Error('Dispatch differs from plan at '+i);
   output.maxStartErrorMs=Math.max(output.maxStartErrorMs,1000*Math.abs(time-at-e.time));
 }
 Object.assign(output,{dispatched:log.length,context:engine.voiceContext.state,sourceUnchanged:json===JSON.stringify(p)});
 for(const k of ['maxTimerGapMs','lateBatches','maxNoteDelayMs','latePercent'])output[k]=engine.budget[k];
 return output;
}
(async()=>{
 const {createServer}=await import(pathToFileURL(load.resolve('vite')));
 const server=await createServer({root,configFile:false,cacheDir:cache,logLevel:'error',optimizeDeps:{include:['spessasynth_lib','spessasynth_core']},
  server:{host:'127.0.0.1',port:0,hmr:false,fs:{allow:[root,cache,fs.realpathSync(path.join(root,'node_modules'))]}}});
 let browser;
 try{
  await server.listen();
  browser=await load('playwright-core').chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--disable-dev-shm-usage']});
  const p=await browser.newPage(),errors=[];
  p.on('pageerror',err=>errors.push(err.message));
  await p.route('**/__live__.html',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><button>Start</button>'}));
  await p.goto(server.resolvedUrls.local[0]+'__live__.html');
  await p.evaluate(async()=>{
    const Base=AudioContext;
    window.AudioContext=class extends Base{constructor(options){super({...options,sampleRate:48000});}};
    const {AudioEngine}=await import('/src/audio/engine.ts');
    document.querySelector('button').onclick=()=>{window.running=AudioEngine.create();};
  });
  await p.locator('button').click();
  const results={};
  for(const label of variants[stage]){
    const scores=['Violin','Flute','Brass','Bass','Guitar','Piano'].map(part=>
      JSON.parse(fs.readFileSync(path.join(folder,'Projects',part+'-'+label+'.music.json'))));
    const full={...scores[0],name:'Six-part load check · '+label,masterVolume:17,tracks:scores.flatMap(p=>p.tracks)};
    const row=await p.evaluate(live,full);
    assert(row.peak>-95&&row.sourceUnchanged&&row.context==='running'&&!row.replaced&&row.written*2===row.dispatched,JSON.stringify(row));
    assert.deepEqual(errors,[]);
    results[label]=row;console.log(label,JSON.stringify(row));
  }
  fs.writeFileSync(path.join(folder,'Data',stage+'-live.json'),JSON.stringify(results,null,2)+'\n');
 }finally{await browser?.close();await server.close();fs.rmSync(cache,{recursive:true,force:true});}
})().catch(err=>{console.error(err);process.exitCode=1;});
