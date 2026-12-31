import { bandPower } from './inspection-analysis';
import { adjustField,type MatchField } from './match-fields';
import type { Clip,Colour } from './reference';
import { spectrumFrames } from './spectrum';
import { StrikeTreble,strikeBands } from './strike-treble';

type Pair={target:Clip;played:Clip;delay:number};
const stages=['Early','Body','Late'];
const mean=(a:number[])=>a.reduce((x,y)=>x+y,0)/a.length;
const clamp=(x:number,limit:number)=>Math.max(-limit,Math.min(x,limit));

// Stereo power relative to the whole note. Do not compare absolute playback
// levels or start either clock on a sample from the other recording.
export function trebleReading({rate,left,right}:Clip){
  if(rate<30000||left.length!==right.length)return;
  let peak=0,sum=0;
  for(let i=0;i<left.length;i++){
    peak=Math.max(peak,Math.abs(left[i]),Math.abs(right[i]));
    sum+=left[i]**2+right[i]**2;
  }
  const rms=sum/(2*left.length);
  if(!(rms>1e-10&&Number.isFinite(rms)))return;
  const onset=left.findIndex((v,i)=>Math.max(Math.abs(v),Math.abs(right[i]))>=peak*.01);
  if(left.length-onset<.15*rate)return;
  const db:number[]=[],air:number[]=[];
  for(const [a,b] of [[0,40],[40,80],[80,180]]){
    const start=onset+Math.round(rate*a/1000),end=onset+Math.round(rate*b/1000);
    const {power,step}=spectrumFrames(left.subarray(start,end),right.subarray(start,end),rate);
    const level=(lo:number)=>-20+10*Math.log10(Math.max(1e-12,bandPower(power,step,lo,20000)/rms));
    db.push(level(5000));air.push(level(10500));
  }
  return {db,air,peak};
}

function preview(p:Pair,s:Colour){
  const {rate}=p.played,delay=Math.max(0,Math.round(p.delay));
  const process=(source:Float32Array)=>{
    const y=source.slice(),voice=StrikeTreble.create(rate,s);
    if(voice)for(let i=delay;i<Math.min(y.length,delay+rate*.32);i++)y[i]=voice.process(y[i],i-delay);
    return y;
  };
  return trebleReading({rate,left:process(p.played.left),right:process(p.played.right)});
}

// Predict a single bounded move. The native audition remains authoritative
// because filters inside each voice precede the mix and its dynamics.
export function trebleDecayFit(pairs:Pair[],fields:MatchField[],signal:AbortSignal,settings:Colour={}):Colour{
  signal.throwIfAborted();
  const open=new Map(fields.map(f=>[f.id,f])),s={...settings};
  for(const f of fields)if(f.id.startsWith('contour.'))s[f.id.slice(8)]=f.value;
  // Switching timing would reinterpret existing manual or locked curves.
  if(!pairs.length||!open.has('contour.trebleQuick')||s.trebleQuick||
    strikeBands.some(b=>stages.some(k=>s[b.id+k])))return {};
  const jobs=pairs.map(p=>{
    const now=trebleReading(p.played);
    return {p,goal:trebleReading(p.target),now,original:now};
  });
  if(jobs.some(({goal,now})=>!goal||!now||now.peak>=.999||
    Math.min(...goal.db,...now.db)<-66))return {};
  const gap=(i:number)=>mean(jobs.map(j=>j.goal!.db[i]-j.now!.db[i]));
  const residual=stages.map((_,i)=>gap(i));
  // A constant shelf or minor drift belongs to the ordinary balance fit.
  if(Math.max(...residual)-Math.min(...residual)<2.5)return {};
  const move:Colour={trebleQuick:1};
  const set=(id:string,x:number)=>{
    const f=open.get('contour.'+id);
    if(f)move[id]=adjustField(f,0,x/(f.max-f.min));
  };
  for(const [i,k] of stages.entries()){
    const air=mean(jobs.map(j=>Math.min(j.goal!.air[i],j.now!.air[i])<-72?0:j.goal!.air[i]-j.now!.air[i]));
    // Separate the upper octave from the stronger lower edge. The initial
    // contact is protected, leaving less of the first window adjustable.
    set('airBand'+k,clamp(air*(i?1.25:.5),i?8:2));
    set('brilliance'+k,residual[i]*(i?1:2));
    if(i)set('sheen'+k,residual[i]*.65);
  }
  for(let pass=0;pass<5;pass++){
    signal.throwIfAborted();
    for(const j of jobs){
      const next=preview(j.p,{...s,...move});
      if(!next||next.peak>Math.max(.98,j.now!.peak))return {};
      // Some measured energy is downstream of this voice. Leave a
      // small dry contribution in the prediction for a large boost.
      next.db=next.db.map((v,i)=>v-.067*Math.max(0,v-j.original!.db[i]));
      j.now=next;
    }
    const error=stages.map((_,i)=>gap(i));
    if(pass===4||error.every(e=>Math.abs(e)<.08))break;
    for(const [i,k] of stages.entries()){
      const delta=clamp(error[i],3);
      set('brilliance'+k,(move['brilliance'+k]??0)+delta*(i ? .86 : 1.75));
      if(i)set('sheen'+k,(move['sheen'+k]??0)+delta*.73);
    }
  }
  if(Math.hypot(gap(0),gap(1),gap(2))>=.88*Math.hypot(...residual))return {};
  return move;
}

export function improvesDecay(target:Clip,before:Clip,after:Clip){
  const goal=trebleReading(target),a=trebleReading(before),b=trebleReading(after);
  if(!goal||!a||!b||b.peak>=.999)return false;
  const loss=(v:number[])=>Math.hypot(...v.map((d,i)=>d-goal.db[i]));
  return loss(b.db)<loss(a.db);
}
