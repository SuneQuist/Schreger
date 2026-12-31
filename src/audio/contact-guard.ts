import type { MotionReport } from './attack-motion';
import type { PhaseClip } from './rc37-phase';

// Use the raw 10% crossing even in sustained-strike mode. The event-aware
// marker can legitimately be later. Its -5…-1 ms lead is a separate reading.
export type QuietApproach={
  gapMs:number;
  level:number; // RMS of the previous six ms relative to the next ten ms
  last:number;  // RMS of the preceding millisecond on the same scale
  bins:number[]; // sixteen one-ms RMS values, strike at index six
  occupied:number; // count of pre-strike bins with sustained 1% energy
  supported:boolean;
};
export type ContactTrace={start:number;length:number;frames:number[];stable:boolean;quiet?:QuietApproach};

// A threshold touched by one isolated sample is unreliable. Inspect a
// short forward interval independently of how the 1 ms bins are aligned.
function sustained(clip:PhaseClip,frame:number,threshold:number,gain?:Float64Array){
  const n=Math.round(clip.rate*.0006);
  if(frame+n>Math.min(clip.left.length,gain?.length??Infinity))return false;
  let count=0;
  for(let i=frame;i<frame+n;i++){
    const value=Math.max(Math.abs(clip.left[i]),Math.abs(clip.right[i]))*(gain?.[i]??1);
    if(value>=threshold)count++;
  }
  return count>=Math.max(2,.2*n);
}

export function quietApproach(clip:PhaseClip,peak:number,first:number,strike:number,gain?:Float64Array):QuietApproach|undefined {
  const ms=clip.rate/1000;
  if(!(peak>0)||strike<Math.round(6*ms)||strike+Math.round(10*ms)>Math.min(clip.left.length,gain?.length??Infinity))return;
  let previous=0,next=0,occupied=0;
  const bins:number[]=[];
  for(let offset=-6;offset<10;offset++){
    const from=strike+Math.round(offset*ms),to=strike+Math.round((offset+1)*ms);
    let sum=0,count=0;
    for(let i=from;i<to;i++){
      const g=gain?.[i]??1,l=clip.left[i]*g,r=clip.right[i]*g;
      sum+=l*l+r*r;
      if(Math.max(Math.abs(l),Math.abs(r))>=peak*.01)count++;
    }
    bins.push(Math.sqrt(sum/(to-from)));
    if(offset<0){
      previous+=sum;
      if(count>=(to-from)*.15)occupied++;
    }else next+=sum;
  }
  if(!(next>0))return;
  const scale=Math.sqrt(next/Math.round(10*ms));
  for(let i=0;i<bins.length;i++)bins[i]/=scale;
  const level=Math.sqrt(previous/Math.round(6*ms))/scale,gapMs=(strike-first)/ms;
  // A single click, a marker at the file edge, or sparse background noise
  // cannot justify shaping a new approach. Require energy at the first gate
  // and in multiple bins. Longer leads still need broad recent contact.
  const supported=first>0&&gapMs>=1&&gapMs<=18&&occupied>=2&&level>0&&level<.5&&
    (gapMs<=6||occupied>=4)&&sustained(clip,first,peak*.01,gain)&&sustained(clip,strike,peak*.1,gain);
  return {gapMs,level,last:bins[5],bins,occupied,supported};
}

export function contactTrace(clip:PhaseClip,peak:number,start=0):ContactTrace {
  let i=0;
  const frames:number[]=[];
  for(let gate=4;gate<=40;gate++){
    while(i<clip.left.length&&Math.max(Math.abs(clip.left[i]),Math.abs(clip.right[i]))<peak*(gate/400))i++;
    frames.push(i);
  }
  const stable=peak>0&&[0,16,36].every(k=>sustained(clip,frames[k],peak*((k+4)/400)));
  return {start,length:clip.left.length,frames,stable,quiet:quietApproach(clip,peak,frames[0],frames[36])};
}

// No polarity correction, offset search or downmix. Each side is measured at
// its own crossing. Do this only on finalists, outside the real-time renderer.
export function signedSweep(target:PhaseClip,take:PhaseClip,a:ContactTrace,b:ContactTrace){
  if(target.rate!==take.rate)return;
  const n=Math.round(target.rate*.01),values:number[]=[];
  let negative=0,sum=0;
  for(let gate=0;gate<37;gate++){
    if(a.frames[gate]+n>a.length||b.frames[gate]+n>b.length)return;
    let i=a.start+a.frames[gate],j=b.start+b.frames[gate];
    if(i+n>target.left.length||j+n>take.left.length)return;
    let xx=0,yy=0,xy=0;
    for(let k=0;k<n;k++,i++,j++){
      const l=target.left[i],r=target.right[i],u=take.left[j],v=take.right[j];
      xx+=l*l+r*r;yy+=u*u+v*v;xy+=l*u+r*v;
    }
    if(!(xx>0&&yy>0))return;
    const value=xy/Math.sqrt(xx*yy);
    values.push(value);
    if(value<0)negative++;
    sum+=value;
  }
  return {mean:sum/values.length,negative,values};
}

function shapeError(a:QuietApproach,b:QuietApproach,from:number,to:number){
  let sum=0;
  for(let i=from;i<to;i++)sum+=Math.abs(a.bins[i]-b.bins[i]);
  return sum/(to-from);
}

// A bounded extra cost for the existing SampleRise proxy. The caller still
// has to re-render the complete candidate and pass the fixed-window tests.
export function quietCost(a:QuietApproach,b?:QuietApproach){
  if(!a.supported)return 0;
  if(!b)return 1;
  return .3*Math.min(1,Math.abs(a.level-b.level)/a.level)
    +.2*Math.min(1,Math.abs(a.last-b.last)/Math.max(a.level,a.last))
    +.3*Math.min(1,shapeError(a,b,0,6)/a.level)
    +.2*(b.supported?0:1);
}

export function approachIssue(target:PhaseClip,before:PhaseClip,after:PhaseClip,parent?:MotionReport,trial?:MotionReport){
  const fixed=parent?.fixed,now=trial?.fixed;
  if(fixed?.full!=null){
    if(now?.full==null||now.frames.aFrame!==fixed.frames.aFrame||now.frames.bFrame!==fixed.frames.bFrame||
      now.frames.count!==fixed.frames.count||now.full<fixed.full-.003)return 'fixed attack';
  }
  if(parent?.onsets.some((o,j)=>o.correlation!=null&&(trial?.onsets[j]?.correlation??-2)<o.correlation-.012))return 'onset';
  const a=parent?.a.approach,b=parent?.b.approach,c=trial?.b.approach;
  if(!a||!b)return;
  if(!c||!trial||!parent||trial.rate!==parent.rate||target.rate!==after.rate||target.rate!==before.rate)return 'missing evidence';
  if(a.stable&&b.stable&&!c.stable)return 'isolated crossing';
  // Preserve the first physical excitation, independently of any threshold.
  // Never create a prefix in previously silent processor delay.
  const start=parent.b.firstFrame,next=trial.b.firstFrame;
  if(start!=null&&(next==null||Math.abs(next-start)>Math.ceil(parent.rate*.00025)))return 'shifted start';
  const prev=signedSweep(target,before,a,b);
  if(prev){
    const test=signedSweep(target,after,a,c);
    if(!test||test.mean<prev.mean-.015||test.negative>prev.negative+1)return 'threshold sweep';
    // Keep the three established gates. Intermediate thresholds are
    // individually protected only where adjacent crossings agree, so a
    // jump to a different oscillation cannot become a hard timing target.
    const stable=(trace:ContactTrace,k:number)=>trace.frames[k+1]-trace.frames[k-1]<=target.rate*.00025;
    for(let k=0;k<37;k++){
      if(test.values[k]>=prev.values[k]-.012)continue;
      if(k===0||k===16||k===36)return 'raw onset';
      if(stable(a,k)&&stable(b,k))return 'stable threshold';
    }
  }
  const ref=a.quiet,old=b.quiet,fit=c.quiet;
  if(!ref||!old)return;
  if(!fit)return 'missing quiet window';
  if(shapeError(ref,fit,6,16)>shapeError(ref,old,6,16)+.035)return 'attack envelope';
  if(!ref.supported)return;
  if(old.supported&&!fit.supported)return 'lost contact';
  if(!fit.supported&&fit.gapMs>old.gapMs+.5)return 'isolated crossing';
  if(Math.abs(ref.gapMs-fit.gapMs)>Math.abs(ref.gapMs-old.gapMs)+.25)return 'lead duration';
  // Measure error in linear amplitude. With no developed lead, a small
  // change inside the first audible millisecond can span many dB.
  const tolerance=old.supported?.08:.15;
  if(Math.abs(ref.level-fit.level)>Math.abs(ref.level-old.level)+tolerance*ref.level)return 'quiet level';
  if(Math.abs(ref.last-fit.last)>Math.abs(ref.last-old.last)+(old.supported?.12:.25)*Math.max(ref.level,ref.last))return 'final millisecond';
  if(shapeError(ref,fit,0,6)>shapeError(ref,old,0,6)+tolerance*ref.level)return 'quiet envelope';
}

export function protectsApproach(target:PhaseClip,before:PhaseClip,after:PhaseClip,parent?:MotionReport,trial?:MotionReport){
  return !approachIssue(target,before,after,parent,trial);
}
