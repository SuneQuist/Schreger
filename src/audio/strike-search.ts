import { anchoredGate, attackSlices, type MotionReport } from './attack-motion';
import type { Colour, Clip } from './reference';

// Probe a small neighbourhood of the *rendered* instrument. These are
// finite differences in native units, not settings for a particular take.
export const contactSteps:Colour={
  tip:1,woodTurn:14,woodTip:1,wireTurn:18,wireTip:1.5,pickTurn:18,pickTip:1.5,
  lowAngle:9,lowPunch:1,midAngle:16,midPulse:1.5,midFront:1,midOnset:.4,
  airAngle:15,airPulse:1.4,airFront:1,impactTrim:.8,impactAir:.8,
  sampleAttack:.5,modelAttack:.5,strikeLift:1,midSecond:1,airSecond:1,recovery:.7
};

// Hold the analysis frames fixed across perturbations, including those
// that moved the trial's peak. A threshold jump isn't a derivative.
export function contactVector(ref:Clip,take:Clip,base:MotionReport,trial:MotionReport,
  weights:{energyTiming:number;contactWave:number}){
  if(!base.fixed||base.a.mainMs==null||base.b.mainMs==null||ref.rate!==take.rate)return;
  const result:number[]=[],n=base.fixed.frames.count;
  function window(a:number,b:number,w:number){
    if(a<0||b<0||a+n>ref.left.length||b+n>take.left.length)return false;
    let aa=0,bb=0;
    for(let i=0;i<n;i++){
      aa+=ref.left[a+i]**2+ref.right[a+i]**2;
      bb+=take.left[b+i]**2+take.right[b+i]**2;
    }
    if(!aa||!bb)return false;
    const gain=Math.sqrt(weights.contactWave*w/100);
    const x=gain/Math.sqrt(aa),y=gain*base.polarity/Math.sqrt(bb);
    for(let i=0;i<n;i++)result.push(y*take.left[b+i]-x*ref.left[a+i],y*take.right[b+i]-x*ref.right[a+i]);
    return true;
  }
  if(!window(base.fixed.frames.aFrame,base.fixed.frames.bFrame,1)||
     !window(Math.round(base.a.mainMs*ref.rate/1000),Math.round(base.b.mainMs*take.rate/1000),1.25))return;
  const gate=(r:MotionReport['a'])=>r.gates.find(g=>g.percent===10);
  const anchor=base.b.strike?.frame;
  const target=gate(base.a);
  const observed=anchor===undefined?gate(trial.b):anchoredGate(take,anchor);
  for(const band of ['full','low','mid','high'] as const){
    const a=target?.[band],b=observed?.[band];
    if(!a)continue;
    if(!b)return;
    const x=attackSlices(a),y=attackSlices(b);
    const gain=Math.sqrt(weights.energyTiming/100)*(band==='full'||band==='mid'?1.5:1);
    for(let i=0;i<x.length;i++)result.push(gain*(Math.sqrt(y[i]+.5)-Math.sqrt(x[i]+.5))/10);
    result.push(gain*(b.first10-a.first10)/40);
  }
  return result.every(Number.isFinite)?result:undefined;
}

export type Direction={id:string;delta:number;vector:number[]};
// Regularized local least squares with a box constraint per direction.
// The prediction is a proposal only. The real render must pass all guards.
export function contactMoves(anchor:number[],directions:Direction[]){
  const basis=directions.filter(d=>d.vector.length===anchor.length)
    .map(d=>({...d,vector:d.vector.map((v,i)=>v-anchor[i])}));
  if(!basis.length)return [];
  return [.0015,.00025].map(damping=>{
    const residual=anchor.slice(),coeff=new Float64Array(basis.length);
    const energy=basis.map(d=>d.vector.reduce((s,v)=>s+v*v,damping));
    for(let round=0;round<12;round++)for(let j=0;j<basis.length;j++){
      const v=basis[j].vector;
      let dot=damping*coeff[j];
      for(let i=0;i<v.length;i++)dot+=residual[i]*v[i];
      const next=Math.max(-3,Math.min(3,coeff[j]-dot/energy[j]));
      for(let i=0;i<v.length;i++)residual[i]+=(next-coeff[j])*v[i];
      coeff[j]=next;
    }
    return Object.fromEntries(basis.map((d,i)=>[d.id,d.delta*coeff[i]]));
  });
}
