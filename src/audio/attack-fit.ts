import type { MotionReport } from './attack-motion';
import type { Resonance } from '../core/fingerprint';
import type { Clip, Colour } from './reference';

export const developmentKeys=['midPulse','airPulse','midFront','airFront','lowStart','lowBody','contactShape'] as const;
export type Observation={report:MotionReport; key:number};
const mean=(x:number[])=>x.reduce((s,n)=>s+n,0)/x.length;
const bound=(x:number,r:number)=>Math.max(-r,Math.min(x,r));

// The separately aligned main strike must remain a useful match even
// when the full-note lag favours a different bass phase. Only protect
// an established, same-polarity comparison, never a weak coincidence.
export function mainStrike(report?:MotionReport) {
  const value=report?.onsets.find(g=>g.percent===10)?.correlation;
  return value==null?null:value*report!.polarity;
}

export function losesStrike(before?:MotionReport,after?:MotionReport) {
  const initial=mainStrike(before);
  if(initial===null||initial<.5)return false;
  const trial=mainStrike(after);
  return trial===null||trial+1e-7<initial;
}

// Estimate the gain difference between halves from their power ratio.
// Use all reliable onset anchors. Opposing directions cancel rather than
// turning one uncertain crossing into a large change.
export function developmentMoves(observations:Observation[]):Colour {
  const hints:Colour={};
  for(const band of ['mid','high'] as const){
    const changes=observations.flatMap(({report:{a,b}})=>a.gates.flatMap((gate,i)=>{
      const x=gate[band]?.firstHalf,y=b.gates[i]?.[band]?.firstHalf;
      if(x==null||y==null||Math.min(x,100-x,y,100-y)<.5)return [];
      return [bound(10*Math.log10(x*(100-y)/(y*(100-x))),6)];
    }));
    const early=observations.flatMap(({report:{a,b}})=>a.gates.flatMap((gate,i)=>{
      const x=gate[band]?.first10,y=b.gates[i]?.[band]?.first10;
      if(x==null||y==null||Math.min(x,100-x,y,100-y)<.5)return [];
      const hint=bound(10*Math.log10(x*(100-y)/(y*(100-x))),9);
      return gate.percent===10?[hint,hint]:[hint];
    }));
    if(early.length)hints[band==='mid'?'midPulse':'airPulse']=mean(early);
    if(changes.length)hints[band==='mid'?'midFront':'airFront']=mean(changes);
  }
  for(const body of [false,true]) {
    const leads=observations.flatMap(({report,key})=>{
      const hz=440*2**((key-69)/12);
      if(hz>550)return [];
      // Convert wrapped phase residuals to equivalent milliseconds. Allow
      // uncertain signs to be challenged by the subsequent +/- probes.
      const readings=report.partials.filter(p=>p.h<=2&&(body
        ? p.startMs>=40 && p.startMs<140 : p.startMs===0));
      if(!readings.length)return [];
      const scale=readings.reduce((n,p)=>n+p.h*p.h,0);
      const rotation=readings.reduce((n,p)=>n-p.degrees*p.h,0)/scale;
      const lead=rotation/(.36*hz);
      return [bound(body?lead:lead*3,body?.6:1)];
    });
    if(leads.length)hints[body?'lowBody':'lowStart']=mean(leads);
  }
  return hints;
}

// Invert ResonanceVoice's pitch-follow rule for the active course. A
// measured peak is a proposal, never a retune of the string itself. Probe
// the centre and the shoulders of the resonance before adjusting its gain.
export function followTowards(mode:Resonance, key:number, interval:number, targetHz:number) {
  const distance=key+interval-mode.key;
  if(!distance||mode.db<=0||targetHz<=0)return;
  const centre=mode.hz*2**(distance*mode.follow/1200);
  if(Math.abs(Math.log2(targetHz/centre))>1/6)return;
  const follow=1200*Math.log2(targetHz/mode.hz)/distance;
  if(follow<0||follow>100)return;
  const width=Math.min(5,Math.abs(1200*Math.log2(1+.25/mode.q)/distance));
  return {follow,width};
}

// Compare the first ten audible milliseconds on each candidate's own
// clock. A shared digital pad must not make two attacks look different.
export function attackSimilarity(a:Clip,b:Clip) {
  if(a.rate!==b.rate)return;
  function onset(c:Clip){
    let peak=0;
    for(let i=0;i<c.left.length;i++)peak=Math.max(peak,Math.abs(c.left[i]),Math.abs(c.right[i]));
    return peak?c.left.findIndex((v,i)=>Math.max(Math.abs(v),Math.abs(c.right[i]))>=peak*.01):-1;
  }
  const i=onset(a),j=onset(b),n=Math.round(.01*a.rate);
  if(i<0||j<0||i+n>a.left.length||j+n>b.left.length)return;
  let aa=0,bb=0,ab=0;
  for(let k=0;k<n;k++){
    const l=a.left[i+k],r=a.right[i+k],u=b.left[j+k],v=b.right[j+k];
    aa+=l*l+r*r;bb+=u*u+v*v;ab+=l*u+r*v;
  }
  return aa&&bb?Math.min(1,Math.abs(ab/Math.sqrt(aa*bb))):undefined;
}
