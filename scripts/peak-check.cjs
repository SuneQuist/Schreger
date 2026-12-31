#!/usr/bin/env node
// Node 24. Run node scripts/peak-check.cjs G_EXPERIMENT [TAKE.wav ...] > peaks.csv
// Read-only check against the supplied, unmodified individual 224 ms stereo WAVs.
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const [folder,...extras]=process.argv.slice(2);
if(!folder)throw Error('Provide the extracted Experiment G folder.');
const hook=require('node:module').registerHooks({
  resolve(id,context,next){return next(id==='./spectrum'?'./spectrum.ts':id,context);}
});
const {describeMotion}=require('../src/audio/attack-motion.ts');
const {describeRing,compareRing}=require('../src/audio/ring-analysis.ts');
hook.deregister();

function read(file){
  const b=fs.readFileSync(file);
  if(b.toString('ascii',0,4)!=='RIFF'||b.toString('ascii',8,16)!=='WAVEfmt '||b.readUInt32LE(16)!==16||
     b.readUInt16LE(20)!==1||b.readUInt16LE(22)!==2||b.readUInt32LE(24)!==48000||b.readUInt16LE(34)!==16||
     b.toString('ascii',36,40)!=='data'||b.readUInt32LE(40)!==43008||b.length!==43052)
    throw Error('Expected the G2 lab PCM16 format for '+file);
  const channel=offset=>Float32Array.from({length:10752},(_,i)=>{
    const x=b.readInt16LE(44+4*i+offset);
    return x/(x<0?32768:32767);
  });
  const clip={rate:48000,left:channel(0),right:channel(2)};
  return describeRing(describeMotion(clip,{start:0,end:.224,notes:[{key:43}]}));
}

const readLab=name=>read(path.join(folder,name));
const reference=readLab('Audio/01-Reference.wav');
const files=new Map();
for(const group of ['Audio','Controls','Deep']){
  for(const name of fs.readdirSync(path.join(folder,group)).sort()){
    if(!name.endsWith('.wav'))continue;
    const label=group+'/'+name;
    files.set(label,readLab(label));
  }
}
for(const file of extras){
  const label='Extra/'+path.basename(file);
  if(files.has(label))throw Error('Use distinct extra WAV filenames.');
  files.set(label,read(file));
}

const stats=new Map(),rows=[];
for(const [clip,profile] of files){
  const pairs=compareRing(reference,profile);
  const mid=pairs.find(r=>r.band==='mid');
  if(!mid)throw Error('No sustained 2–5 kHz evidence in '+clip);
  stats.set(clip,mid);
  for(const r of pairs)for(const {startMs,endMs,a,b,error} of r.windows){
    const value=(p,field)=>p?.peaks[0]?.[field];
    rows.push({clip,band:r.band,start_ms:startMs,end_ms:endMs,
      reference_hz:a.peakHz,take_hz:b?.peakHz,reference_next_hz:a.peaks[1]?.hz,take_next_hz:b?.peaks[1]?.hz,
      reference_prominence_db:value(a,'prominenceDb'),take_prominence_db:value(b,'prominenceDb'),
      reference_width_hz:value(a,'bandwidthHz'),take_width_hz:value(b,'bandwidthHz'),
      reference_confidence:value(a,'confidence'),take_confidence:value(b,'confidence'),
      reference_level_db:a.levelDb,take_level_db:b?.levelDb,window_error:error,
      band_peak_error:r.peakError,band_ring_error:r.error});
  }
}
const g=stats.get('Audio/07-Experiment-G.wav');
const revised=stats.get('Audio/05-RC39-revised.wav');
const omit=stats.get('Controls/04-without-late-ring.wav');
const tail=row=>row.windows.find(w=>w.startMs===140);
assert.equal(stats.get('Audio/01-Reference.wav').error,0);
assert.ok(g.error<revised.error&&g.error<omit.error,'Ring texture should prefer G in the upper mids.');
assert.ok(tail(g).error<tail(omit).error,'Omitting the late resonance must increase the late error.');
assert.ok(Math.abs(tail(g).a.peakHz-tail(g).b.peakHz)<Math.abs(tail(omit).a.peakHz-tail(omit).b.peakHz));
const csv=x=>x==null?'':typeof x==='number'?x.toFixed(6).replace(/\.?0+$/,''):'"'+x.replaceAll('"','""')+'"';
console.log(Object.keys(rows[0]).join(','));
for(const row of rows)console.log(Object.values(row).map(csv).join(','));
