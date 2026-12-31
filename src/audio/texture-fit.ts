import { SampleRise } from "./sample-rise";
import { trebleFit } from "./treble-fit";
import { contactClock } from './contact-fit';
import { ContactLeak } from './contact-leak';
import { BridgeVoice } from './bridge-voice';
import { textureMeter } from './match-objectives';
import { adjustField, type MatchField } from './match-fields';
import type { MotionReport } from './attack-motion';
import type { Clip, Colour } from './reference';

type Pair={target:Clip;played:Clip;raised:Clip;delay:number;key:number;motion?:MotionReport;before?:MotionReport};
const mean=(a:number[])=>a.reduce((s,n)=>s+n,0)/a.length;
const copy=(c:Clip,n:number)=>({left:c.left.slice(0,n),right:c.right.slice(0,n),rate:c.rate});
const sides=['left','right'] as const;

function lightContact(p:Pair,s:Colour){
  const {motion:m,target:x,raised:y,played:b}=p;
  if(m?.fixed?.full==null||!m.b.gates.length)return;
  const delay=contactClock(p,s);
  if(delay==null)return;
  const {aFrame,bFrame}=m.fixed.frames;
  const stop=delay+Math.ceil(s.samplePress*y.rate/1000);
  const end=bFrame+Math.ceil(.006*y.rate)+1;
  if(stop>Math.round(m.b.gates[0].onsetMs*y.rate/1000)||stop>end||stop>b.left.length||
    end>y.left.length||aFrame+.006*x.rate>x.left.length)return;
  const meter=textureMeter(x.rate)(x,aFrame/x.rate,.012);
  if(!meter)return;
  const trial=copy(y,end),tap=copy(y,stop);
  let peak=0;
  for(const side of sides){
    const filter=new ContactLeak(y.rate,{...s,sampleLeak:1});
    for(let i=delay;i<stop;i++)tap[side][i]=filter.process(b[side][i],i-delay);
    for(const v of y[side])peak=Math.max(peak,Math.abs(v));
  }
  if(!(peak>0))return;
  const initial=meter.gap(y,bFrame/y.rate);
  return (percent:number)=>{
    for(const side of sides)for(let i=delay;i<stop;i++){
      const v=trial[side][i]=y[side][i]+percent*tap[side][i];
      // Leave headroom for the difference between projected and actual
      // voice output. Never manufacture a new threshold crossing.
      if(Math.abs(v)>.0082*peak)return -Infinity;
    }
    return initial-meter.gap(trial,bFrame/y.rate);
  };
}

function coupling(p:Pair){
  const {target:x,raised:y,motion:m}=p;
  if(m?.fixed?.full==null||!Number.isInteger(m.lagFrames)||x.rate!==y.rate||!Number.isFinite(p.key))return;
  const {aFrame,bFrame}=m.fixed.frames;
  const start=Math.max(0,Math.round(p.delay));
  const root=440*2**((p.key-69)/12);
  const meter=textureMeter(x.rate);
  const frames:{weight:number;b:number;initial:number;gap:(other:Clip,at:number)=>number}[]=[];
  for(const t of [.042,.074,.106,.138,.17,.202]){
    const a=aFrame/x.rate+t,b=bFrame/y.rate+t;
    if((a+.032)*x.rate>x.left.length||(b+.032)*y.rate>y.left.length)break;
    const frame=meter(x,a,.064);
    if(frame)frames.push({...frame,b,initial:frame.gap(y,b)});
  }
  if(frames.length<2)return;
  const weight=frames.reduce((s,f)=>s+f.weight,0);
  const n=Math.ceil((frames[frames.length-1].b+.032)*y.rate);
  const out=copy(y,n);
  let xx=0;
  for(const side of sides)for(let i=0;i<n;i++)xx+=(x[side][i-m.lagFrames]??0)**2;
  const signed=(clip:Clip)=>{
    let yy=0,xy=0;
    for(const side of sides)for(let i=0;i<n;i++){
      const v=clip[side][i];
      yy+=v*v;xy+=v*(x[side][i-m.lagFrames]??0);
    }
    return xy/Math.sqrt(Math.max(1e-20,xx*yy));
  };
  const initial=signed(out);
  return {root,measure:(bridgeMotion:number,bridgeRatio:number)=>{
    for(const side of sides){
      const voice=BridgeVoice.create(y.rate,root,{bridgeMotion,bridgeRatio});
      if(!voice)return -Infinity;
      for(let i=start;i<n;i++)out[side][i]=voice.process(y[side][i],i-start);
    }
    const change=signed(out)-initial;
    if(change<-.001)return -Infinity;
    const gain=frames.reduce((s,f)=>s+f.weight*(f.initial-f.gap(out,f.b)),0)/weight;
    return gain>0?gain+8*change:-Infinity;
  }};
}

// Two disjoint intervals of the existing voice. Select common controls
// across training takes. Only a fresh native render may become a winner.
export function textureFit(pairs:Pair[],fields:MatchField[],signal:AbortSignal,settings:Colour={}):Colour{
  signal.throwIfAborted();
  const open=new Map(fields.map(f=>[f.id,f]));
  const s={...settings},result:Colour={};
  for(const f of fields)if(f.id.startsWith('contour.'))s[f.id.slice(8)]=f.value;
  if(!pairs.length||pairs.some(p=>p.target.rate!==p.raised.rate||p.target.rate<8000))return {};
  const leak=open.get('contour.sampleLeak');
  if(leak&&s.sampleGrip&&s.sampleRise&&s.samplePress&&!s.sampleLeak){
    const jobs=pairs.map(p=>lightContact(p,s));
    let best=.02;
    if(jobs.every(j=>!!j))for(let k=1;k<=32;k++){
      signal.throwIfAborted();
      const depth=adjustField(leak,0,k/32);
      const scores=jobs.map(j=>j(depth));
      const score=mean(scores)-.002*depth;
      if(scores.every(v=>v>=0)&&score>best){best=score;result.sampleLeak=depth;}
    }
  }
  const motion=open.get('contour.bridgeMotion'),ratio=open.get('contour.bridgeRatio');
  if(motion&&!s.bridgeMotion){
    const jobs=pairs.map(coupling);
    if(!jobs.every(j=>!!j))return result;
    const root=mean(jobs.map(j=>j.root)),base=s.bridgeRatio??15;
    const ratios=new Set([base]);
    // Probe the lower and upper parts of the measured noise bands in
    // pitch-relative coordinates. A locked centre remains unchanged.
    if(ratio)for(const hz of [1200,1600,2100,2400,2800,3400,5600])
      ratios.add(adjustField(ratio,base,(hz/root-base)/(ratio.max-ratio.min)));
    let best=.007;
    for(const centre of ratios)for(const depth of [30,55,78]){
      signal.throwIfAborted();
      const score=mean(jobs.map(j=>j.measure(depth,centre)))-depth*.00006;
      if(score>best){
        best=score;result.bridgeMotion=depth;
        if(ratio)result.bridgeRatio=centre-base;
      }
    }
  }
  return result;
}

// A shorter rebound can take upper partials out of the attack. Re-use
// the measured shelf fitter before spending the last native audition.
export function textureBalance(pairs:Pair[],fields:MatchField[],signal:AbortSignal,settings:Colour,move:Colour){
  const s={...settings};
  for(const f of fields)if(f.id.startsWith('contour.'))s[f.id.slice(8)]=f.value;
  const next={...s};
  for(const key of Object.keys(move))next[key]=(s[key]??0)+move[key];
  const previews=pairs.map(p=>{
    signal.throwIfAborted();
    const played=copy(p.raised,p.raised.left.length);
    const delay=contactClock(p,s)??Math.max(0,Math.round(p.delay));
    const shape=new SampleRise(played.rate,next);
    for(const side of sides){
      const voice=move.bridgeMotion?BridgeVoice.create(played.rate,440*2**((p.key-69)/12),{
        bridgeRatio:next.bridgeRatio,bridgeMotion:move.bridgeMotion}):undefined;
      const data=played[side];
      for(let i=delay;i<data.length;i++){
        if(voice)data[i]=voice.process(data[i],i-delay);
        if(move.sampleSettle)data[i]*=shape.settling(i-delay);
      }
    }
    return {...p,played};
  });
  return trebleFit(previews,fields,signal,s);
}

// An improvement in average noise must never buy a worse attack on
// another training take. Check the actual mixer output, including any
// peak change that might have moved a raw threshold crossing.
export function textureSafe(a?:MotionReport,b?:MotionReport){
  if(a?.fixed?.full==null||b?.fixed?.full==null||b.fixed.full<a.fixed.full-.0001)return false;
  if(a.b.gates.length!==3||b.b.gates.length!==3||a.onsets.length!==3)return false;
  return a.onsets.every((o,i)=>{
    const after=b.onsets[i]?.correlation;
    const drift=Math.abs(a.b.gates[i].onsetMs-b.b.gates[i].onsetMs);
    return o.correlation!=null&&after!=null&&after>=o.correlation-.001&&drift<=(i===0?1000/a.rate:.12);
  });
}
