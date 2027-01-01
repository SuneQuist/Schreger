import { type Project, type Track, PPQ } from '../core/project';
import { activeTimings, readStringTiming, withTimings, timingAllowed, timingContext, plainTimingNote, type StringTiming } from '../core/string-timing';
import { masterDelayFrames } from './stage-trace';
import { TempoMap } from '../core/tempo';
import { readProbe, measurementRevision } from './layer-analysis';
import { buildPlan } from './plan';
import { presetFirst, supportsPresetFirst } from './articulation';
import { chooseStrings } from './string-choice';
import { matched } from './phrase-comparison';
import { isolate } from './stem';
import type { CheckJob, CheckResult } from './string-checks';
import type { verifySupport, Cost } from './string-support';

type Zone={low:number;high:number};
type Device={
  readonly voiceContext:{readonly sampleRate:number;readonly state?:string};
  readonly generalDigest:string;
  readonly profileBanks:readonly {id:string;data:Blob}[];
  renderProbe:(p:Project,s:AbortSignal,d:number,seek:number,normal:boolean,clock:'matched')=>Promise<Blob>;
};
type Point={key:number;velocity:number};
type Request={bank:Blob;digest:string;patch:Track['instrument'];rate:number};
type LoadZone=((data:Request&Point,signal:AbortSignal)=>Promise<Zone|undefined>) & {
  many?:(data:Request&{notes:Point[]},signal:AbortSignal)=>Promise<(Zone|undefined)[]>;
  check?:(data:CheckJob,signal:AbortSignal)=>Promise<CheckResult>;
};
export function zoneReader(zoneUrl:string,checkUrl:string):LoadZone {
  function run<T>(url:string,data:unknown,signal:AbortSignal):Promise<T>{
    return new Promise((resolve,reject)=>{
      signal.throwIfAborted();
      const worker=new Worker(url,{type:'module'});
      // A reply may already be queued when the user cancels.
      let closed=false;
      function close(){
        if(closed)return;
        closed=true;
        signal.removeEventListener('abort',cancel);
        worker.terminate();
      }
      function cancel(){close();reject(signal.reason);}
      function fail(){close();reject(Error('Could not verify the strings. Your track is unchanged.'));}
      signal.addEventListener('abort',cancel,{once:true});
      worker.onmessage=e=>{if(!e.data)return fail();close();resolve(e.data);};
      worker.onerror=worker.onmessageerror=fail;
      try{worker.postMessage(data);}catch(e){close();reject(e);}
    });
  }
  const many=(data:Request&{notes:Point[]},signal:AbortSignal)=>
    run<(Zone|undefined)[]>(zoneUrl,{...data,type:'zones'},signal);
  const load:LoadZone=async({key,velocity,...data},signal)=>
    (await many({...data,notes:[{key,velocity}]},signal))[0];
  load.many=many;
  load.check=(data,signal)=>run<CheckResult>(checkUrl,data,signal);
  return load;
}

export function* timingTargets(project:Project,track:Track,locked:boolean,rate=48000) {
  if(locked||!timingAllowed(project,track)||!supportsPresetFirst(track))return;
  const tempo=new TempoMap(project);
  const notes=[...track.notes].sort((a,b)=>a.start-b.start);
  const seconds=Math.max(...notes.map(n=>tempo.secondsAt(n.start+n.duration)))+.36;
  if(seconds>12)return;
  // Do not guess a gate from a grid preview, a neighbour or a live key.
  const scene={...project,audioTracks:[],tracks:[track]};
  const plan=buildPlan(scene);
  for(const [i,n] of notes.entries()){
    if(!plainTimingNote(n)||n.performanceStart!==undefined)continue;
    const start=tempo.secondsAt(n.start), end=tempo.secondsAt(n.start+n.duration),duration=end-start;
    if(duration<.8-1e-8||duration>3||notes.some(o=>o!==n&&o.velocity&&
      (o.id===n.id||(tempo.secondsAt(o.start)<end+.215&&tempo.secondsAt(o.start+o.duration)>start-.215))))continue;
    if(!plan.events.some(e=>e.on&&e.stroke&&presetFirst(e.stroke)&&e.key===n.key&&
      Math.abs(e.time-start)<1e-7&&Math.abs(e.stroke.duration-duration)<1e-7))continue;
    yield {n,index:i,start:(Math.ceil(start*rate-1e-7)+masterDelayFrames(rate))/rate,duration:Math.max(.8,duration),seconds};
  }
}
export function timingTarget(project:Project,track:Track,locked:boolean,rate=48000){
  return timingTargets(project,track,locked,rate).next().value||undefined;
}
export function localVelocities(v:number,{low,high}:Zone){
  if(!(Number.isInteger(low)&&Number.isInteger(high)&&low>=1&&high<=127&&v>=low&&v<=high&&high-low>=2))return;
  const a=v===low?v+1:Math.max(low,v-4),b=v===high?v-1:Math.min(high,v+4);
  return [v,a,b,v];
}
type Target=NonNullable<ReturnType<typeof timingTarget>>;
type Trial={target:Target;zone:Zone;values:number[]};
function exercise(p:Project,t:Track,trials:Trial[]){
  const notes=trials.flatMap(({target:{n},values},k)=>values.map((velocity,i)=>{
    const step=k*4+i;
    return {key:n.key,id:i?'check-'+step:n.id,start:PPQ/2+step*PPQ*2.5,
      ...(!i&&{performanceStart:n.start}),velocity,duration:PPQ*1.8};
  }));
  const track={...t,sound:{...t.sound,reverb:0},notes};
  return {...p,bpm:120,timeSignature:[4,4] as [number,number],bars:3*trials.length,
    tempoChanges:[],meterChanges:[],tracks:[track]};
}

type Fit=Trial & {timing:StringTiming;rows:Cost[][];standard:number};
type Accepted=Fit & {measured:NonNullable<ReturnType<typeof verifySupport>>};
type Preview=Accepted & {comparison:ReturnType<typeof matched>;accepted:Accepted[];hit:boolean;checked:number;savedSide:boolean};
const recent=new WeakMap<Device,{stamp:string;bank:Blob;preview:Preview}>();
export function timingCacheSize(device:Device){return recent.get(device)?.preview.accepted.length??0;}

// This lookup is deliberately exact. A different note or phrase may have a
// different seed, string position, velocity cell, gain, or release boundary.
export async function checkStringTiming(project:Project,track:Track,device:Device,signal:AbortSignal,
  load:LoadZone,locked:()=>boolean,progress:(message:string)=>void=()=>{}):Promise<Preview|undefined>{
  signal.throwIfAborted();
  const t=withTimings({...track,intelligence:undefined,muted:false,solo:false},[]);
  const targets=[...timingTargets(project,t,locked(),device.voiceContext.sampleRate)];
  if(!targets.length)return;
  const {seconds}=targets[0];
  const p={...project,audioTracks:[],tracks:[t]},rate=device.voiceContext.sampleRate;
  const id=t.instrument.bankId??'generaluser',digest=t.instrument.bankId??device.generalDigest;
  const bank=()=>device.profileBanks.find(b=>b.id===id)?.data;
  const blob=bank(),before=timingContext(project,t),revision=measurementRevision();
  if(!blob||!digest||before.length>24000)return;
  function current(){
    signal.throwIfAborted();
    if(locked()||!timingAllowed(project,track)||(track.instrument.bankId??device.generalDigest)!==digest||
      device.voiceContext.sampleRate!==rate||device.voiceContext.state==='closed'||
      measurementRevision()!==revision||bank()!==blob||timingContext(project,track)!==before)
      throw Error('The playback settings changed. Compare again.');
  }
  async function take(score:Project,length=seconds){
    current();
    const clip=await readProbe(await device.renderProbe(score,signal,length,0,false,'matched'));
    current();
    if(clip.rate!==rate)throw Error('The sample rate changed. Compare again.');
    return clip;
  }
  current();
  const saved=activeTimings(project,track,device.generalDigest);
  const stamp=JSON.stringify([revision,digest,rate,before,seconds,track.stringTiming?.rate,
    [...saved.values()].map(({note,frames48})=>[note,frames48])]);
  const previous=recent.get(device);
  if(previous?.stamp===stamp&&previous.bank===blob)return {...previous.preview,hit:true};
  progress('Checking the preset at nearby velocities…');
  const request={bank:blob,digest,patch:t.instrument,rate};
  const notes=targets.map(({n:{key,velocity}})=>({key,velocity}));
  const zones=load.many?await load.many({...request,notes},signal):
    await Promise.all(notes.map(n=>load({...request,...n},signal)));
  current();
  const trials:Trial[]=[];
  for(const [i,target] of targets.entries()){
    const zone=zones[i],values=zone&&localVelocities(target.n.velocity,zone);
    if(zone&&values)trials.push({target,zone,values});
  }
  // The app always supplies the module worker. Allow non-browser measurement
  // harnesses to inject a zone-only reader and run the same pure checks.
  async function check(job:CheckJob) {
    current();
    const result=load.check?await load.check(job,signal):(await import('./string-checks')).runChecks(job);
    current();
    return result;
  }
  let fits:Fit[]=[];
  for(let i=0;i<trials.length;i+=2){
    const batch=trials.slice(i,i+2),probes=exercise(p,t,batch);
    progress('Checking held notes · '+(i+batch.length)+' of '+trials.length+'…');
    const stem=(part:'sampleStem'|'modelStem')=>
      take({...probes,tracks:[isolate(probes.tracks[0],part)]},5*batch.length+.25);
    const sample=await stem('sampleStem'),model=await stem('modelStem');
    const report=await check({type:'probes',sample,model,keys:batch.map(x=>x.target.n.key)});
    if(report.type!=='probes')return;
    for(const [j,trial] of batch.entries()){
      const result=report.results[j];
      if(!result?.frames48)continue;
      const {frames48,standard,rows}=result;
      const timing=readStringTiming({version:1,digest,rate,note:trial.target.n.id,frames48,...trial.zone,context:before});
      if(timing)fits.push({...trial,timing,rows,standard});
    }
  }
  if(!fits.length)return;
  progress('Checking the attack, overtones and release on your phrase…');
  const sample=await take({...p,tracks:[isolate(t,'sampleStem')]});
  const plain=await take(p);
  // A probe never authorizes a playback change on its own. If a body fails
  // on the real phrase, remove it and validate the reduced render afresh.
  while(fits.length){
    const adjusted=withTimings(t,fits.map(x=>x.timing));
    const candidate=await take({...p,tracks:[adjusted]});
    const parts=fits.map(({target:{start,duration,n}})=>({start,duration,key:n.key}));
    const report=await check({type:'phrase',sample,plain,candidate,parts});
    if(report.type!=='phrase')return;
    const accepted:Accepted[]=[];
    for(const [i,fit] of fits.entries()){
      const measured=report.results[i];
      if(measured)accepted.push({...fit,measured});
    }
    if(accepted.length!==fits.length){fits=accepted;continue;}
    // When revisiting a different approved fit (including an RC62 project),
    // keep the actual current sound in the switcher for a fair comparison.
    const savedSide=!!saved.size&&track.stringTiming?.rate===rate&&(saved.size!==accepted.length||
      accepted.some(x=>saved.get(x.timing.note)?.frames48!==x.timing.frames48));
    const original=await take({...p,tracks:[savedSide?{...track,muted:false,solo:false}:chooseStrings(t,0)]});
    const comparison=matched([original,plain,candidate]);
    current();
    const preview={...accepted[0],accepted,comparison,savedSide,checked:targets.length,hit:false};
    if(comparison.takes[0].left.length*24<=32*1024*1024)recent.set(device,{stamp,bank:blob,preview});
    else recent.delete(device);
    return preview;
  }
}
