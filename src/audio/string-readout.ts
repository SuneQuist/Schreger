import type { Project } from '../core/project';
import { usesSpace } from '../core/space';
import { buildPlan, attackVelocity, type Event } from './plan';
import { masterDelayFrames } from './stage-trace';
import { stringWindows } from './string-choice';
import type { Clip } from './reference';

// Read the actual gates, including feel, tempo changes and same-string cuts.
// A single scoring window may contain multiple attacks. Never assume that
// the second scoring group is the next note.
export function stringTimes(project:Project,rate:number) {
  const {events}=buildPlan(project);
  const [a,b,c]=events.filter(e=>e.on&&!e.companion&&attackVelocity(e));
  if(!a)return;
  const delay=masterDelayFrames(rate,project.mixEffects?.processing);
  const time=(e:Event)=>(Math.ceil(e.time*rate-1e-7)+delay)/rate;
  const lift=(e:Event)=>{
    const off=events.find(o=>!o.on&&!o.control&&o.lane===e.lane&&o.key===e.key&&o.time>e.time);
    return off ? time(off) : undefined;
  };
  const t=project.tracks[0];
  const clean=!usesSpace(project.space)&&!t.sound.reverb&&!t.sound.echo&&!t.sound.chorus&&
    !t.automation?.some(p=>['reverb','echo','chorus'].includes(p.parameter))&&
    ![t.mixEffects,project.mixEffects].some(f=>f?.hiss||f?.room||f?.noise);
  return {at:time(a),end:lift(a),next:b?time(b):undefined,
    nextEnd:b?Math.min(lift(b)??Infinity,c?time(c):Infinity):undefined,clean};
}

// Default only when importing a new recording for one selected note.
// Never extend an existing trim or invent missing samples.
export function stringProbeSeconds(project:Project,rate:number) {
  const times=stringTimes(project,rate);
  if(!times?.end || times.next!==undefined || !times.clean)return 1;
  return Math.min(12,Math.max(1,Math.ceil(100*(times.end+.2)-1e-7)/100));
}

export function stringReadout(clip:Clip,times:ReturnType<typeof stringTimes>) {
  if(!times)return stringWindows(clip,0,0);
  return stringWindows(clip,times.at,times.next,times.end,times.nextEnd,times.clean);
}

// Compare trends on each side independently. An overall gain on the
// release should not look like a different lift. Leave a 5 ms transition
// out of the comparison only. The actual level still uses all 200 ms.
function liftShape(clip:Clip,lift:number) {
  function power(lo:number,hi:number) {
    const start=Math.round((lift+lo/1000)*clip.rate),end=Math.round((lift+hi/1000)*clip.rate);
    if(start<0||end>Math.min(clip.left.length,clip.right.length)||start>=end)return NaN;
    let sum=0;
    for(let i=start;i<end;i++)sum+=clip.left[i]**2+clip.right[i]**2;
    return sum/(2*(end-start));
  }
  // Use contiguous, non-overlapping bins on the same clock as the
  // sensitivity check. Remove a common dB offset on each side below.
  const bins=(start:number,end:number,step=5)=>Array.from({length:(end-start)/step},(_,i)=>{
    const from=start+step*i,p=power(from,from+step);
    return p>=10**(-72/10)?10*Math.log10(p):null;
  });
  // A short shift can land almost exactly one period away. A second,
  // finer scale reveals attacks or rebounds that cancel in the long bins.
  return [bins(-40,0),bins(5,40),bins(-40,0,1),bins(5,40,1)];
}

type Alignment={correlation:number;lagMs:number};
type LiftAnchor={
  attackMs:number;assumedMs:number;route?:string;shape?:ReturnType<typeof liftShape>;
};

function shapeDifference(local:ReturnType<typeof liftShape>,shape:LiftAnchor['shape']) {
  if(!shape)return;
  let difference=0;
  for(const [side,bins] of local.entries()){
    // A sub-millisecond change of phase alone can have a large local
    // effect. Only consult the fine scale if there is already a 1.5 dB
    // disagreement on the coarse scale.
    if(!shape[side]||(side>=2&&difference<1.5))continue;
    let min=Infinity,max=-Infinity;
    for(const [i,value] of bins.entries()){
      const target=shape[side][i];
      if(value===null||target===null){
        if(side<2)return;
        continue;
      }
      const delta=value-target;
      min=Math.min(min,delta);max=Math.max(max,delta);
    }
    difference=Math.max(difference,max-min);
  }
  return difference;
}

// Only build a marker for one strongly aligned isolated direct note.
// Times are relative to the trimmed recording, including its pre-roll.
export function referenceLift(clip:Clip,times:ReturnType<typeof stringTimes>,
  wave?:Alignment,aligned?:Clip,route?:string) {
  if(!times?.clean||!times.end||times.next!==undefined||!wave||
    !(Math.abs(wave.correlation)>=.8&&Math.abs(wave.lagMs)<7.9))return;
  const attackMs=times.at*1000-wave.lagMs,assumedMs=times.end*1000-wave.lagMs;
  const n=Math.round(attackMs*clip.rate/1000);
  if(n<Math.round(clip.rate*.002)||Math.min(clip.left.length,clip.right.length)-n<2*Math.round(.2*clip.rate))return;
  return measureLift(clip,{attackMs,assumedMs,route,shape:aligned&&liftShape(aligned,times.end)});
}

// A manual marker only remeasures the recording. Keep the assumed clock
// and the scheduled render measurements intact. The two nearby readings
// describe sensitivity, never candidates for an automatic adjustment.
export function measureLift(clip:Clip,anchor:LiftAnchor,markerMs?:number) {
  const {attackMs,assumedMs,shape}=anchor;
  const liftMs=markerMs??assumedMs,at=attackMs/1000;
  const n=Math.round(at*clip.rate);
  let power=0;
  for(let i=0;i<n;i++)power+=clip.left[i]**2+clip.right[i]**2;
  const contrast=(ms:number)=>{
    if(!Number.isFinite(ms))return;
    const read=stringWindows(clip,at,undefined,ms/1000,undefined,true,false);
    if(read.release===undefined||read.attack===undefined||power/(2*n)>10**((read.release-12)/10))return;
    return read.releaseVsGate;
  };
  const db=contrast(liftMs);
  const differenceDb=db===undefined?undefined:shapeDifference(liftShape(clip,liftMs/1000),shape);
  // A twofold discrepancy in local power ratios warrants caution.
  // This is a shape warning, not a prediction of the true release time.
  const earlierDb=db===undefined?undefined:contrast(liftMs-5);
  const laterDb=db===undefined?undefined:contrast(liftMs+5);
  // Report instability separately from agreement. A matched pair of
  // fast decays can be highly sensitive to the same small timing error.
  const sensitive=db!==undefined&&[earlierDb,laterDb].some(x=>x!==undefined&&Math.abs(x-db)>3);
  const confidence=db===undefined?'unavailable':
    differenceDb===undefined||differenceDb>10*Math.log10(2)?'uncertain':
    markerMs===undefined?'assumed':'marked';
  return {anchor,markerMs,db,differenceDb,confidence,earlierDb,laterDb,sensitive};
}

export function referenceRelease(clip:Clip,times:ReturnType<typeof stringTimes>,wave?:Alignment) {
  return referenceLift(clip,times,wave)?.db;
}
