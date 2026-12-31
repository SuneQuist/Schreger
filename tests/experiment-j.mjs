// Optional test with user-supplied archives. Node 24, no browser or audio device.
// node --experimental-transform-types tests/experiment-j.mjs RC42_STUDY EXPERIMENT_J
import {registerHooks} from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const [previous,kit]=process.argv.slice(2);
assert.ok(previous&&kit,'Supply the extracted RC42 study and Experiment J');
const entry=new URL('../src/audio/match-reference.ts',import.meta.url).href;
registerHooks({
  resolve(id,context,next){
    if(id.startsWith('.')&&context.parentURL?.endsWith('.ts')&&!id.endsWith('.ts'))id+='.ts';
    return next(id,context);
  },
  load(id,context,next){
    if(id!==entry)return next(id,context);
    return {format:'module-typescript',shortCircuit:true,
      source:fs.readFileSync(fileURLToPath(id),'utf8')+'\nexport {scorer,effectiveWeights};'};
  }
});
const {scorer,effectiveWeights}=await import(entry);
const {parseProject}=await import('../src/core/project.ts');
const {auditionProject}=await import('../src/audio/reference.ts');
const read=(dir,file)=>fs.readFileSync(path.join(dir,file),'utf8');
const clip=(dir,name)=>{
  const raw=fs.readFileSync(path.join(dir,name));
  assert.equal(raw.readUInt32LE(24),48000);
  assert.equal(raw.readUInt16LE(22),2);
  assert.equal(raw.readUInt16LE(34),16);
  assert.equal(raw.toString('ascii',36,40),'data');
  assert.equal(raw.length,43052);
  function channel(offset){
    return Float32Array.from({length:10752},(_,i)=>{
      const x=raw.readInt16LE(44+4*i+offset);
      return x/(x<0?32768:32767);
    });
  }
  return {rate:48000,left:channel(0),right:channel(2)};
};
const project=parseProject(read(previous,'Projects/08-RC40.music.json'));
const track=project.tracks.find(t=>t.notes.some(n=>n.key===43&&n.start===8645));
const note=track.notes.find(n=>n.key===43&&n.start===8645);
const q={mode:'notes',selection:[note.id],path:'current',seconds:.224,room:false,master:false};
const session=auditionProject(project,track,q);
const reference=clip(previous,'Audio/01-Reference.wav');
const before=clip(previous,'Audio/08-RC40.wav');
const {options}=JSON.parse(read(previous,'Deep/search.json'));
const weights=effectiveWeights(options.priorities,false,1);
const make=(baseline,active)=>scorer({label:'Reference',reference,before:baseline,seconds:q.seconds,session},
  true,weights,false,false,active);
const classic=make(before,false),event=make(before,true);
const historical=classic.measure(reference);
assert.ok(Math.abs(100*historical.error-1.74875211635)<1e-8);
assert.ok(Object.entries(historical.components).every(([k,v])=>k==='contactWave'||v===0));
for(const flag of [false,true])assert.equal(make(reference,flag).measure(reference).error,0);
const ranks=new Map(),swings=[[],[]];
let count=0,maxError=0;
for(const [dir,which] of [[previous,'study'],[kit,'comparison']]){
  const readings=new Map();
  const lines=read(kit,'Onset/'+which+'-sweep.csv').trim().split(/\r?\n/).slice(1);
  for(const line of lines){
    const [name,mode,p,a,b,r]=line.split(',');
    if(!readings.has(name)){
      const take=clip(dir,name);
      const measured=event.measure(take);
      readings.set(name,measured.motion.sweep);
      ranks.set(name,[classic.measure(take).error*100,measured.error*100]);
    }
    const rows=readings.get(name);
    const row=rows.find(x=>x.percent===+p);
    const raw=mode==='first';
    assert.equal(raw?row.rawAFrame:row.aFrame,+a);
    assert.equal(raw?row.rawBFrame:row.bFrame,+b);
    const error=Math.abs((raw?row.rawCorrelation:row.correlation)-Number(r));
    assert.ok(error<1e-8,name+' '+mode+' '+p);
    maxError=Math.max(error,maxError);
    count++;
  }
  if(which==='study')for(const [name,rows]of readings){
    if(name==='Audio/01-Reference.wav')continue;
    for(const [i,key] of ['rawCorrelation','correlation'].entries()){
      const values=rows.map(r=>r[key]);
      swings[i].push(Math.max(...values)-Math.min(...values));
    }
  }
}
assert.equal(count,1064);
for(const {file,deep_points}of JSON.parse(read(kit,'Measurements/deep.json')))
  assert.ok(Math.abs(ranks.get(file)[0]-deep_points)<1e-7,file);
const manual=ranks.get('Audio/16-Manual.wav'),automatic=ranks.get('Audio/17-Deep.wav');
assert.ok(manual[0]>automatic[0]&&manual[1]<automatic[1]);
const medians=swings.map(x=>{assert.equal(x.length,53);return x.sort((a,b)=>a-b)[26]});
assert.ok(medians[0]>.7&&medians[1]<.017);
console.log({count,maxError,medians,manual,automatic,classicFixedIdentity:historical.error*100,sameEventIdentity:0});
