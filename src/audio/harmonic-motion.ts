import type { Clip } from './reference';
import { compareWave } from './match-wave';
import { partials } from '../core/contour';

export const motionField=/^contour\.(phase|settle|tail)([1-8])$/;
type Suggestion={step:number;weight:number};
export type MotionHints=Map<string,Suggestion>;

// Measure complex coefficients at the played pitch. Use the same time origin
// on each side so the estimated phase excludes the delay between recordings.
function project(clip:Clip,hz:number,center:number,width:number,offset:number) {
  const {rate,left,right}=clip;
  const start=Math.max(0,Math.ceil((center-width/2+offset)*rate));
  const end=Math.min(left.length,Math.floor((center+width/2+offset)*rate));
  let lr=0,li=0,rr=0,ri=0,power=0,sum=0;
  for(let i=start;i<end;i++) {
    const t=i/rate-offset;
    const w=.5+.5*Math.cos(2*Math.PI*(t-center)/width);
    const c=w*Math.cos(2*Math.PI*hz*t),s=-w*Math.sin(2*Math.PI*hz*t);
    lr+=left[i]*c; li+=left[i]*s; rr+=right[i]*c; ri+=right[i]*s;
    power+=w*(left[i]**2+right[i]**2); sum+=w;
  }
  const energy=lr*lr+li*li+rr*rr+ri*ri;
  return {lr,li,rr,ri,energy,share:power>1e-10?Math.min(1,2*energy/(power*sum)):0};
}
const wrap=(degrees:number)=>degrees-360*Math.round(degrees/360);
const bounded=(x:number,lo:number,hi:number)=>Math.max(lo,Math.min(x,hi));

export function motionHints(ref:Clip,trial:Clip,key:number):MotionHints {
  const hints:MotionHints=new Map();
  const root=440*2**((key-69)/12);
  const duration=Math.min(.35,ref.left.length/ref.rate,trial.left.length/trial.rate);
  // Very short notes cannot resolve neighbours in the harmonic series.
  if(duration<.055 || root*duration<4) return hints;
  const alignment=compareWave(ref,trial), shift=alignment.lagMs*.001;
  const width=Math.min(duration*.58,Math.max(.034,3/root));
  const start=width/2+Math.max(0,-shift), end=duration-width/2-Math.max(0,shift);
  if(end<=start) return hints;
  const first=Math.min(end,.013+start), last=Math.min(end,.17);
  const polarity=alignment.correlation<0?-1:1;
  for(const h of partials){
    const hz=root*h;
    if(hz>=.46*Math.min(ref.rate,trial.rate)) break;
    const observe=(time:number)=>{
      const a=project(ref,hz,time,width,0),b=project(trial,hz,time,width,shift);
      // A stereo inner product preserves opposite-polarity channels.
      const re=a.lr*b.lr+a.li*b.li+a.rr*b.rr+a.ri*b.ri;
      const im=a.li*b.lr-a.lr*b.li+a.ri*b.rr-a.rr*b.ri;
      const agreement=Math.hypot(re,im)/Math.max(1e-20,Math.sqrt(a.energy*b.energy));
      const weight=agreement*Math.sqrt(a.share*b.share);
      if(weight<.003 || Math.min(a.share,b.share)<.0006) return;
      return {angle:Math.atan2(im*polarity,re*polarity)*180/Math.PI,db:10*Math.log10(a.share/b.share),weight};
    };
    const a=observe(first),b=observe(last), peak=a??b;
    if(!peak) continue;
    const add=(name:string,amount:number,weight:number,lo:number,hi:number)=>{
      const size=bounded(Math.abs(amount),lo,hi);
      hints.set('contour.'+name+h,{step:size,weight});
    };
    add('phase',peak.angle*.65,peak.weight,12,65);
    if(!a||!b||last-first<.02) continue;
    const confidence=Math.sqrt(a.weight*b.weight);
    add('settle',wrap(b.angle-a.angle),confidence,18,70);
    add('tail',b.db-a.db,confidence,2,6);
  }
  return hints;
}

// A common setting may affect multiple pitches. Use intermediate steps
// weighted by observed energy. Each direction is checked against real audio.
export function sharedMotion(hints:MotionHints[]) {
  const result:MotionHints=new Map();
  for(const window of hints) for(const [key,{step,weight}] of window){
    const prev=result.get(key);
    result.set(key,prev?{step:(step*weight+prev.step*prev.weight)/(weight+prev.weight),
      weight:weight+prev.weight}:{step,weight});
  }
  return result;
}
