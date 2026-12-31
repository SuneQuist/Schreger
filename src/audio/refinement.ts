import { mainStrike } from './attack-fit';
import type { MotionReport } from './attack-motion';
import type { MatchResult } from './match-reference';
import type { Colour } from './reference';

// The baseline and the candidate have to describe the same fixed window.
// A polarity reversal, a weak edge or an unsupported threshold sweep is
// insufficient evidence for choosing a seed by a small correlation change.
export function attackReading(m?:MotionReport) {
  const fixed=m?.fixed,main=mainStrike(m);
  if(!m||!fixed||fixed.full==null||main==null||![main,fixed.full].every(Number.isFinite))return;
  const reliable=[m.a,m.b].every(t=>t.strike&&!t.strike.fallback&&t.strike.confidence>=.75);
  const {aFrame,bFrame,count}=fixed.frames;
  return {fixed:fixed.full*m.polarity,main,reliable,polarity:m.polarity,aFrame,bFrame,count};
}
type Attack=ReturnType<typeof attackReading>;
function comparable(a:Attack,b:Attack){
  return !!a?.reliable&&!!b?.reliable&&a.polarity===b.polarity&&a.aFrame===b.aFrame&&
    a.bFrame===b.bFrame&&a.count===b.count;
}
export function keepAttack(base:Attack,next:Attack){
  return !!base&&!!next&&comparable(base,next)&&base.main>=.5&&base.fixed>=.5&&
    next.main>=base.main&&next.fixed>=base.fixed-.005;
}
export function sameAttack(a:Attack,b:Attack){
  return !!a&&!!b&&comparable(a,b)&&Math.abs(a.fixed-b.fixed)<1e-5&&Math.abs(a.main-b.main)<1e-5;
}

// Residuals are relative to the fundamental. Distribute the requested
// correction so that sum(theta_h^2) is small, including the cost of H1.
// Keep the independent upper rotation available as a separate proposal.
export function sharePhase(r:MotionReport,open:Set<string>):Colour[] {
  const root:Colour={},shared:Colour={};
  for(const [end,part] of [[80,'Start'],[140,'Body'],[205,'End']] as const){
    const first='turn'+part+1;
    if(!open.has(first))continue;
    const windows=r.partialScore?.windows.filter(w=>w.endMs===end&&w.degrees!==null&&
      w.phaseConfidence>.15&&open.has('turn'+part+w.h))??[];
    if(!windows.length)continue;
    const rotation=windows.reduce((s,w)=>s+w.h*w.degrees!*w.phaseConfidence,0)/
      windows.reduce((s,w)=>s+w.h*w.h*w.phaseConfidence,1);
    root[first]=shared[first]=Math.max(-18,Math.min(18,rotation));
    for(const w of windows)shared['turn'+part+w.h]=Math.max(-95,Math.min(95,
      (w.h*root[first]-w.degrees!)*w.phaseConfidence));
  }
  return Object.keys(root).length?[shared,root]:[];
}

// Allocate the available trials proportionally, even for small caps.
// Empty stages release their quota to later stages. Front, path and upper
// fit are scheduled before any finite-difference contact sweep can run.
export const stageWeights=[
  ['front',3],['partials',3],['bridge',3],['path',7],['upper',2],
  ['coherent',8],['attack',3],['contact',21]
] as const;
export type Stage=typeof stageWeights[number][0];
export function stageLimits(cap:number){
  let spent=0;
  return stageWeights.map(([stage,weight])=>{
    spent+=weight;
    return {stage,limit:Math.round(cap*spent/50)};
  });
}

// An improvement too small to redirect a search can still win a final
// comparison. Only compare already rendered protected alternatives.
// Every training clip must supply comparable, reliable measurements.
export function betterFinalist(base:MatchResult,other:MatchResult) {
  const x=base.diagnostics,y=other.diagnostics;
  if(!x||!y||x.tradeOff||y.tradeOff||x.live||y.live||
     !(y.after<x.after&&other.error<base.error))return false;
  const before=x.examples.filter(e=>!e.validation),after=y.examples.filter(e=>!e.validation);
  return before.length>0&&before.length===after.length&&before.every((e,i)=>{
    const a=e.after,b=after[i].after;
    if(e.label!==after[i].label||!a.scored||!b.scored||!a.wave||!b.wave||
       !(b.error<=a.error&&b.wave.correlation>=a.wave.correlation))return false;
    const u=attackReading(a.motion),v=attackReading(b.motion);
    const first=(m?:MotionReport)=>m?.sweep?.find(o=>o.percent===10)?.rawCorrelation;
    const f=first(a.motion),g=first(b.motion);
    return !!u&&!!v&&comparable(u,v)&&v.fixed>=u.fixed&&v.main>=u.main&&
      f!=null&&g!=null&&g*v.polarity>=f*u.polarity;
  });
}
