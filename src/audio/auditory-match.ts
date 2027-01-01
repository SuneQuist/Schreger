import { frameMeter } from './spectrum';
import type { Clip } from './reference';
import type { Family } from '../core/families';

// Supplement the existing physical measurements with a bounded difference
// on an auditory frequency scale. No learned weights or listening-test claims.
const meters=new Map<number,ReturnType<typeof frameMeter>>();
const erb=(hz:number)=>21.4*Math.log10(1+.00437*hz);
const clamp=(x:number)=>Math.min(1,Math.max(0,x));
type Frame={level:number;bands:number[]};
type Interval={at:number;count:number;attack:boolean};
function frame(clip:Clip,{at,count}:Interval,limit:number):Frame {
  const size=2**Math.ceil(Math.log2(count));
  if(!meters.has(size))meters.set(size,frameMeter(size));
  const spectrum=meters.get(size)!(clip.left,clip.right,at,count);
  const bands=Array<number>(Math.ceil(erb(limit))+1).fill(0);
  let power=0;
  for(let i=1;i<spectrum.length;i++){
    const hz=i*clip.rate/size;
    if(hz>limit)break;
    // Triangles on the ERB-rate scale. Suppress subsonic bins and soften
    // extreme highs without discarding the pick and breath bands.
    const value=spectrum[i]*Math.min(1,hz/60,9000/hz);
    const pos=erb(hz),k=Math.floor(pos);
    bands[k]+=value*(1-pos+k);
    if(k+1<bands.length)bands[k+1]+=value*(pos-k);
    power+=value;
  }
  // Suppress energy well below a neighbouring peak, then compress. The
  // neighbourhood and relative floor are heuristics, not an absolute SPL.
  const amplitudes=bands.map((v,i)=>{
    const nearby=(bands[i-1]??0)+(bands[i+1]??0);
    return Math.max(0,(v-.008*nearby)/(power||1)-1e-6)**.36;
  });
  const norm=Math.hypot(...amplitudes)||1;
  return {level:10*Math.log10(Math.max(1e-14,power/(count*size))),bands:amplitudes.map(v=>v/norm)};
}
function distance(a:Frame,b:Frame) {
  return Math.sqrt(.5*a.bands.reduce((s,v,i)=>s+(v-b.bands[i])**2,0));
}
export function auditoryMeter(target:Clip,family:Family,start=0,end=target.left.length/target.rate){
  const limit=Math.min(16000,target.bandLimit??target.rate/2,target.rate/2);
  const frames:Interval[]=[];
  for(const [ms,length] of [[0,12],[8,16],[18,24],[35,45],[65,75],[110,105],[190,140]]){
    const at=Math.round((start+.001*ms)*target.rate),count=Math.round(.001*length*target.rate);
    if(at<0||at+count>Math.min(end*target.rate,target.left.length))continue;
    frames.push({at,count,attack:ms<35});
  }
  if(frames.length<3)return;
  const read=(clip:Clip)=>frames.map(f=>frame(clip,f,limit));
  const a=read(target),peak=Math.max(...a.map(v=>v.level));
  if(peak< -95)return;
  const sustained=['bowed','flute','brass','reed','voice','freeReed'].includes(family);
  const weight=frames.map((f,i)=>clamp((a[i].level-peak+54)/32)*(f.attack?(sustained?.6:1.2):1));
  const sum=weight.reduce((s,v)=>s+v,0);
  return (candidate:Clip)=>{
    if(candidate.rate!==target.rate)return 1;
    const b=read(candidate),top=Math.max(...b.map(v=>v.level));
    if(top< -95)return 1;
    let error=0;
    for(let i=0;i<frames.length;i++){
      const tone=distance(a[i],b[i]);
      const shape=clamp(Math.abs((a[i].level-peak)-(b[i].level-top))/24);
      const change=i?Math.abs(distance(a[i],a[i-1])-distance(b[i],b[i-1])):tone;
      error+=weight[i]*(.62*tone+.23*shape+.15*change);
    }
    return clamp(error/sum);
  };
}
