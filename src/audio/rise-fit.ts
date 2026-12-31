import { quietApproach, quietCost } from './contact-guard';
import { SampleRise } from './sample-rise';
import type { MotionReport } from './attack-motion';
import { adjustField, type MatchField } from './match-fields';
import type { Clip, Colour } from './reference';

type Pair={target:Clip;played:Clip;delay:number;motion?:MotionReport};
type Timing=MotionReport['a'];
const mean=(a:number[])=>a.reduce((x,y)=>x+y,0)/Math.max(1,a.length);
const ms=(m:Timing)=>m.gates.map(g=>g.onsetMs);
const span=(t:number[])=>t[2]-t[0];

export function riseGap(m?:MotionReport){
  if(!m||m.a.gates.length!==3||m.b.gates.length!==3)return;
  const a=ms(m.a),b=ms(m.b),duration=span(a);
  if(m.a.approach&&(!m.a.approach.stable||m.a.approach.quiet?.supported===false))return;
  if(duration<1||duration>18||a[2]>45||a[1]<=a[0]||a[1]>=a[2])return;
  const distance=(i:number)=>Math.min(1,Math.abs((b[i]-b[0])-(a[i]-a[0]))/Math.max(2,duration));
  return {duration,current:span(b),error:.7*distance(2)+.3*distance(1)};
}

// Predict only the attack of the dry candidate. At most 48 ms are copied.
// The real search will re-render the oscillator, effects and master bus,
// independently measuring all three crossings again.
function meter({target,played,delay,motion}:Pair){
  if(!motion?.fixed||target.rate!==played.rate||motion.a.gates.length!==3||motion.b.gates.length!==3)return;
  const rate=played.rate,unit=rate/1000;
  const a=ms(motion.a),b=ms(motion.b);
  const approach=motion.a.approach?.quiet;
  if(motion.a.approach&&(!motion.a.approach.stable||approach?.supported===false))return;
  const duration=span(a);
  if(b[2]>30||a[2]>36||b[1]<b[0]||duration<0)return;
  const start=(motion.b.firstFrame??0)>=delay?delay:0;
  const frames=Math.min(played.left.length,Math.floor(48*unit));
  const len=motion.fixed.frames.count;
  const points=[...a.map(t=>Math.round(t*unit)),motion.fixed.frames.aFrame];
  if(!len||points.some(i=>i<0||i+len>target.left.length)||motion.fixed.frames.bFrame+len>frames)return;
  const x=played.left,y=played.right;
  const amp=new Float64Array(frames),gain=new Float64Array(frames);
  let tail=0;
  for(let i=0;i<frames;i++)amp[i]=Math.max(Math.abs(x[i]),Math.abs(y[i]));
  for(let i=frames;i<x.length;i++)tail=Math.max(tail,Math.abs(x[i]),Math.abs(y[i]));
  const energy=points.map(i=>{
    let sum=0;
    for(let k=i;k<i+len;k++)sum+=target.left[k]**2+target.right[k]**2;
    return sum;
  });
  if(energy.some(n=>n<1e-12))return;
  const corr=(gate:number,j:number)=>{
    if(j<0||j+len>frames)return -1;
    let dot=0,power=0;
    for(let i=points[gate],k=j;k<j+len;k++,i++){
      const l=x[k]*gain[k],r=y[k]*gain[k];
      dot+=target.left[i]*l+target.right[i]*r;
      power+=l*l+r*r;
    }
    return dot/Math.sqrt(Math.max(1e-20,power*energy[gate]));
  };
  const measure=(s?:Colour)=>{
    const shape=s?new SampleRise(rate,s):undefined;
    let peak=tail;
    for(let i=0;i<frames;i++){
      const g=gain[i]=shape?shape.gain(Math.max(0,i-start)):1;
      peak=Math.max(peak,g*amp[i]);
    }
    if(!peak)return -2;
    const crossing=(threshold:number)=>{
      let j=0;
      while(j<frames&&gain[j]*amp[j]<threshold*peak)j++;
      return j;
    };
    const j=[crossing(.01),crossing(.05),crossing(.1)];
    if(j[2]+len>frames)return -2;
    const timing=Math.abs(span(j)/unit-duration);
    const middle=Math.abs((j[1]-j[0])/unit-(a[1]-a[0]));
    // Prefer a stable attack to a single lucky peak or an excessively
    // delayed note. Timing and phase are compared independently.
    const extra=Math.max(0,(j[2]-start)/unit-a[2]);
    let score=.29*corr(3,motion.fixed!.frames.bFrame)
      -.19*Math.min(2,timing/Math.max(1,.25*duration))
      -.06*Math.min(2,middle/Math.max(1,.25*duration))-.012*extra;
    for(const [i,t] of [.01,.05,.1].entries()){
      const early=crossing(t*.96),late=crossing(t*1.04);
      score+=[.13,.30,.34][i]*(.6*corr(i,j[i])+.2*corr(i,early)+.2*corr(i,late));
    }
    if(approach)score-=.12*quietCost(approach,quietApproach(played,peak,j[0],j[2],gain));
    return score;
  };
  return {measure,initial:measure(),startMs:Math.max(0,b[0]-start/unit)};
}

export const riseKeys=['sampleRise','samplePress','sampleShoulder','sampleOpen','sampleGrip','sampleKnee','sampleSettle','sampleSettleWidth','sampleLeak'];
export function risePlans(pairs:Pair[],fields:MatchField[],signal:AbortSignal,settings:Colour={}):Colour[]{
  signal.throwIfAborted();
  const open=new Map(fields.map(f=>[f.id.slice(8),f]));
  if(!open.has('sampleRise')||settings.sampleGrip||settings.sampleRise||open.get('sampleRise')!.value)return [];
  const gaps=pairs.flatMap(p=>riseGap(p.motion)??[]);
  if(!gaps.length||mean(gaps.map(g=>g.duration-g.current))<.8)return [];
  const jobs=pairs.flatMap(p=>meter(p)??[]);
  if(!jobs.length||jobs.length!==pairs.length)return [];
  const origin=mean(jobs.map(j=>j.startMs)),duration=mean(gaps.map(g=>g.duration));
  const candidates:{delta:Colour;press:number;rise:number;level:number;gain:number}[]=[];
  const seen=new Set<string>();
  for(const fraction of [-.6,-.25,0,.15,.3,.4,.5,.55,.65,.85]){
    signal.throwIfAborted();
    for(const stretch of [.9,1.15,1.45,1.8,2.1])for(const level of [10,14,18,23,30,42,60]){
      const proposal=[duration*stretch,origin+fraction*duration,level,Math.min(4,Math.max(1,.35*duration))];
      const delta:Colour={},s:Colour={...settings};
      for(const [i,k] of riseKeys.slice(0,4).entries()){
        const f=open.get(k);
        if(!f)continue;
        s[k]=adjustField(f,f.value,(proposal[i]-f.value)/(f.max-f.min));
        if(s[k]!==f.value)delta[k]=s[k]-f.value;
      }
      const signature=JSON.stringify(delta);
      if(seen.has(signature))continue;
      seen.add(signature);
      const gain=mean(jobs.map(j=>j.measure(s)-j.initial));
      if(gain>.04)candidates.push({delta,press:s.samplePress??0,rise:s.sampleRise,level:s.sampleShoulder??20,gain});
    }
  }
  candidates.sort((a,b)=>b.gain-a.gain);
  const first=candidates[0];
  if(!first)return [];
  const other=candidates.find(c=>Math.abs(c.press-first.press)>.6||Math.abs(c.level-first.level)>5||Math.abs(c.rise-first.rise)>2);
  return other?[first.delta,other.delta]:[first.delta];
}
