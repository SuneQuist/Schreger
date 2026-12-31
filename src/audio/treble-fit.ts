import { adjustField, type MatchField } from './match-fields';
import { describeSpectrum } from './match-spectrum';
import type { Clip, Colour } from './reference';
import { spectrumFrames } from './spectrum';

type Pair={target:Clip;played:Clip;key:number;delay:number};

// Power response of ContourVoice's slope-one high shelf. At the cutoff
// the response is half the gain in dB. A shelf already present in the
// render must be divided out, especially when both shelves move together.
function response(rate:number,hz:number,cutoff:number,current:number,stage:number,steps:number[]){
  const x=(Math.tan(Math.PI*hz/rate)/Math.tan(Math.PI*Math.min(.42,cutoff/rate)))**4;
  const gain=(db:number)=>{
    const a=10**(Math.max(-24,Math.min(24,db))/20);
    return a*(a*x+1)/(a+x);
  };
  const base=gain(current);
  return steps.map(step=>gain(current+step*stage)/base);
}

function reading(c:Clip){
  const window={start:0,end:c.left.length/c.rate};
  const p=describeSpectrum(c,[window]).features[0];
  return {power:p.power,hz:p.centroidHz,high:p.shares.slice(4).reduce((a,b)=>a+b,0)};
}

function preview({target,played,delay}:Pair,current:Colour,ring:number[],air:number[]){
  const {left,right,rate}=played;
  if(rate!==target.rate||rate<12000||Math.min(left.length,target.left.length)<rate*.04)return;
  const goal=reading(target),now=reading(played);
  if(!(goal.power>1e-12&&now.power>1e-12))return;
  // Follow the same envelope as the actual voice. Keep the two channels'
  // powers separate in the FFT. Group nearby frequencies and similar
  // stages so the grid size is bounded even for long sustained notes.
  const cells=new Map<number,{power:number;moment:number;high:number;late:number;front:number}>();
  const hop=Math.floor(rate*.02/4);
  const step=rate/2**Math.ceil(Math.log2(hop*4));
  const top=Math.min(rate/2,20000)/step;
  spectrumFrames(left,right,rate,(power,centre)=>{
    const ms=Math.max(0,centre-1000*delay/rate);
    const late=(1-Math.exp(-((ms/(current.transition??29))**2)))*Math.exp(-ms/(current.slow??480));
    const front=(current.strike??0)*Math.exp(-ms/(current.fast??22));
    const group=Math.round(24*late)*256;
    for(let i=1;i<power.length&&i-.5<top;i++){
      const lo=Math.max(i-.5,20/step),hi=Math.min(i+.5,top);
      const p=power[i]*(hi-lo);
      if(!(p>0))continue;
      const hz=i*step,id=group+Math.round(hz/125);
      let c=cells.get(id);
      if(!c)cells.set(id,c={power:0,moment:0,high:0,late:0,front:0});
      c.power+=p;c.moment+=p*hz;c.late+=p*late;c.front+=p*front;
      c.high+=power[i]*Math.max(0,hi-Math.max(lo,1000/step));
    }
  },20);
  let total=0,moment=0,high=0;
  const bins=Array.from(cells.values(),c=>{
    total+=c.power;moment+=c.moment;high+=c.high;
    const hz=c.moment/c.power,stage=c.late/c.power;
    return {...c,
      lower:response(rate,hz,2150,(current.ring??0)*stage+c.front/c.power,stage,ring),
      upper:response(rate,hz,4500,(current.air??0)*stage,stage,air)};
  });
  if(!total)return;
  return (i:number,j:number)=>{
    let sum=0,first=0,above=0;
    for(const c of bins){
      const gain=c.lower[i]*c.upper[j];
      sum+=c.power*gain;first+=c.moment*gain;above+=c.high*gain;
    }
    // Only the *change* uses short windows. Keep the full-resolution
    // stereo meter as the anchor to avoid bias near the 1 kHz boundary.
    const hz=now.hz-goal.hz+(first/sum-moment/total);
    const share=now.high-goal.high+(above/sum-high/total);
    return Math.hypot(hz/Math.max(20,.015*goal.hz),share/.005);
  };
}

// A single, shared, additive proposal. The caller must render the actual
// instrument and apply the normal Deep and waveform checks before saving.
export function trebleFit(pairs:Pair[],fields:MatchField[],signal:AbortSignal,settings:Colour={}):Colour{
  signal.throwIfAborted();
  const open=new Map(fields.map(f=>[f.id,f]));
  const steps=(id:string,radius:number)=>{
    const f=open.get('contour.'+id);
    const deltas=new Set([0]);
    if(f)for(let k=-radius;k<=radius;k++){
      if(k)deltas.add(adjustField(f,f.value,k/(f.max-f.min))-f.value);
    }
    return [...deltas];
  };
  const ring=steps('ring',6),air=steps('air',9);
  if(ring.length===1&&air.length===1)return {};
  // Include locked controls in the model without ever proposing edits to them.
  const current:Colour={...settings};
  for(const key of ['ring','air','strike','fast','slow','transition']){
    const f=open.get('contour.'+key);
    if(f)current[key]=f.value;
  }
  const jobs=pairs.flatMap(pair=>{
    signal.throwIfAborted();
    return preview(pair,current,ring,air)??[];
  });
  if(!jobs.length)return {};
  const loss=(i:number,j:number)=>jobs.reduce((sum,cost)=>sum+cost(i,j),0)/jobs.length;
  const initial=loss(0,0);
  if(initial<.5)return {};
  let best=initial,move:Colour={};
  for(const [i,r] of ring.entries()){
    signal.throwIfAborted();
    for(const [j,a] of air.entries()){
      // Prefer smaller edits for nearly indistinguishable predictions.
      const cost=loss(i,j)+.003*(r*r+a*a);
      if(cost>=best)continue;
      best=cost;move={};
      if(r)move.ring=r;
      if(a)move.air=a;
    }
  }
  return best+.15<initial?move:{};
}
