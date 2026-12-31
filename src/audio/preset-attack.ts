// Short, causal previews used to propose controls. No preview audio is ever
// saved or substituted for the native render that qualifies a candidate.
import { riseGap } from './rise-fit';
import type { MotionReport } from './attack-motion';
import { ContourVoice } from './contour-voice';
import type { SpectrumProfile } from './match-spectrum';
import type { Clip, Colour } from './reference';
import { adjustField, type MatchField } from './match-fields';

type Pair={
  target:Clip;played:Clip;key:number;motion?:MotionReport;delay:number;
};
const mean=(a:number[])=>a.reduce((x,y)=>x+y,0)/Math.max(1,a.length);
const cap=(x:number,m:number)=>Math.max(-m,Math.min(m,x));
function above(p:SpectrumProfile){return p.shares.slice(4).reduce((a,b)=>a+b,0);}
type Balance={target?:SpectrumProfile[];spectrum?:SpectrumProfile[]};
export function spectralGap(s:Balance){
  const a=s.target?.[0],b=s.spectrum?.[0];
  if(!a?.power||!b?.power||a.upperHz!==b.upperHz||a.upperHz<5000)return;
  const x=above(a),y=above(b);
  if(!Number.isFinite(x+y+a.centroidHz+b.centroidHz))return;
  const odds=(v:number)=>(v+.002)/(1.002-v);
  const tilt=10*Math.log10(odds(x)/odds(y));
  const centre=10*Math.log10((a.centroidHz+50)/(b.centroidHz+50));
  return {tilt,centre,loss:Math.min(1,Math.abs(centre)/6+Math.abs(x-y)*2)};
}

// A shelf above 2 kHz acts on only part of the measured 1 kHz band.
// Estimate the strength from the power ratio and correct against the
// measured result after the filters, voice envelope and mix have run.
export function shelfMove(scores:Balance[],refine=false):Colour{
  const gaps=scores.flatMap(s=>spectralGap(s)??[]);
  if(!gaps.length)return {};
  const level=mean(gaps.map(g=>cap(g.tilt,10)));
  const centre=mean(gaps.map(g=>cap(g.centre,6)));
  if(Math.abs(level)<.25&&Math.abs(centre)<.15)return {};
  const amount=cap(level*(refine?1.05:1.28),refine?4:11);
  return {strike:amount*(refine?.28:.56),ring:amount,air:cap(1.7*centre-1.08*level,refine?3:5)};
}

type Window={i:number;j:number;count:number;weight:number};
function preview(pair:Pair,base:Colour){
  const {motion:m,target,played,key}=pair;
  if(!m?.fixed||m.a.gates.length!==3||m.b.gates.length!==3||target.rate!==played.rate)return;
  const rate=played.rate, {aFrame,bFrame,count}=m.fixed.frames;
  const frames:Window[]=[{i:aFrame,j:bFrame,count,weight:.85}];
  for(const [k,g]of m.a.gates.entries()){
    const i=Math.round(g.onsetMs*.001*rate),j=Math.round(m.b.gates[k].onsetMs*.001*rate);
    frames.push({i,j,count,weight:[.26,.62,1.15][k]});
  }
  // Pin all four windows to the original evidence for this proxy. The
  // native meter will also redetect the trial's own threshold crossings.
  const start=(m.b.firstFrame??0)>=pair.delay?pair.delay:0;
  const end=Math.max(...frames.map(w=>w.j+w.count));
  if(!count||end-start>rate*.045||frames.some(w=>w.i<0||w.j<start||
      w.i+w.count>target.left.length||w.j+w.count>played.left.length))return;
  const filter=(input:Float32Array,settings:Colour)=>{
    const voice=new ContourVoice(rate,key,settings);
    const out=new Float32Array(end);
    for(let i=start;i<end;i++)out[i]=voice.process(input[i]);
    return out;
  };
  // Average the two channels' products, never the channel waveforms.
  const left=filter(played.left,base),right=filter(played.right,base);
  const power=(x:Float32Array,y:Float32Array,at:number)=>{
    let v=0;
    for(let k=at;k<at+count;k++)v+=x[k]*x[k]+y[k]*y[k];
    return v;
  };
  const windows=frames.map(w=>({...w,aa:power(target.left,target.right,w.i),dry:power(left,right,w.j)}));
  if(windows.some(w=>w.aa<=1e-12||w.dry<=1e-12))return;
  return (change:Colour)=>{
    const l=filter(left,change),r=filter(right,change);
    let sum=0;
    for(const {aa,dry,i,j,weight}of windows){
      const bb=power(l,r,j);
      let ab=0;
      for(let k=0;k<count;k++)ab+=target.left[i+k]*l[j+k]+target.right[i+k]*r[j+k];
      const corr=ab/Math.sqrt(aa*Math.max(1e-15,bb));
      const boost=Math.log(Math.max(.01,bb/dry));
      // Discourage solving a short attack by simply removing its energy.
      sum+=weight*(corr-.075*boost*boost);
    }
    return sum;
  };
}

function previewControls(fields:MatchField[]){
  const limits=new Map(fields.filter(f=>f.id.startsWith('contour.')).map(f=>[f.id.slice(8),f]));
  const snap=(values:Colour)=>{
    const result:Colour={};
    for(const [k,v]of Object.entries(values)){
      const f=limits.get(k);
      if(!f||!v)continue;
      // Window timings are absolute in the voice. Everything else is a
      // relative nudge on audio that already contains the current settings.
      const timing=k==='strikeTime'||k==='strikeWidth';
      const next=adjustField(f,f.value,(timing?v-f.value:v)/(f.max-f.min));
      const delta=timing?next:next-f.value;
      if(delta)result[k]=delta;
    }
    return result;
  };
  return {limits,snap};
}

// For the loaded preset only, prefer a clearly stronger proposal on the
// fixed attack and three pinned threshold windows. These projections do
// not qualify a candidate. The renderer must redetect all crossings.
export function preferAligned(pair:Pair,sync:Colour,aligned:Colour,fields:MatchField[]){
  const {snap}=previewControls(fields);
  const a=preview(pair,snap(sync))?.({});
  const b=preview(pair,snap(aligned))?.({});
  return a!=null&&b!=null&&b>a+.05;
}

// Probe opposite rotations and reflections spanning neighbouring fractions
// of one period. The small shared search is bounded independently of pitch.
export function contactPlan(pairs:Pair[],seed:Colour,fields:MatchField[],signal:AbortSignal){
  const {limits,snap}=previewControls(fields);
  if(!['lowAngle','lowPunch','freeReturn4','woodTurn','tip','impactTrim'].some(k=>limits.has(k)))return {};
  const base=snap(seed);
  const jobs=pairs.flatMap(p=>preview(p,base)??[]);
  if(!jobs.length)return {};
  const value=(s:Colour)=>mean(jobs.map(job=>job(s)));
  let best:Colour={},score=value(best);
  const initial=score;
  const visited=new Set(['{}']);
  function search(changes:Colour[]){
    signal.throwIfAborted();
    const origin=best;
    for(const change of changes){
      const s=snap({...origin,...change}),key=JSON.stringify(s);
      if(visited.has(key))continue;
      visited.add(key);
      const measured=value(s)-.002*Object.keys(s).length;
      if(measured>score+.001){best=s;score=measured;}
    }
  }
  search([-1,1].flatMap(sign=>[-6,0,6].map(lowPunch=>({lowAngle:60*sign,lowPunch,lowStart:sign,lowPulseTime:1}))));
  search([-1,1].flatMap(sign=>[2,3,4,5].map(first=>({
    ['freeReturn'+first]:38*sign,['freeReturn'+(first+1)]:38*sign,['freeReturn'+(first+2)]:38*sign
  }))));
  search([-1,1].flatMap(sign=>[-1,0,1].map(turn=>({freeReturn0:sign*35,woodTurn:turn*100,woodTip:4,tip:3}))));
  search([-1,1].flatMap(sign=>[3,5].map(db=>({tip:db*sign,impactTrim:db*sign}))));
  search([-60,-30,0,30,60].map(lowAngle=>({lowAngle})));
  search([-1,0,1].map(lowStart=>({lowStart})));
  if(limits.has('strikeLift')){
    search([-1,1].flatMap(sign=>[9,11,14,17].map(strikeTime=>({strikeLift:sign*5,strikeTime,strikeWidth:5}))));
  }
  search([-1,1].flatMap(sign=>[-1,0,1].map(turn=>({freeReturn0:sign*35,woodTurn:turn*100,woodTip:5,tip:5,impactTrim:3}))));
  search([-110,0,110].flatMap(wireTurn=>[-4,4].map(wireTip=>({wireTurn,wireTip}))));
  if(score<=initial+.02)return {};
  // Convert the selected window back to additive changes for probePreset.
  for(const k of ['strikeTime','strikeWidth']){
    if(best[k]!==undefined)best[k]-=limits.get(k)!.value;
    if(!best.strikeLift||!best[k])delete best[k];
  }
  return best;
}

export function contactLoss(m?:MotionReport){
  if(!m?.fixed||m.fixed.full==null)return;
  const scores=m.onsets.map(g=>{
    const jitter=g.jitter.filter((x):x is number=>x!=null);
    return g.correlation==null?undefined:.6*g.correlation+.4*(jitter.length?mean(jitter):g.correlation);
  });
  const [a,b,c]=scores;
  if(a==null||b==null||c==null)return;
  return 1-(.33*m.fixed.full+.11*a+.25*b+.31*c);
}

// Keep the evidence mask fixed to the unmodified training takes, even
// when a candidate loses an attack or a usable spectrum.
type Evidence=Balance&{scored:boolean;motion?:MotionReport};
type Weights={timing:number;waveform:number;brightness:number;contactWave:number};
export function balancePenalty(bases:(Evidence&{weights:Weights})[],weights:Weights){
  const attack=bases.map(s=>s.scored&&s.weights.contactWave>0&&contactLoss(s.motion)!=null);
  const tone=bases.map(s=>s.scored&&s.weights.brightness>0&&spectralGap(s)!=null);
  const rise=bases.map((s,i)=>attack[i]&&s.weights.timing>0&&riseGap(s.motion)!=null);
  return (scores:Evidence[])=>{
    const a=mean(scores.flatMap((s,i)=>attack[i]?[contactLoss(s.motion)??2]:[]));
    const b=mean(scores.flatMap((s,i)=>tone[i]?[spectralGap(s)?.loss??1]:[]));
    const c=mean(scores.flatMap((s,i)=>rise[i]?[riseGap(s.motion)?.error??1]:[]));
    return weights.contactWave*.0022*a+weights.brightness*.0032*b+Math.min(weights.contactWave,weights.timing)*.0008*c;
  };
}
