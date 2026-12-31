// Run node tests/shape-queue-browser.cjs STUDIO_ROOT OUTPUT_PATH [baseline].
// Requires playwright-core and CHROMIUM_PATH. The optional baseline switch
// expects the old deferred-shape bug, for comparison with an RC53 checkout.
'use strict';
const fs=require('node:fs'),path=require('node:path');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto'),{createRequire}=require('node:module');
const {pathToFileURL}=require('node:url');
const {chromium}=require('playwright-core');
const root=path.resolve(process.argv[2]),out=path.resolve(process.argv[3]),baseline=process.argv[4]==='baseline';
const use=createRequire(path.join(root,'package.json'));
fs.mkdirSync(out,{recursive:true});
const sha=b=>createHash('sha256').update(b).digest('hex');
const store=(file,data)=>fs.writeFileSync(path.join(out,file),data);
const json=(name,x)=>store(name+'.json',JSON.stringify(x,null,2)+'\n');
const csv=(name,rows)=>store(name+'.csv',[Object.keys(rows[0]),...rows.map(r=>Object.values(r))].map(x=>x.join(',')).join('\n')+'\n');

// Only live measurements use this observer. It reports the shape actually
// consumed at note-on, after SpessaSynth has scheduled it. No synth methods,
// times, queue contents, or audio are replaced. WAV tests use the stock bundle.
async function observer(build){
 const entry=path.resolve(root,'src/audio/instrument-processor.ts');
 const r=await build({configFile:false,root,publicDir:false,logLevel:'error',plugins:[{
   name:'report-consumed-shapes',enforce:'pre',transform(code,id){
    if(id!==entry)return;
    const mark='shape = queue?.shift();',listen='if (data.type === \'inspect\') {';
    assert.ok(code.includes(mark)&&code.includes(listen));
    return code.replace(mark,mark+' this.reportPort?.postMessage({channel,key,velocity,contour:shape?.touch?.contour,attenuation:shape?.attenuation??0,sampleFrame:currentFrame});')
      .replace(listen,"if(data.type==='observe'){this.reportPort=data.port;return;}"+listen);
   }
 }],build:{write:false,target:'es2022',minify:true,lib:{entry,name:'SchregerAudio',formats:['iife']}}});
 const b=Array.isArray(r)?r[0]:r,code=b.output.find(x=>x.type==='chunk'&&x.isEntry).code;
 assert.ok(code.includes('reportPort'));return code;
}

async function setup(page,url){
 page.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,200))});
 await page.addInitScript(()=>{window.AudioContext=class extends window.AudioContext{constructor(o){super({...o,sampleRate:48000})}}});
 await page.goto(url+'package.json');
 await page.evaluate(async()=>{
  const {AudioEngine}=await import('/src/audio/engine.ts');
  const {soundFontId}=await import('/src/core/soundfont.ts');
  const {createProject,makeTrack,patchId,parseProject}=await import('/src/core/project.ts');
  const {makeEnhancement,enhancementFor}=await import('/src/core/enhancement.ts');
  const {random01,attackVelocity,attackAttenuation}=await import('/src/audio/plan.ts');
  const engine=await AudioEngine.create(),blob=await (await fetch('/soundfonts/musescore-general.sf3')).blob();
  const id=await soundFontId(await blob.arrayBuffer());
  await engine.importSoundFont({id,name:'MuseScore General',data:blob});
  if(!engine.generalDigest)throw Error('Missing bank digest');
  const banks=engine.library;
  const preset=(index,program)=>banks[index].presets.find(p=>p.program===program&&!p.isDrum&&!p.bankMSB&&!p.bankLSB);
  const make=(bank,pattern,key,durations,step=240)=>{
   const track=makeTrack(preset(bank,0));
   // Archived RC53 Natural recommendations for these two piano presets.
   const profile={summary:'Piano playback test',patch:patchId(track.instrument),
    digest:bank?id:engine.generalDigest,variation:bank ? .24 : .14,
    contour:bank?{arcEnd3:-.2,arcEnd4:-.2}:{arcBody2:.2,arcEnd2:-.3,arcEnd3:-.4,arcEnd4:-.5}};
   track.enhancement=makeEnhancement(profile,65,'natural');
   track.id='track'+bank+'-'+key;
   track.notes=Array.from(pattern,(mark,i)=>({id:track.id+'-'+i,start:i*step,duration:durations[i]??durations[0],velocity:88,key,...(mark==='P'?{protected:true}:{})}));
   return track;
  };
  const score=()=>({...createProject(),bpm:120,seed:314159,bars:1,tracks:[]});
  window.exportPair=async(bank,mode)=>{
   const song=score(),track=make(bank,'PE',60,[160]);
   song.tracks.push(track);
   if(mode==='written'||mode==='swapped'){
    // Private contours give an independent reference. The note contour
    // path already fills its own neutral slots without using enhancement.
    const n=track.notes[1],delta=enhancementFor(track,n,undefined,random01(song.seed,n.id,0)*2-1,engine.generalDigest);
    if(!delta)throw Error('Missing piano recommendation');
    track.notes[mode==='written'?1:0].contour=delta;
    delete track.enhancement;
   } else if(mode==='zero')track.enhancement.amount=0;
   else if(mode==='original')delete track.enhancement;
   const saved=JSON.stringify(song),reopened=parseProject(saved);
   const start=performance.now();
   const wav=await engine.renderWav(reopened,new AbortController().signal,()=>{},undefined,undefined,.47);
   const bytes=new Uint8Array(await wav.arrayBuffer());
   let b='';for(let i=0;i<bytes.length;i+=32000)b+=String.fromCharCode(...bytes.subarray(i,i+32000));
   return {b:btoa(b),saved,ms:performance.now()-start};
  };
  window.startLoop=async()=>{
   const scene=score(),sent=[],heard=[],receivers=[];
   for(let index=0;index<2;index++){
    const current=banks[index],bank=engine.banks.get(current.id);
    const pipe=new MessageChannel();
    receivers.push(pipe.port1);pipe.port1.onmessage=e=>heard.push({bank:index,...e.data});
    bank.routes.node.port.postMessage({type:'observe',port:pipe.port2},[pipe.port2]);
    const fade=make(index,'PEP',65,[95],144);
    const {name,program,bankMSB,bankLSB}=preset(index,1);
    fade.variation={mode:'velocity',threshold:88,fade:16,alternate:{name,program,bankMSB,bankLSB}};
    const zero=make(index,'PE',67,[130]);zero.enhancement.amount=0;
    const split=make(index,'PEPE',69,[85],110);
    split.variation={mode:'velocity',threshold:88,alternate:{name,program,bankMSB,bankLSB}};
    for(const [i,n]of split.notes.entries())n.velocity=i<2?80:100;
    scene.tracks.push(make(index,'PE',60,[160]),make(index,'EP',61,[160]),
     make(index,'PEPPEE',62,[56],72),make(index,'PEP',64,[315,118,180],170),fade,zero,split);
   }
   const send=engine.sendEvent.bind(engine);
   engine.sendEvent=(bank,channel,e,time)=>{
    if(e.on&&attackVelocity(e))sent.push({bank:bank.id===id?1:0,channel,key:e.key,velocity:attackVelocity(e),
      contour:e.touch?.contour,attenuation:attackAttenuation(e),relative:time-engine.session.start,
      ahead:time-engine.voiceContext.currentTime,neutral:!!e.reserveShape});
    return send(bank,channel,e,time);
   };
   const meter=engine.voiceContext.createAnalyser();
   meter.fftSize=4096;engine.limiter.connect(meter);
   const samples=new Float32Array(meter.fftSize);let peak=0;
   const song=parseProject(JSON.stringify(scene));
   const ok=await engine.play(song,()=>{},{loop:true,metronome:false,editVelocities:true,loopEnd:540});
   if(!ok)throw Error('Unable to start engine');
   const start=performance.now(),duration=540/1920;
   while(performance.now()-start<8000 && engine.session){
    await new Promise(r=>setTimeout(r,12));
    meter.getFloatTimeDomainData(samples);
    for(const x of samples)peak=Math.max(peak,Math.abs(x));
    if(heard.length>=50*3 && engine.voiceContext.currentTime>engine.session.start+3*duration+.03)break;
   }
   engine.stop();await new Promise(r=>setTimeout(r,300));
   for(const port of receivers)port.close();
   return {sent,heard,peak,duration,song,digests:[engine.generalDigest,id]};
  };
  window.closeTest=()=>engine.dispose();
 });
}

async function main(){
 const {createServer,build}=await import(pathToFileURL(use.resolve('vite')).href);
 let served=0,liveCode;
 const plugin={name:'live-queue-check',configureServer(server){
  // AudioWorklet fetches can bypass a page's request interception. Serve
  // the observer only to the live context on this loopback server.
  server.middlewares.use((req,res,next)=>{
   if(!liveCode||req.url!=='/audio/spessasynth_processor.min.js')return next();
   served++;res.writeHead(200,{'Content-Type':'text/javascript','Cache-Control':'no-store'});res.end(liveCode);
  });
 }};
 const server=await createServer({root,plugins:[plugin],configFile:false,cacheDir:'.vite-shape-check',logLevel:'error',server:{host:'127.0.0.1',port:0,hmr:false}});
 let browser;
 try {
  await server.listen();
  const url=server.resolvedUrls.local[0],errors=[];
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--disable-gpu','--autoplay-policy=no-user-gesture-required']});
  const open=async code=>{
   const page=await browser.newPage({serviceWorkers:'block'});
   page.on('pageerror',e=>errors.push(String(e)));
   liveCode=code;
   await setup(page,url);return page;
  };
  const production=fs.readFileSync(path.join(root,'public/audio/spessasynth_processor.min.js'));
  const page=await open(),rows=[];
  for(const [index,name]of ['GeneralUser','MuseScore'].entries()){
   const audio={};
   for(const mode of ['auto','written','swapped','zero','original']){
    const {b,saved,ms}=await page.evaluate(([i,k])=>window.exportPair(i,k),[index,mode]);
    const wav=Buffer.from(b,'base64');audio[mode]=wav;
    if(mode==='auto')store(name+'.music.json',saved+'\n');
    if(['auto','written','swapped'].includes(mode))store(name+'-'+mode+'.wav',wav);
    let peak=0,first=0,remaining=0;
    for(let i=44;i<wav.length;i+=2){
     const x=wav.readInt16LE(i);
     peak=Math.max(peak,Math.abs(x));
     if(x!==audio.auto.readInt16LE(i)){if(i<44+4*6000)first++;else remaining++;}
    }
    assert.ok(peak>0&&peak<32767);
    rows.push({bank:name,mode,ms,peak,different_first_125ms:first,different_later:remaining,sha256:sha(wav)});
    console.log(name,mode,'changed from auto',first,remaining);
   }
   csv('Export',rows);
   assert.ok(audio.original.equals(audio.zero));
   assert.ok(!audio.auto.equals(audio.original));
   // Before the second note, the automatic track must be indistinguishable
   // from bypass. The old queue mistakenly applied the second attack here.
   const first=b=>b.subarray(44,44+4*6000);
   assert.equal(first(audio.auto).equals(first(audio.original)),!baseline);
   assert.ok(audio.auto.equals(baseline?audio.swapped:audio.written));
   assert.ok(!audio.auto.equals(baseline?audio.written:audio.swapped));
  }
  await page.evaluate(()=>window.closeTest());await page.close();
  console.log('PASS production PCM, private controls and zero bypass.');
  const code=await observer(build),live=await open(code);
  assert.ok(served,'Missing live observer');
  const {sent,heard,peak,duration,song,digests}=await live.evaluate(()=>window.startLoop());
  json('Loop.music',song);
  json('Live',{peak,duration,digests,production_sha256:sha(production),observed_sha256:sha(code),sent,heard,errors});
  assert.ok(peak>0);assert.deepEqual(errors,[]);
  const records=[];
  // Align by bank, channel and key. Each lane has its own FIFO. Ignore
  // attacks sent only as lookahead beyond the requested three passes.
  for(const bank of [0,1]){
   const lanes=[...new Set(sent.filter(s=>s.bank===bank).map(s=>s.channel))];
   for(const channel of lanes)for(const key of [60,61,62,64,65,67,69]){
    const match=s=>s.bank===bank&&s.channel===channel&&s.key===key;
    const planned=sent.filter(s=>match(s)&&s.relative<duration*3-.0001),actual=heard.filter(match);
    if(!planned.length)continue;
    assert.ok(actual.length>=planned.length,'Incomplete live run');
    for(let i=0;i<planned.length;i++){
     const a=planned[i],b=actual[i];
     const same=JSON.stringify(a.contour)===JSON.stringify(b.contour)&&a.attenuation===b.attenuation&&a.velocity===b.velocity;
     records.push({bank,channel,key,pass:Math.floor(a.relative/duration+1e-6)+1,index:i,planned:!!a.contour,received:!!b.contour,neutral:a.neutral,match:same});
    }
   }
  }
  csv('Attacks',records);
  assert.equal(records.length,2*3*(2+2+6+3+6+2+4));
  for(const b of [0,1]){
   const byBank=records.filter(r=>r.bank===b),bad=byBank.filter(r=>!r.match);
   console.log('Live bank',b,byBank.length,'attacks over 3 loop passes, mismatches',bad.length);
   if(!baseline)assert.equal(bad.length,0);
   if(baseline)assert.ok(bad.length>0);
  }
  assert.ok(!records.some(r=>r.key===67&&(r.neutral||r.received)));
  await live.evaluate(()=>window.closeTest());
  console.log('PASS observed sampler note-ons and repeat order.');
 }finally{await browser?.close();await server.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1});
