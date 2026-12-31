import type { MatchField } from './match-fields';
import type { Clip, Colour } from './reference';
import { spectrumFrames } from './spectrum';
import { sustainFit } from './sustain-fit';
import { trebleReading } from './treble-decay';

type Pair={target:Clip;played:Clip;key:number;delay:number};

// Measure a pair of well separated maxima. Integrating a neighbourhood
// on the same FFT grid makes a small tuning change a poor reason to EQ.
function profile(x:Clip,n:number){
  const left=x.left.subarray(0,n),right=x.right.subarray(0,n);
  let side=0,total=0;
  for(let i=0;i<n;i++){
    side+=(left[i]-right[i])**2;
    total+=left[i]**2+right[i]**2;
  }
  if(!(total>n*1e-10))return;
  const {power,step}=spectrumFrames(left,right,x.rate,undefined,240);
  const energy=power.reduce((a,b)=>a+b,0);
  if(!(energy>0&&Number.isFinite(energy)))return;
  let peak=Math.ceil(2000/step);
  for(let i=peak+1;i*step<=5000;i++)if(power[i]>power[peak])peak=i;
  const local=(i:number)=>{
    const radius=Math.max(2,Math.round(i/50));
    let sum=0;
    for(let k=i-radius;k<=i+radius;k++)sum+=power[k];
    return sum/energy;
  };
  return {peak,step,local,width:Math.sqrt(side/(2*total))};
}
function maxima(a:Clip,b:Clip){
  const n=Math.min(a.left.length,b.left.length);
  if(a.rate!==b.rate||!(a.rate>=30000)||n<.15*a.rate||
     a.left.length!==a.right.length||b.left.length!==b.right.length)return;
  const goal=profile(a,n),now=profile(b,n);
  if(!goal||!now)return;
  const i=goal.peak,j=now.peak;
  if(Math.abs(i-j)<.07*Math.max(i,j)||goal.local(i)<.0002||now.local(j)<.0002)return;
  const gap=(k:number)=>10*Math.log10((goal.local(k)+1e-9)/(now.local(k)+1e-9));
  if(gap(i)<2||gap(j)>-2)return;
  return {goal,now,n,i,j,gap};
}

// Only propose existing, editable per-voice controls. The partial fit uses
// signed residuals after contact. The two static bells follow played pitch.
export function bodyFit(pair:Pair,fields:MatchField[],signal:AbortSignal,settings:Colour={}):Colour{
  signal.throwIfAborted();
  const peaks=maxima(pair.target,pair.played);
  if(!peaks)return {};
  const {i,j,goal,gap}=peaks;
  const root=440*2**((pair.key-69)/12);
  const field=(id:string)=>fields.find(f=>f.id==='contour.'+id);
  const delta:Colour={};
  for(const [name,index] of [['ridge',i],['peak',j]] as const){
    const freq=name+'Ratio',gain=name+'Gain',f=field(freq),g=field(gain);
    const ratio=index*goal.step/root;
    if(!f||!g||g.value||settings[freq]!=null||settings[gain]!=null||!(ratio>=f.min&&ratio<=f.max))return {};
    delta[freq]=ratio-f.value;
    delta[gain]=name==='ridge'?Math.min(5,.85*gap(i)):Math.max(-4.5,.5*gap(j));
  }
  const motion=sustainFit([pair],fields,signal,settings,true);
  if(!Object.keys(motion).length)return {};
  for(const key in motion)delta[key]=.55*motion[key];
  const sample=field('sampleAttack');
  if(sample&&!sample.value&&!settings.sampleAttack)delta.sampleAttack=Math.max(-.7,.05*gap(j));
  return delta;
}

// Re-evaluate the exact parent bands, even when a different peak wins.
// Bound stereo deviation and treble decay as well as native Deep scores.
export function safeBody(target:Clip,before:Clip,after:Clip){
  const peaks=maxima(target,before);
  if(!peaks||after.rate!==before.rate||after.left.length!==before.left.length||
    after.left.length!==after.right.length)return false;
  const {goal,now,n,i,j,gap}=peaks;
  const end=profile(after,n),ref=trebleReading(target),a=trebleReading(before),b=trebleReading(after);
  if(!end||!ref||!a||!b||b.peak>=.995)return false;
  const loss=(k:number)=>10*Math.log10((goal.local(k)+1e-9)/(end.local(k)+1e-9));
  const decay=(x:number[])=>x[2]-x[0];
  return Math.hypot(loss(i),loss(j))<Math.hypot(gap(i),gap(j))&&
    Math.abs(goal.width-end.width)<=Math.abs(goal.width-now.width)+.005&&
    Math.abs(decay(ref.db)-decay(b.db))<=Math.abs(decay(ref.db)-decay(a.db))+.5;
}
