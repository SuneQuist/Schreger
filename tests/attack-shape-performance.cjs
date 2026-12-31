#!/usr/bin/env node
// Tested with Node 24.24.0. Uses loopback only. No SoundFont needed.
// CHROMIUM_PATH=/path/to/chromium node tests/attack-shape-performance.cjs <RC42 checkout> <RC38 lab folder>
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {createServer}=require('node:http');
const {createHash}=require('node:crypto');
const root=path.resolve(process.argv[2]||process.cwd());
const lab=path.resolve(process.argv[3]||path.join(__dirname,'..'));
const read=name=>fs.readFileSync(path.join(lab,name));
const hash=data=>createHash('sha256').update(data).digest('hex');
const dependency=name=>require(require.resolve(name,{paths:[root,__dirname]}));
const {buildSync}=dependency('esbuild');
const {chromium}=dependency('playwright-core');
const rate=48000,block=128,count=10752;
const keys=[43,38,45,41,48,36,47,50];
const sizes=[1,4,8];
const iterations=9;
const signal=read('G2-RC38.wav');
const sourceHash=Object.fromEntries(['src/audio/partial-path.ts','src/audio/bridge-voice.ts','src/audio/contact-return.ts','src/audio/attack-shape.ts','src/audio/ring-voice.ts','src/audio/treble-voice.ts','src/audio/note-detail.ts','src/audio/contour-voice.ts',
  'src/audio/resonance-voice.ts','src/core/contour.ts'].map(n=>[n,hash(fs.readFileSync(path.join(root,n)))]));
assert.equal(signal.readUInt16LE(20),1);
assert.equal(signal.readUInt16LE(22),2);
assert.equal(signal.readUInt32LE(24),rate);
assert.equal(signal.readUInt16LE(34),16);
assert.equal(signal.toString('ascii',36,40),'data');
assert.equal(signal.length,44+count*4);
const signalData=[0,1].map(ch=>Float32Array.from({length:count},(_,i)=>signal.readInt16LE(44+4*i+2*ch)/32768));
const method=JSON.parse(read('original/method.json'));
const score=JSON.parse(read('G2-RC38.music.json'));
const track=score.tracks.find(t=>t.notes.some(n=>n.id===method.noteId));
const note=track.notes.find(n=>n.id===method.noteId);
// Exercise all three transient rotations and all four treble filters in
// addition to the existing ring, bass and contact controls.
const detail={
  tip:1,woodTip:1,wireTurn:15,pickTip:1,bridgeMotion:55,bridgeRatio:14,gapDepth:-8,gapRatio:29,gapWidth:.7,
  strikeLift:3,strikeTime:14,strikeWidth:7,recovery:-1,recoveryTime:22,airSecond:.5,midSecond:1,
  ...Object.fromEntries(Array.from({length:6},(_,i)=>['turnBody'+(i+1),15])),
  ...Object.fromEntries(Array.from({length:7},(_,i)=>['touchReturn'+i,i%2?10:-10])),
  ...Object.fromEntries(Array.from({length:9},(_,i)=>['freeReturn'+i,i%2?10:-10])),
  midPulse:6,midOnset:1,midRise:2,midHold:6.5,midFall:2,midComp:20,midAngle:25,
  airPulse:3,airOnset:2,airRise:1,airHold:5,airFall:2.5,airComp:15,airAngle:-12,
  lowPulseTime:-.25,lowPunch:-1.5,lowAngle:-8,contactShape:100,lowStart:1,lowBody:-.4,
  midFront:4.3,airFront:-1,ringSpread:65,ringFocus:-3,ringRatio:18,
  presenceEarly:1,presenceBody:-2,presenceLate:1.2,
  brillianceEarly:-.5,brillianceBody:1,brillianceLate:2,
  sheenEarly:1.5,sheenBody:-1,sheenLate:.7,airBandEarly:1,airBandBody:2,airBandLate:3
};
const work=fs.mkdtempSync(path.join(os.tmpdir(),'contour-bench-'));
const entry=`
import {ContourVoice} from './src/audio/contour-voice';
import {resolvedContour,readContour} from './src/core/contour';
export {resolvedContour,readContour};
export class Voices {
  constructor({rate,keys,settings,fingerprint}) {
    // Each concurrent key owns independent sample and model filters. This
    // exercises the two DSP paths on the same input without running a bank.
    this.slots=keys.map(key=>['sample','model'].map(layer=>
      new ContourVoice(rate,key,settings,fingerprint,96,undefined,layer)));
  }
  block(input,offset,output,dest,n) {
    for(let ch=0;ch<2;ch++) {
      const o=output[ch], src=input[ch];
      o.fill(0,dest,dest+n);
      for(let j=0;j<this.slots.length;j++) {
        const v=this.slots[j][ch];
        for(let i=0;i<n;++i) o[dest+i]+=v.process(src[offset+i])/this.slots.length;
      }
    }
  }
}
`;
const worklet=`
class FilterProbe extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const p=options.processorOptions;
    this.input=p.input;
    this.voices=new Voices(p);
    this.pcm=[new Float32Array(p.frames),new Float32Array(p.frames)];
    this.length=p.frames;
    this.offset=0;
    this.blocks=0;
    this.gaps=0;this.frames=new Float64Array(84);
    this.firstFrame=-1;
  }
  process(inputs,outputs) {
    const out=outputs[0];
    if(this.firstFrame<0)this.firstFrame=currentFrame;
    this.frames[this.blocks]=currentFrame; if(this.blocks&&currentFrame!==this.frames[this.blocks-1]+out[0].length)this.gaps++;
    const n=Math.min(out[0].length,this.length-this.offset);
    this.voices.block(this.input,this.offset,out,0,n);
    for(let c=0;c<2;c++)this.pcm[c].set(out[c],this.offset);
    this.blocks++;
    this.offset+=n;
    if(this.offset===this.length) {
      this.port.postMessage({blocks:this.blocks,gaps:this.gaps,frames:this.frames,rate:sampleRate,pcm:this.pcm},
        this.pcm.map(x=>x.buffer));
      return false;
    }
    return true;
  }
}
registerProcessor('contour-probe',FilterProbe);
`;
function bundle(contents,format) {
  return buildSync({stdin:{contents,resolveDir:root,loader:'js'},target:'es2022',
    minify:true,bundle:true,write:false,platform:'browser',format}).outputFiles[0].text;
}
const file=path.join(work,'contour.cjs');
fs.writeFileSync(file,bundle(entry,'cjs'));
const {Voices,readContour,resolvedContour}=require(file);
assert.deepEqual(readContour(detail),detail);
const contour=resolvedContour(track.contour,note.contour);
const fp=note.fingerprint??track.fingerprint;
const layers=[
  {name:'flat',settings:{}},
  {name:'flat+detail',settings:detail},
  {name:'RC38',settings:contour,fingerprint:fp},
  {name:'RC38+detail',settings:{...contour,...detail},fingerprint:fp}
];
function config(layer,size) {return {...layer,keys:keys.slice(0,size),rate,frames:count};}
const makeOutput=()=>[new Float32Array(count),new Float32Array(count)];
function processRun(voices,output,span) {
  for(let offset=0;offset<count;offset+=span)
    voices.block(signalData,offset,output,offset,Math.min(span,count-offset));
}
const pcmHash=output=>hash(Buffer.concat(output.map(c=>Buffer.from(c.buffer))));
function reference(layer,size) {
  const x=makeOutput(),y=makeOutput();
  const opts=config(layer,size);
  processRun(new Voices(opts),x,block);
  processRun(new Voices(opts),y,37);
  assert.equal(pcmHash(x),pcmHash(y));
  assert.ok(x.every(c=>c.every(Number.isFinite)&&c.some(v=>v!==0)));
  return x;
}
function stat(samples) {
  const a=[...samples].sort((a,b)=>a-b);
  return {median:a[Math.floor(a.length/2)],min:a[0],max:a.at(-1),samples};
}
function cost() {
  assert.equal(typeof process.threadCpuUsage,'function','Use a Node release with threadCpuUsage');
  const output=makeOutput();
  let checksum=0;
  const profiles=[];
  // Prefill monomorphic paths and allow optimization before measurement.
  for(let round=0;round<4;round++)
    for(const layer of layers)processRun(new Voices(config(layer,4)),output,block);
  for(const size of sizes){
    const sample=layers.map(()=>({cpu:[],wall:[]}));
    for(let r=0;r<iterations;r++) {
      const sequence=r%2?[3,2,1,0]:[0,1,2,3];
      for(const index of sequence) {
        const cfg=config(layers[index],size);
        const reps=size===1?4:size===4?2:1;
        const groups=Array.from({length:reps},()=>new Voices(cfg));
        const start=process.threadCpuUsage(), clock=process.hrtime.bigint();
        for(const v of groups)processRun(v,output,block);
        const duration=Number(process.hrtime.bigint()-clock);
        const cpu=process.threadCpuUsage(start);
        const quanta=reps*count/block;
        sample[index].cpu.push((cpu.user+cpu.system)/quanta);
        sample[index].wall.push(duration/1000/quanta);
        checksum+=output[0][(r*817)%count];
      }
    }
    const stats=layers.map(({name},i)=>{
      const cpu=stat(sample[i].cpu);
      const wall=stat(sample[i].wall);
      return {name,cpuUsPerBlock:cpu,wallUsPerBlock:wall,fractionOfOneCore:cpu.median/1e6*rate/block};
    });
    const paired=[0,2].map(i=>{
      const deltaUs=stat(sample[i].cpu.map((x,r)=>sample[i+1].cpu[r]-x));
      return {base:layers[i].name,deltaUsPerBlock:deltaUs,deltaFractionOfOneCore:deltaUs.median/1e6*rate/block};
    });
    profiles.push({keys:size,voices:2*size,stats,paired});
  }
  assert.ok(Number.isFinite(checksum));
  return profiles;
}
async function parity(){
  const capture=[];
  const code=bundle(entry+worklet,'iife');
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    headless:true,args:['--disable-dev-shm-usage','--autoplay-policy=no-user-gesture-required','--mute-audio']});
  const server=createServer((req,res)=>{
    const js=req.url==='/probe.js';
    res.writeHead(200,{'Content-Type':js?'text/javascript':'text/html'});
    res.end(js?code:'<!DOCTYPE html><title>Local DSP check</title>');
  });
  try {
    await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));
    const page=await browser.newPage();
    page.on('console',e=>{if(e.type()==='error')console.error(e.text())});
    page.on('pageerror',e=>console.error(e));
    await page.goto('http://127.0.0.1:'+server.address().port+'/');
    const all=await page.evaluate(async({chan,specs})=>{
      const input=chan.map(x=>new Float32Array(Uint8Array.from(atob(x),c=>c.charCodeAt(0)).buffer));
      const url='/probe.js';
      const live=new AudioContext({sampleRate:48000,latencyHint:'interactive'});
      const run=async(spec,offline)=>{
        const ctx=offline?new OfflineAudioContext(2,spec.frames,spec.rate):live;
        if(offline)await ctx.audioWorklet.addModule(url);
        const node=new AudioWorkletNode(ctx,'contour-probe',{numberOfInputs:0,numberOfOutputs:1,
          outputChannelCount:[2],processorOptions:{...spec,input}});
        const done=new Promise((resolve,reject)=>{
          const timer=setTimeout(()=>reject(new Error('AudioWorklet timed out')),60000);
          node.port.onmessage=e=>{clearTimeout(timer);resolve(e.data)};
          node.onprocessorerror=()=>{clearTimeout(timer);reject(new Error('processor error'))};
        });
        node.connect(ctx.destination);
        const buf=offline?await ctx.startRendering():null;
        const r=await done;
        node.disconnect();
        if(buf)for(let c=0;c<2;c++) {
          const values=buf.getChannelData(c);
          if(values.some((v,i)=>v!==r.pcm[c][i]))throw new Error('Offline graph changed PCM');
        }
        return {...r,frames:Array.from(r.frames),
          pcm:r.pcm.map(ch=>btoa(String.fromCharCode(...new Uint8Array(ch.buffer))))};
      };
      try {
        await live.audioWorklet.addModule(url);
        await live.resume();
        const results=[];
        for(const spec of specs)results.push({live:await run(spec,false),offline:await run(spec,true)});
        return results;
      }finally{await live.close()}
    },{chan:signalData.map(c=>Buffer.from(c.buffer).toString('base64')),specs:sizes.flatMap(n=>layers.map(layer=>config(layer,n)))});
    let idx=0;
    for(const n of sizes)for(const layer of layers) {
      const {live,offline}=all[idx++];
      const direct=reference(layer,n);
      for(const r of [live,offline]){
        r.pcm=r.pcm.map(x=>new Float32Array(Uint8Array.from(Buffer.from(x,'base64')).buffer));
        assert.equal(r.blocks,count/block);
        if(r.gaps)console.error(layer.name,n,r===live?'live':'offline',r.gaps,r.frames.slice(0,8),r.frames.at(-1));
        assert.equal(r.rate,rate);
        assert.ok(r.pcm.every(x=>x.length===count&&x.every(Number.isFinite)));
      }
      const compare=(x,y)=>{
        let max=0,different=0;
        for(let ch=0;ch<2;ch++)for(let i=0;i<count;i++){
          const err=Math.abs(x[ch][i]-y[ch][i]);
          max=Math.max(max,err);
          if(err)different++;
        }
        return {max,different};
      };
      const a=compare(live.pcm,offline.pcm),b=compare(offline.pcm,direct);
      assert.equal(a.max,0);
      assert.ok(b.max<1e-6);
      if(layer.name==='flat')assert.ok(compare(live.pcm,signalData).max<1e-6);
      const sha=pcmHash(live.pcm.map(x=>Float32Array.from(x)));
      if(layer.name.endsWith('+detail'))assert.notEqual(sha,capture.at(-1).liveSHA256);
      capture.push({keys:n,layer:layer.name,liveVsOffline:a,offlineVsNode:b,liveSHA256:sha,
        blocksPerContext:live.blocks,liveFrameStarts:live.frames,offlineFrameStarts:offline.frames,liveFrameGaps:live.gaps,offlineFrameGaps:offline.gaps});
    }
    return {browser:browser.version(),capture};
  }finally{server.close();await browser.close()}
}
(async()=>{
  const results={inputSHA256:hash(signal),sourceHash,rate,block,frames:count,keys,iterations,detail,
    contour,fingerprintModes:fp?.modes.length,environment:{node:process.version,platform:process.platform,
      architecture:process.arch,model:os.cpus()[0]?.model,logicalProcessors:os.availableParallelism()}};
  results.parity=await parity();
  results.profiles=cost();
  for(const [name,value] of Object.entries(sourceHash))
    assert.equal(hash(fs.readFileSync(path.join(root,name))),value,'Source changed during benchmark. Repeat this run.');
  console.log(JSON.stringify(results,null,2));
})().catch(err=>{console.error(err);process.exitCode=1}).finally(()=>fs.rmSync(work,{recursive:true,force:true}));
