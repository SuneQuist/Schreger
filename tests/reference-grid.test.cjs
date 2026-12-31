const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const load=id=>require(path.join(process.env.STUDIO_TEST_BUILD||path.resolve('.test-build'),id));
const {gm,createProject,makeTrack,makeNote}=load('core/project');
const {presetMeter,matchReference}=load('audio/match-reference');
const {defaultPriorities}=load('audio/match-objectives');
const {matchFields}=load('audio/match-fields');
const {onRenderGrid,matchBandwidth}=load('audio/match-wave');
const {describeSpectrum}=load('audio/match-spectrum');
const {analyse,frequencyLevel}=load('audio/reference');
const {importReferenceFile}=load('storage/audio-project');
const seconds=.224;
function signal(rate,sample){
  const x=Float32Array.from({length:Math.round(seconds*rate)},(_,i)=>sample(i/rate));
  return {rate,left:x,right:x};
}
function strike(rate,bright=.07){
  return signal(rate,t=>{
    const a=2*Math.PI*110*t;
    return .4*Math.min(1,180*t)*Math.exp(-4*t)*
      (Math.sin(a)+.32*Math.cos(2*a)+.24*Math.sin(3*a)+bright*Math.sin(33*a));
  });
}
function session(){
  const p=createProject(),t=makeTrack(gm(33,'Finger Bass'));
  t.notes=[makeNote(45,0,500,91)];
  p.tracks=[t];
  return p;
}
function rms({left}){
  const x=left.subarray(512,left.length-512);
  return Math.sqrt(x.reduce((a,b)=>a+b*b,0)/x.length);
}

test('reference conversion preserves high frequencies, time origin, stereo phase and duration',()=>{
  for(const [from,to] of [[44100,48000],[48000,44100],[96000,44100]]){
    const high=signal(from,t=>Math.sin(2*Math.PI*19000*t));
    high.right=high.left.map(v=>-v);
    const y=onRenderGrid(high,to);
    assert(Math.abs(rms(y)-Math.SQRT1_2)<.001);
    assert.equal(y.left.length,Math.round(high.left.length*to/from));
    assert.deepEqual(y.right,y.left.map(v=>-v));
    const impulse=signal(from,()=>0);
    impulse.left[Math.round(.1*from)]=1;
    const z=onRenderGrid(impulse,to);
    assert.equal(z.left.indexOf(Math.max(...z.left)),Math.round(.1*to));
    assert.equal(z.left,z.right);
    assert.equal(onRenderGrid(z,to),z);
  }
  assert(rms(onRenderGrid(signal(96000,t=>Math.sin(2*Math.PI*33000*t)),44100))<.0001);
});

test('upsampling a narrow-band file preserves the evidence ceiling and leaves playback alone',()=>{
  const ref=onRenderGrid(strike(16000),48000);
  const c=signal(48000,t=>Math.sin(2*Math.PI*12500*t));
  const assessed=matchBandwidth(c,ref);
  assert.equal(assessed.bandLimit,8000);
  assert(rms(assessed)<.0001);
  assert(rms(c)>.7);
  const [{upperHz,shares,highReliable}]=describeSpectrum(ref,[{start:0,end:seconds}]).features;
  assert.equal(upperHz,8000);
  const f=analyse(ref).frames[0];
  assert.equal(f.limit,upperHz);
  assert.equal(frequencyLevel(f,12000),undefined);
  assert.equal(highReliable,false);
  assert.equal(shares.at(-1),0);
});

test('direct mixed-rate meters freeze the same active objectives as native-grid input',()=>{
  const p=session();
  for(const rate of [44100,48000]){
    const before=strike(rate,.05);
    const meter=reference=>presetMeter({reference,before,session:p,seconds},true,defaultPriorities,false);
    const same=meter(strike(rate));
    const other=strike(rate===48000?44100:48000);
    const mixed=meter(other);
    assert.equal(mixed.example.reference.rate,rate);
    assert.equal(mixed.originalReference,other);
    const active=m=>Object.keys(m.baseline.weights).filter(k=>m.baseline.weights[k]>0);
    assert.deepEqual(active(mixed),active(same));
    for(const k of ['lowPhase','contactWave','phaseEvolution'])assert(active(mixed).includes(k));
    assert.deepEqual(mixed.baseline.motion.onsets.map(g=>g.percent),[1,5,10]);
    assert(Math.abs(mixed.baseline.target[0].centroidHz-same.baseline.target[0].centroidHz)<1);
  }
});

test('plain Deep shares training and check grids, keeping native audition data',async()=>{
  const p=session(),before=strike(48000,.05),reference=strike(44100);
  const extra=strike(32000),held=strike(44100,.09);
  const opts={session:p,before,reference,seconds};
  const match=await matchReference({...opts,scope:'instrument',depth:'deep',maxTrials:1,
    locked:matchFields(p.tracks[0],'deep','instrument').map(f=>f.id).filter(k=>k!=='contour.phase2'),
    signal:new AbortController().signal,render:async()=>before,
    examples:[{...opts,label:'Train',reference:extra},{...opts,label:'Check',reference:held,validation:true}]});
  for(const [i,source] of [reference,extra,held].entries()){
    assert.equal(match.auditions[i].reference,source);
    const e=match.diagnostics.examples[i];
    assert.equal(e.validation,i===2);
    assert.equal(e.before.motion.rate,48000);
    assert.deepEqual(e.before.motion.onsets.map(g=>g.percent),[1,5,10]);
    assert.equal(e.after.motion.onsets.length,3);
  }
});

test('reference decoder reads WAV sample rate past padded metadata and MP3 rate after ID3',async t=>{
  const saved=global.OfflineAudioContext;
  t.after(()=>{global.OfflineAudioContext=saved;});
  global.OfflineAudioContext=class {
    constructor(_channels,_length,rate){this.sampleRate=rate;}
    async decodeAudioData(){
      return {duration:1,numberOfChannels:1,length:this.sampleRate,sampleRate:this.sampleRate};
    }
  };
  const b=Buffer.alloc(46);
  b.write('RIFF');b.write('WAVEJUNK',8);b.writeUInt32LE(1,16);b.write('fmt ',22);b.writeUInt32LE(16,26);
  for(const rate of [44100,48000,96000]){
    b.writeUInt32LE(rate,34);
    const file=new File([b],'take.wav');
    assert.equal((await importReferenceFile(file,rate===44100?48000:44100)).sampleRate,rate);
  }
  const mp3=Buffer.alloc(16);
  mp3.write('ID3');mp3[9]=2;mp3.writeUInt32BE(0xfffb9400,12);
  assert.equal((await importReferenceFile(new File([mp3],'take.mp3'),44100)).sampleRate,48000);
  await assert.rejects(importReferenceFile(new File([b],'take.bin'),44100),/MP3/);
});
