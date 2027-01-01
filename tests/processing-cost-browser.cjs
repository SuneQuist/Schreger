// Run from Studio after npm run build. Arguments are a baseline worklet,
// candidate worklet, a stereo 16-bit 48 kHz WAV, and browser engine name.
// Exercises the compiled registerProcessor entry points in the browser's JS
// runtime under a synthetic 128-frame host. This isolates the master stage.
// Wall time here is not a measurement of hardware latency or frame drops.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const pw=require('playwright-core');
const [before,after,wav,kind='webkit']=process.argv.slice(2);
(async()=>{
 const bytes=fs.readFileSync(wav);
 assert.equal(bytes.readUInt16LE(22),2);
 assert.equal(bytes.readUInt32LE(24),48000);
 assert.equal(bytes.readUInt16LE(34),16);
 assert.equal(bytes.toString('ascii',36,40),'data');
 const options=kind==='chromium'?{executablePath:process.env.CHROMIUM_PATH}:{};
 const browser=await pw[kind].launch(options);
 try{
  const page=await browser.newPage();
  await page.evaluate(()=>{
   window.currentFrame=window.currentTime=0;
   window.sampleRate=48000;
   window.registered=[];
   window.registerProcessor=(name,ctor)=>{if(name==='schreger-processing')window.registered.push(ctor)};
   window.AudioWorkletProcessor=class{port={postMessage:m=>{if(!this.last||Number.isFinite(m.peak))this.last=m}}};
  });
  for(const name of [before,after])await page.addScriptTag({path:path.resolve(name)});
  const data=await page.evaluate(bytes=>{
   const pcm=new Int16Array(Uint8Array.from(atob(bytes),c=>c.charCodeAt(0)).buffer);
   const blocks=[];
   for(let i=0;i+256<=pcm.length;i+=256){
    const l=new Float32Array(128),r=new Float32Array(128);
    for(let j=0;j<128;j++){l[j]=pcm[i+2*j]/32768;r[j]=pcm[i+2*j+1]/32768;}
    blocks.push([[l,r],[l,r]]);
   }
   if(!blocks.length || registered.length!==2)throw Error('Missing audio or worklet');
   const expected=new Float32Array(blocks.length*256);
   const output=[[new Float32Array(128),new Float32Array(128)]];
   function run(index,display,verify=false){
    const instance=new registered[index]();
    const send=(type,value)=>instance.port.onmessage({data:{type,value}});
    send('monitor',true);
    if(index)send('truePeakDisplay',display);
    let at=0,peak=0;
    const clock=performance.now();
    for(let cycle=0;cycle<(verify?1:3);cycle++)for(const input of blocks){
     window.currentFrame=at;
     window.currentTime=at/48000;
     instance.process(input,output);
     if(verify){
      for(let j=0;j<2;j++)for(let n=0;n<128;n++){
       const sample=output[0][j][n],position=2*at+2*n+j;
       if(index && !Object.is(sample,expected[position]))throw Error('PCM differs at '+position);
       if(!index)expected[position]=sample;
       peak=Math.max(peak,Math.abs(sample));
      }
     }
     at+=128;
    }
    const ms=performance.now()-clock;
    if(verify && !(peak>0))throw Error('Silent output');
    return {ms,meters:instance.last};
   }
   const old=run(0,true,true),next=run(1,false,true),display=run(1,true,true);
   const times=[[],[],[]];
   for(let i=0;i<12;i++){
    for(let j=0;j<3;j++){
     const mode=(i+j)%3;
     const duration=run(mode===0?0:1,mode===2).ms;
     if(i>=3)times[mode].push(duration);
    }
   }
   const median=times.map(a=>[...a].sort((a,b)=>a-b)[4]);
   return {frames:blocks.length*128,pcmEqual:true,old:old.meters,next:next.meters,display:display.meters,
      timedAudioSeconds:blocks.length*128/48000*3,ms:times,medianMs:median};
  },bytes.subarray(44).toString('base64'));
  assert.deepEqual(data.old,data.display);
  const {truePeak,...old}=data.old,{truePeak:unused,...next}=data.next;
  assert.ok(Number.isFinite(truePeak));
  assert.deepEqual(old,next);
  console.log(JSON.stringify({kind,version:browser.version(),fixture:path.basename(wav),...data},null,2));
 }finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1;});
