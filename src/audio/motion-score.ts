import { gateWeight, type MotionReport } from './attack-motion';

// The audible marker comes from the unedited render. Quiet crossings are
// still measured, but a long, ambiguous lead-in gets limited influence.
export function scoreMotion(r:MotionReport){
  const e=r.errors;
  if(r.attackProfile&&e.energyTiming!=null){
    const {slices,totals,early}=r.attackProfile;
    e.energyTiming=Math.min(1,.35*e.energyTiming+1.15*slices+.45*totals);
    if(early!==undefined)e.energyTiming=.72*e.energyTiming+.28*early;
  }
  if(e.contactWave===null||r.fixed?.full==null)return;
  const gap=(x:MotionReport['a'])=>(x.mainMs??0)-(x.quietMs??0);
  const confidence=1/(1+Math.abs(gap(r.a)-gap(r.b))/2);
  const distance=(x:number)=>Math.max(0,1-r.polarity*x)/2;
  let sum=distance(r.fixed.full)*3,count=3;
  for(const gate of r.onsets){
    if(gate.correlation==null)continue;
    const w=r.a.strike ? (gate.percent===10?3:1)*gateWeight(r.a,gate.percent)
      : gate.percent===10?3:confidence;
    const range=gate.jitter.filter((v):v is number=>v!==null);
    const nearby=range.reduce((s,x)=>s+distance(x),0)/(range.length||1);
    // Even identical waveforms decorrelate under a sample shift. Bound
    // sensitivity by the central error so identity remains an exact zero.
    const central=distance(gate.correlation);
    sum+=w*(.8*central+.2*Math.min(nearby,4*central));count+=w;
  }
  e.contactWave=Math.min(1,.2*e.contactWave+1.25*sum/count);
}
