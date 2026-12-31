import type { MotionDescription, MotionReport } from './attack-motion';
import type { Colour } from './reference';

// Keep PCM out of the public measurements. Only demodulate the trial
// selected as the centre of a harmonic search, not every rendered trial.
type Pair={ref:MotionDescription;take:MotionDescription};
const sources=new WeakMap<MotionReport,Pair>();
export function bindHarmonics(report:MotionReport,ref:MotionDescription,take:MotionDescription){
  if(ref.pitch>0&&ref.pitch===take.pitch&&ref.clip.rate===take.clip.rate)
    sources.set(report,{ref,take});
}

// Windowed stereo projection. Use each channel independently so anti-phase
// channels do not cancel, and reject partials below the local energy floor.
function project(x:MotionDescription,start:number,n:number,hz:number){
  if(start<x.start||start+n>x.end)return;
  const {rate,left,right}=x.clip;
  const w=2*Math.PI*hz/rate,c=Math.cos(w),s=Math.sin(w);
  let u=1,v=0,lr=0,li=0,rr=0,ri=0,power=0;
  for(let k=0;k<n;k++){
    const weight=.5-.5*Math.cos(2*Math.PI*k/n);
    const l=left[start+k],r=right[start+k];
    lr+=weight*l*u;li-=weight*l*v;rr+=weight*r*u;ri-=weight*r*v;
    power+=weight*(l*l+r*r);
    const next=u*c-v*s;
    v=v*c+u*s;u=next;
  }
  const norm=lr*lr+li*li+rr*rr+ri*ri;
  if(!power||4*norm/(n*power)<.0002)return;
  return {lr,li,rr,ri,norm};
}

const limit=(v:number,cap:number)=>Math.max(-cap,Math.min(cap,v));

// Incremental controls. Follow the candidate's note age but keep one
// reference lag for every partial and time slice. Do not realign peaks.
export function harmonicPlans(report:MotionReport|undefined,key:number):Colour[]{
  if(!report?.fixed||report.b.mainMs===null)return [];
  const pair=sources.get(report);
  if(!pair)return [];
  const {ref,take}=pair,{rate,polarity}=report;
  const root=440*2**((key-69)/12);
  if(Math.abs(root-ref.pitch)>.001||!Number.isFinite(root))return [];
  const {aFrame,bFrame}=report.fixed.frames;
  const onset=Math.round(report.b.mainMs*rate/1000);
  const lag=bFrame-aFrame;
  const n=Math.ceil(rate*Math.max(.038,3.8/root));
  const end=Math.min(ref.end+lag,take.end,onset+Math.round(.21*rate));
  const first=Math.max(ref.start+lag,onset);
  if(first<0||first+n>end)return [];
  let aa=0,bb=0;
  for(let i=first;i<end;i++){
    aa+=ref.clip.left[i-lag]**2+ref.clip.right[i-lag]**2;
    bb+=take.clip.left[i]**2+take.clip.right[i]**2;
  }
  if(!aa||!bb)return [];
  const angles:Colour={},gains:Colour={};
  let strongest=0,single:Colour={};
  for(let h=1;h<=6&&h*root<rate*.45;h++){
    let previous:number|undefined;
    let turns=0,trims=0,observed=0;
    const isolated:Colour={};
    for(const [j,label] of ['Start','Body','End'].entries()){
      const start=onset+Math.round([35,100,180][j]*rate/1000-n/2);
      const x=project(ref,start-lag,n,h*root),y=project(take,start,n,h*root);
      if(!x||!y)continue;
      // Reference times conjugate(candidate). A positive turn leads.
      const re=y.lr*x.lr+y.li*x.li+y.rr*x.rr+y.ri*x.ri;
      const im=x.li*y.lr-x.lr*y.li+x.ri*y.rr-x.rr*y.ri;
      const coherence=Math.hypot(re,im)/Math.sqrt(x.norm*y.norm);
      if(coherence<.55)continue;
      let phase=Math.atan2(im*polarity,re*polarity)*180/Math.PI;
      if(previous!==undefined&&Math.abs(previous-phase)>270)phase+=Math.sign(previous)*360;
      previous=phase;
      const gain=10*Math.log10(x.norm*bb/(y.norm*aa));
      const degrees=Math.round(limit(phase*coherence,h===1?20:135));
      const db=Math.round(10*limit(gain*coherence,h===1?1.5:9))/10;
      if(Math.abs(degrees)>=2)isolated['turn'+label+h]=angles['turn'+label+h]=degrees;
      if(Math.abs(db)>=.2){
        isolated['arc'+label+h]=db;
        gains['arc'+label+h]=limit(db,4);
      }
      turns+=degrees;trims+=db;observed++;
    }
    // Reserve the largest boosts for a single persistent mode. Adding
    // signed residuals discounts reversals and isolated noisy slices.
    const score=Math.abs(turns)/135+Math.abs(trims)/9;
    if(observed>=2&&score>strongest){
      strongest=score;
      single=isolated;
    }
  }
  const joint={...angles,...gains};
  const mild:Colour={},focused:Colour={...angles,...single};
  for(const [id,x] of Object.entries(joint)){
    const scale=id.startsWith('turn')?1:10;
    const step=Math.round(.5*x*scale)/scale;
    if(step)mild[id]=step;
    if(id.startsWith('arc')&&id.endsWith('1')&&step)focused[id]=step;
  }
  const plans=[joint,focused,angles,mild,single,gains].filter(p=>Object.keys(p).length);
  const seen=new Set<string>();
  return plans.filter(p=>{
    const signature=JSON.stringify(Object.entries(p).sort(([a],[b])=>a.localeCompare(b)));
    if(seen.has(signature))return false;
    seen.add(signature);
    return true;
  }).slice(0,5);
}
