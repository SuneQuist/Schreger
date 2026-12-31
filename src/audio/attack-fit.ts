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

// A direct match keeps the original strike guarantee for the selected
// preview. This second path only controls optional audition slots.
export type StrikeDecision='protected'|'trade'|'missing'|'polarity'|'outsideTolerance'|'contact'|'balance';
export function strikeTolerance(before:MotionReport,after:MotionReport){
  return Math.min(.025,Math.hypot(before.strikeTolerance??0,after.strikeTolerance??0));
}
export function strikeDecision(before?:MotionReport,after?:MotionReport):StrikeDecision {
  if(!losesStrike(before,after))return 'protected';
  const base=mainStrike(before),next=mainStrike(after);
  if(!before||!after||base===null||next===null)return 'missing';
  if(before.polarity!==after.polarity)return 'polarity';
  if(base-next>strikeTolerance(before,after))return 'outsideTolerance';
  const x=before.attackProfile,y=after.attackProfile;
  const a=before.fixed,b=after.fixed;
  if(!x||!y||!a||!b||a.full===null||b.full===null)return 'missing';
  if(a.frames.aFrame!==b.frames.aFrame||a.frames.bFrame!==b.frames.bFrame||a.frames.count!==b.frames.count)return 'missing';
  // Reject large changes to the first-contact evidence or the calibrated
  // 40 ms band mix. Require a tangible fixed-window or timing improvement.
  if(y.totals>x.totals+.05)return 'balance';
  const sign=before.polarity;
  const gates:number[]=[];
  for(const p of [1,5]){
    const get=(r:MotionReport)=>r.onsets.find(g=>g.percent===p)?.correlation;
    const u=get(before),v=get(after);
    if(u==null||v==null)return 'missing';
    gates.push(sign*(v-u));
  }
  const gap=(r:MotionReport)=>Math.abs((r.a.mainMs!-r.a.quietMs!)-(r.b.mainMs!-r.b.quietMs!));
  const lead=gap(after)-gap(before);
  const bands:number[]=[];
  for(const key of ['low','mid','high'] as const){
    const u=a[key],v=b[key];
    if(u===null)continue;
    if(v===null)return 'missing';
    bands.push(sign*(v-u));
  }
  const audible=sign*(b.full-a.full),balance=bands.length?mean(bands):0;
  const timing=x.slices-y.slices;
  if(lead>1||mean(gates)<-.04||audible<-.005||balance<-.025||timing<-.01)return 'contact';
  const support=audible+.5*timing+.15*mean(gates)+.15*balance;
  return (audible>.001||timing>.002) && support>.5*(base-next)?'trade':'contact';
}
