import { contactRatios, contourKnobs } from '../core/contour';
import { ContactReturn } from './contact-return';
import type { MotionReport } from './attack-motion';
import type { Clip, Colour } from './reference';
import { contactMoves, contactSteps, contactVector, type Direction } from './strike-search';

const knobs=new Map(contourKnobs.map(k=>[k.key,k]));
const isReturn=(id:string)=>/^(touch|free)Return\d+$/.test(id);

// Estimate only the *change* in return from this parent. Applying the new
// setting straight to an already processed mix would double the old taps.
// The actual renderer places returns on each voice before downstream DSP.
function estimate(take:Clip,start:number,hz:number,values:Colour,change:Colour):Clip {
  const next={...values};
  for(const [id,d] of Object.entries(change))if(isReturn(id))next[id]=(values[id]??0)+d;
  const channel=(input:Float32Array)=>{
    const a=ContactReturn.create(take.rate,hz,values);
    const b=ContactReturn.create(take.rate,hz,next);
    const out=input.slice();
    const end=Math.min(out.length,start+Math.ceil(.0115*take.rate));
    for(let i=start;i<end;i++){
      const x=input[i];
      out[i]+=(b?.process(x,i-start)??x)-(a?.process(x,i-start)??x);
    }
    return out;
  };
  return {rate:take.rate,left:channel(take.left),right:channel(take.right)};
}

// Off-line shortlist only. Anchor, pulse measurements and stereo estimates
// must all refer to the same parent. The caller rerenders each proposed
// change and remeasures the strike before accepting it.
export function jointReturns(ref:Clip,take:Clip,r:MotionReport,key:number,values:Colour,
  open:Set<string>,weights:{energyTiming:number;contactWave:number},directions:Direction[]):Colour[]{
  const a=r.a.strike,b=r.b.strike;
  if(!a||!b||a.fallback||b.fallback||Math.min(a.confidence,b.confidence)<.35||
    !r.fixed||r.b.quietMs===null||take.rate!==ref.rate||!Number.isFinite(key)||
    key<0||key>127||!(weights.energyTiming||weights.contactWave))return [];
  const hz=440*2**((key-69)/12);
  const start=Math.round(r.b.quietMs*take.rate/1000);
  if(start<0||start>b.frame||b.frame+Math.round(.04*take.rate)>take.left.length)return [];
  const ids=Array.from(open).filter(id=>knobs.has(id)&&isReturn(id)&&
    contactRatios[Number(id.at(-1))]/hz<(id.startsWith('touch') ? .006 : .0115));
  if(!ids.length)return [];
  const anchor=contactVector(ref,take,r,r,weights);
  if(!anchor)return [];
  const measure=(change:Colour)=>contactVector(ref,estimate(take,start,hz,values,change),r,r,weights);
  const returns:Direction[]=[];
  for(const id of ids){
    const value=values[id]??0;
    const delta=value+10<=knobs.get(id)!.max?10:-10;
    const vector=measure({[id]:delta});
    if(vector&&vector.length===anchor.length)returns.push({id,delta,vector});
  }
  if(!returns.length)return [];
  const pulses=directions.filter(d=>open.has(d.id)&&knobs.has(d.id)&&Object.hasOwn(contactSteps,d.id)&&
    Number.isFinite(d.delta)&&d.delta!==0&&d.vector.length===anchor.length&&d.vector.every(Number.isFinite));
  // The two stereo waveform residuals precede the 40 ms band shares.
  const waveEnd=4*r.fixed.frames.count;
  const cost=(v:number[])=>v.reduce((sum,x,i)=>sum+x*x*(i<waveEnd?1:3),0);
  const initial=cost(anchor);
  const candidates=new Map<string,{move:Colour;loss:number}>();
  const screen=(plan:Colour,scale:number)=>{
    const move:Colour={};
    for(const [id,x] of Object.entries(plan)){
      const k=knobs.get(id)!;
      const v=values[id]??k.initial;
      const to=Math.min(k.max,Math.max(k.min,Math.round((v+scale*x)/k.step)*k.step));
      const delta=Number((to-v).toFixed(6));
      if(delta)move[id]=delta;
    }
    const token=JSON.stringify(move);
    if(!Object.keys(move).some(isReturn)||candidates.has(token))return;
    const predicted=measure(move);
    if(!predicted||predicted.length!==anchor.length)return;
    for(const {id,delta,vector} of pulses){
      if(!move[id])continue;
      for(let i=0;i<anchor.length;i++)predicted[i]+=(vector[i]-anchor[i])*move[id]/delta;
    }
    const loss=cost(predicted);
    if(loss<initial)candidates.set(token,{move,loss});
  };
  // Stronger timing pressure protects against direct gain masking an
  // over-strong second accent. Also test delayed paths with direct held.
  for(const mode of ['joint','timing','delayed','returns']){
    const taps=mode==='delayed'?returns.filter(d=>!d.id.endsWith('0')):returns;
    if(!taps.length)continue;
    const basis=mode==='returns'?taps:[...taps,...pulses];
    const weight=(v:number[])=>mode==='timing'?v.map((x,i)=>i<waveEnd?x:x*3):v;
    for(const plan of contactMoves(weight(anchor),basis.map(d=>({...d,vector:weight(d.vector)})))){
      screen(plan,1);
      screen(plan,.55);
    }
  }
  // Reserve a comparison for unchanged direct taps and one for unchanged
  // pulse settings. Only send improvements to the native render queue.
  const ranked=[...candidates.values()].sort((x,y)=>x.loss-y.loss).map(p=>p.move);
  const shortlist=new Set(ranked.slice(0,1));
  const include=(predicate:(move:Colour)=>boolean)=>{
    const choice=ranked.find(predicate);
    if(choice)shortlist.add(choice);
  };
  include(move=>pulses.some(d=>move[d.id]));
  include(move=>!move.touchReturn0&&!move.freeReturn0);
  include(move=>Object.keys(move).every(isReturn));
  for(const move of ranked)shortlist.add(move);
  return [...shortlist].slice(0,10);
}
