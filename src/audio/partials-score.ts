import type { MotionDescription, MotionReport } from './attack-motion';
import { frameMeter } from './spectrum';

type WindowSample = {
  h:number; startMs:number; endMs:number;
  deltaDb:number; degrees:number|null; confidence:number; phaseConfidence:number;
};
type Gap = {leftHz:number;rightHz:number;refDb:number;takeDb:number;confidence:number};
export type PartialScore = {
  level:number|null;phase:number|null;valley:number|null;
  windows:WindowSample[];gap:Gap|null;
};

const unit=(x:number)=>Math.max(0,Math.min(1,x));
const db=(x:number)=>10*Math.log10(Math.max(1e-12,x));
const wrap=(angle:number)=>Math.atan2(Math.sin(angle),Math.cos(angle));

// Only analysis uses these transforms. frameMeter returns an independent
// power spectrum per call, so a scratch transform can serve both signals.
const meters=new Map<number,ReturnType<typeof frameMeter>>();
function spectrum(x:MotionDescription,start:number,count:number){
  const n=2**Math.ceil(Math.log2(count));
  let measure=meters.get(n);
  if(!measure)meters.set(n,measure=frameMeter(n));
  const {left,right,rate}=x.clip;
  const power=measure(left,right,start,count);
  // Integrate fractional edge bins for pitches between grid points.
  const band=(lo:number,hi:number)=>{
    const a=lo*n/rate,b=hi*n/rate;
    let sum=0;
    for(let i=Math.max(1,Math.floor(a+.5));i<power.length&&i<b+.5;i++)
      sum+=power[i]*(Math.min(i+.5,b)-Math.max(i-.5,a));
    return sum;
  };
  return band;
}

// Phase at the nominal partial alone can be meaningless under beating.
// Measure the coherent fraction of its whole band. Never substitute this
// narrow projection for the level of a slightly detuned or split mode.
function project(x:MotionDescription,start:number,n:number,hz:number,band:number){
  const {left,right,rate}=x.clip;
  const w=2*Math.PI*hz/rate, c=Math.cos(w), s=Math.sin(w);
  const a=Math.cos(2*Math.PI/n),b=Math.sin(2*Math.PI/n);
  let u=1,v=0,m=1,t=0,lr=0,li=0,rr=0,ri=0;
  for(let k=0;k<n;k++){
    const weight=.5-.5*m,l=left[start+k]*weight,r=right[start+k]*weight;
    lr+=u*l;li-=v*l;rr+=u*r;ri-=v*r;
    const nu=u*c-v*s, nm=m*a-t*b;
    v=v*c+u*s;u=nu;t=t*a+m*b;m=nm;
  }
  const norm=lr*lr+li*li+rr*rr+ri*ri;
  const fraction=band>0?unit(norm*1.5*2**Math.ceil(Math.log2(n))/(n*band)):0;
  return {lr,li,rr,ri,norm,fraction};
}
type Projection=ReturnType<typeof project>;
function rotation(x:Projection,y:Projection,polarity:number){
  const re=y.lr*x.lr+y.li*x.li+y.rr*x.rr+y.ri*x.ri;
  const im=y.li*x.lr-y.lr*x.li+y.ri*x.rr-y.rr*x.ri;
  const stereo=x.norm&&y.norm?unit(Math.hypot(re,im)/Math.sqrt(x.norm*y.norm)):0;
  const confidence=unit((stereo-.45)/.45)*unit((Math.min(x.fraction,y.fraction)-.08)/.55);
  return {angle:Math.atan2(polarity*im,polarity*re),confidence};
}

type Band=ReturnType<typeof spectrum>;
// Use the strongest resolved reference pair, even if a candidate fills the
// gap completely. A surviving single-bin notch cannot stand in for its area.
function measureGap(report:MotionReport,a:Band,b:Band){
  let best=0, gap:Gap|null=null;
  for(const band of report.ringing??[]){
    const w=band.windows.find(x=>x.startMs===80&&x.endMs===180);
    if(!w)continue;
    const peaks=[...w.a.peaks].sort((x,y)=>x.hz-y.hz);
    for(const d of w.a.dips){
      const i=peaks.findIndex(p=>p.hz>d.hz);
      if(i<1||d.confidence<.25)continue;
      const left=peaks[i-1],right=peaks[i],span=right.hz-left.hz;
      if(span<3*1000/(w.endMs-w.startMs))continue;
      const merit=d.confidence*Math.sqrt(left.share*right.share)*10**(w.a.levelDb/20);
      if(merit<=best)continue;
      const mid=(left.hz+right.hz)/2,q=span/4;
      function depth(s:Band){
        const shoulders=s(left.hz-q,left.hz+q)+s(right.hz-q,right.hz+q);
        return shoulders>0?Math.min(36,-db(2*s(mid-q,mid+q)/shoulders)):0;
      }
      const refDb=depth(a);
      if(refDb<3)continue;
      gap={leftHz:left.hz,rightHz:right.hz,refDb,takeDb:depth(b),confidence:d.confidence};
      best=merit;
    }
  }
  return gap;
}

// Both clocks start at the sustained strike. Every window has a common
// physical age and the reference fixes which partials deserve a vote.
export function comparePartials(ref:MotionDescription,take:MotionDescription,report:MotionReport):PartialScore{
  const result:PartialScore={level:null,phase:null,valley:null,windows:[],gap:null};
  const {pitch,clip:{rate}}=ref;
  if(!pitch||pitch!==take.pitch||rate!==take.clip.rate)return result;
  const frame=(ms:number)=>Math.round(ms*rate/1000);
  const a=report.a.strike?.frame??frame(report.a.mainMs??-1);
  const b=report.b.strike?.frame??frame(report.b.mainMs??-1);
  if(a<0||b<0)return result;
  const span=Math.min(ref.end-a,ref.clip.left.length-a,take.clip.left.length-b);
  if(span>=frame(180)&&report.ringing?.length){
    const at=frame(80),count=frame(180)-at;
    const gap=result.gap=measureGap(report,spectrum(ref,a+at,count),spectrum(take,b+at,count));
    if(gap)result.valley=gap.confidence*unit(Math.abs(gap.refDb-gap.takeDb)/12);
  }
  if(span<frame(80)||pitch*4.5>=rate/2)return result;
  // Normalize both takes over the same post-strike time range. In each
  // window preserve the decay of a partial relative to that overall level.
  function energy(x:MotionDescription,start:number){
    const {left,right}=x.clip;
    let sum=0;
    for(let i=start;i<start+Math.min(span,frame(205));i++)sum+=left[i]**2+right[i]**2;
    return sum;
  }
  const aa=energy(ref,a),bb=energy(take,b);
  if(!aa||!bb)return result;
  let level=0,count=0,phase=0,evidence=0;
  for(const [from,to] of [[40,80],[80,140],[140,205]]){
    const end=frame(to);
    if(end>span)continue;
    const n=Math.max(end-frame(from),Math.ceil(3.75*rate/pitch)),start=end-n;
    if(start<frame(10))continue;
    const x=spectrum(ref,a+start,n),y=spectrum(take,b+start,n);
    const total=x(0,rate/2),other=y(0,rate/2);
    if(!total)continue;
    const read=(h:number)=>{
      const hz=h*pitch,lo=hz-.46*pitch,hi=hz+.46*pitch;
      const p=x(lo,hi),q=y(lo,hi);
      const turn=rotation(project(ref,a+start,n,hz,p),project(take,b+start,n,hz,q),report.polarity);
      const presence=(value:number)=>unit((db(value)+45)/20);
      const confidence=presence(p/total);
      const reliable=Math.min(confidence,other?presence(q/other):0);
      return {p,q,confidence,angle:turn.angle,quality:turn.confidence*reliable};
    };
    const root=read(1);
    for(let h=4;h<=6&&(h+.46)*pitch<rate/2;h++){
      const part=read(h);
      const {p,q,confidence}=part;
      if(!confidence)continue;
      const deltaDb=db(q/bb)-db(p/aa);
      const phaseConfidence=Math.min(root.quality,part.quality);
      const degrees=phaseConfidence>0?wrap(part.angle-h*root.angle)*180/Math.PI:null;
      result.windows.push({h,startMs:1000*start/rate,endMs:to,deltaDb,degrees,confidence,phaseConfidence});
      // Quadratic pooling keeps one weak partial from disappearing behind
      // two accurate neighbours. A missing candidate partial still costs.
      level+=confidence*unit(Math.abs(deltaDb)/12)**2;
      count++;
      if(degrees!==null){
        phase+=phaseConfidence*Math.abs(degrees)/180;
        evidence+=phaseConfidence;
      }
    }
  }
  if(count)result.level=Math.sqrt(level/count);
  if(evidence)result.phase=phase/count;
  return result;
}
