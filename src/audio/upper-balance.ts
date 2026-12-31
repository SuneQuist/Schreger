import { wholeSpectrum } from './match-spectrum';
import { StrikeTreble } from './strike-treble';
import type { Clip, Colour } from './reference';
import type { MatchField } from './match-fields';
import { frameMeter } from './spectrum';
import { BridgeVoice } from './bridge-voice';
import { RingVoice } from './ring-voice';
import { trebleReading } from './treble-decay';

type Pair={target:Clip;played:Clip;key:number;delay:number};
type Region={hz:number;db:number;weight:number;stage:number};
const edges=[0,40,80,140,220];
const clamp=(v:number,lo:number,hi:number)=>Math.min(hi,Math.max(lo,v));

// Keep both stereo channels. Use a common frequency grid and a fixed clock,
// independent of which peak (or 1% threshold crossing) wins in each take.
function frames(x:Clip,n:number) {
  const {rate,left,right}=x;
  if(left.length!==right.length||rate<30000||n<.175*rate||left.length<n)return;
  const size=2**Math.ceil(Math.log2(rate*.1)),step=rate/size;
  const fft=frameMeter(size);
  const out=[];
  for(let stage=0;stage<4;stage++){
    const start=Math.round(edges[stage]*rate/1000);
    const length=Math.min(n,Math.round(edges[stage+1]*rate/1000))-start;
    const power=fft(left,right,start,length);
    const total=power.reduce((a,b)=>a+b,0);
    if(!(total>1e-10*size*length&&Number.isFinite(total)))return;
    const local=(hz:number)=>{
      let sum=0;
      for(let k=Math.ceil((hz-65)/step);k*step<=hz+65;k++)sum+=power[k];
      return sum/total;
    };
    const peaks:number[]=[];
    for(let i=Math.ceil(2000/step);i*step<=5000;i++)
      if(power[i]>power[i-1]&&power[i]>=power[i+1])peaks.push(i);
    const best:number[]=[];
    for(const i of peaks.sort((a,b)=>power[b]-power[a])){
      if(best.every(hz=>Math.abs(hz-i*step)>145))best.push(i*step);
      if(best.length===4)break;
    }
    let band=0;
    for(let k=Math.ceil(2000/step);k*step<=5000;k++)band+=power[k]/total;
    const strength=(hz:number)=>{
      const p=local(hz);
      // A diffuse band, a tie and a vanishing partial are weak evidence.
      const competitor=best.find(f=>Math.abs(f-hz)>145);
      const dominance=p/(p+(competitor?local(competitor):0)+1e-10);
      return clamp((p/(band+1e-10)-.06)*4,0,1)*dominance*clamp(p/.0005,0,1);
    };
    // Keep the actual local line even when a nearby, unrelated winner
    // excluded it from the four separated peaks.
    const carrier=(hz:number)=>{
      const i=peaks.find(k=>Math.abs(k*step-hz)<65);
      if(i==null||power[i]<.12*power[peaks[0]]||local(i*step)<.001)return;
      return i*step;
    };
    // An emerging partial can be well below the four strongest peaks.
    // Require a resolved lobe in the existing voice, rejecting both a
    // noise floor and leakage from an adjacent dominant line.
    const weaker=(hz:number)=>{
      const i=peaks.find(k=>Math.abs(k*step-hz)<65);
      if(i==null||local(i*step)<.00004)return;
      const d=Math.round(42/step);
      if(power[i]<2*Math.max(power[i-d],power[i+d]))return;
      return i*step;
    };
    out.push({best,local,strength,carrier,weaker});
  }
  return out;
}

// Freeze the union of the parent's and reference's regions. A change of
// winner must never make the preceding surplus disappear from the score.
function comparison(target:Clip,played:Clip){
  if(target.rate!==played.rate)return;
  const n=Math.min(target.left.length,played.left.length);
  const a=frames(target,n),b=frames(played,n);
  if(!a||!b)return;
  const db=(x:number)=>10*Math.log10(x+1e-6);
  const rows:Region[]=[];
  for(const [stage,g] of a.entries()){
    const p=b[stage];
    for(const hz of [...g.best,...p.best]){
      if(rows.some(r=>r.stage===stage&&Math.abs(r.hz-hz)<85))continue;
      const weight=Math.max(g.strength(hz),p.strength(hz));
      if(weight>.04)rows.push({hz,weight,stage,db:db(g.local(hz))-db(p.local(hz))});
    }
  }
  const mass=rows.reduce((v,r)=>v+r.weight,0);
  if(mass<.5)return;
  const error=(x:Clip)=>{
    const test=x===played?b:frames(x,n);
    if(!test||x.rate!==target.rate)return Infinity;
    return rows.reduce((v,{stage,hz,weight})=>v+weight*Math.abs(
      db(a[stage].local(hz))-db(test[stage].local(hz))),0)/mass;
  };
  // Only reinforce a line if it survives across two windows of this
  // preset and the target assigns it a clear lead in the sustain.
  const sustained=(hz:number)=>{
    for(let i=2;i<a.length;i++){
      const g=a[i],p=b[i],line=p.carrier(hz);
      if(!line||Math.abs(g.best[0]-hz)>65||g.strength(hz)<.45)continue;
      if(!b.some((other,j)=>j>0&&j!==i&&Math.abs((other.carrier(hz)??0)-line)<40))continue;
      const residual=db(g.local(hz))-db(p.local(hz));
      if(residual>=2)return {line,residual};
    }
  };
  // The target may hand off the lead to another resonance. Fit only
  // where that lead persists into the tail and the candidate already
  // carries the second line in consecutive, non-overlapping windows.
  const handover=(first:number)=>{
    const hz=a[3].best[0];
    if(!hz||Math.abs(hz-first)<Math.max(170,first/8)||Math.abs(a[2].best[0]-first)>65||
      a[3].local(hz)<.001||a[2].local(hz)<.0003)return;
    const early=b[2].weaker(hz),late=b[3].weaker(hz);
    if(!early||!late||Math.abs(early-late)>24)return;
    const gap=(i:number)=>db(a[i].local(hz))-db(b[i].local(hz));
    const residual=gap(3);
    if(gap(2)<2||residual<4||b[3].local(first)<2*b[3].local(late))return;
    return {line:late,residual};
  };
  return {rows,error,initial:error(played),sustained,handover};
}

function preview({played,delay}:Pair,root:number,controls:Colour) {
  const {rate}=played;
  const process=(source:Float32Array)=>{
    const y=source.slice(),ring=RingVoice.create(rate,root,controls),gap=BridgeVoice.create(rate,root,controls);
    const high=StrikeTreble.create(rate,{...controls,trebleQuick:1});
    const start=Math.max(0,Math.round(delay));
    for(let i=start;i<Math.min(y.length,.22*rate);i++){
      if(ring)y[i]=ring.process(y[i],i-start);
      if(gap)y[i]=gap.process(y[i],i-start);
      if(high)y[i]=high.process(y[i],i-start);
    }
    return y;
  };
  return {rate,left:process(played.left),right:process(played.right)};
}

// Fit after the lower partials and static bells have been auditioned.
// The ring emerges first, the bridge notch later. Both follow played pitch.
// No translated audio, future samples, stored spectrum or new voice state.
export function upperBalance(pair:Pair,fields:MatchField[],signal:AbortSignal,settings:Colour={}):Colour{
  signal.throwIfAborted();
  const view=comparison(pair.target,pair.played);
  if(!view||view.initial<1)return {};
  const root=440*2**((pair.key-69)/12);
  const field=(k:string)=>fields.find(f=>f.id==='contour.'+k);
  function group(sign:number,names:string[]){
    if(names.some(k=>!field(k)||settings[k]!=null)||field(names[0])!.value)return;
    const f=field(names[1])!;
    let best=0,centre=0,amount=0;
    for(const r of view!.rows){
      if(r.stage===0||r.hz/root<f.min||r.hz/root>f.max)continue;
      const near=view!.rows.filter(q=>q.stage>0&&Math.abs(q.hz-r.hz)<(sign>0?r.hz/24:90));
      if(new Set(near.filter(q=>sign*q.db>1.5).map(q=>q.stage)).size<2)continue;
      let sum=0,mass=0;
      for(const q of near){
        const w=q.weight*(q.stage===1&&sign<0?.35:1);
        sum+=w*clamp(sign*q.db,-10,10);
        mass+=w;
      }
      if(sum>best&&mass>.2&&sum>2*mass){best=sum;centre=r.hz;amount=sum/mass;}
    }
    if(!best)return;
    const values:Colour={[names[0]]:sign*Math.min(sign===1?4:6,.6*amount),[names[1]]:centre/root};
    if(sign<0)values.gapWidth=clamp(145/root,.3,2.4);
    return values;
  }
  const ring=group(1,['ringFocus','ringRatio']),gap=group(-1,['gapDepth','gapRatio','gapWidth']);
  const plans=[ring,gap,ring&&gap?{...ring,...gap}:undefined];
  let goal=view.initial,choice:Colour={};
  for(const plan of plans){
    signal.throwIfAborted();
    if(!plan)continue;
    const error=view.error(preview(pair,root,plan));
    // Keep the simpler plan on a near-tie.
    if(error<goal-.12){choice=plan;goal=error;}
  }
  const delta:Colour={};
  for(const k in choice)delta[k]=choice[k]-field(k)!.value;
  // The notch can take energy out of an already well-balanced voice.
  // Estimate a small compensating move on the existing short treble curve.
  // Restrict it to the body, away from contact and the release.
  if(choice.gapDepth&&field('trebleQuick')?.value===1&&settings.trebleQuick==null){
    const ref=wholeSpectrum(pair.target);
    const share=(s:typeof ref)=>s.shares.slice(4).reduce((a,b)=>a+b,0);
    const distance=(s:typeof ref)=>Math.abs(Math.log((s.centroidHz+50)/(ref.centroidHz+50)))+
      3*Math.abs(share(s)-share(ref));
    const first=preview(pair,root,choice);
    let loss=distance(wholeSpectrum(first));
    const initialError=view.error(first);
    let selected:string|undefined,value=0;
    for(const id of ['sheenBody','airBandBody','presenceBody']){
      const f=field(id);
      if(!f||settings[id]!=null)continue;
      for(const db of [.6,1.2,1.8]){
        signal.throwIfAborted();
        if(f.value+db>f.max)continue;
        const test=preview(pair,root,{...choice,[id]:db});
        const next=distance(wholeSpectrum(test));
        if(next+.001<loss&&view.error(test)<initialError+.12){
          loss=next;selected=id;value=db;
        }
      }
    }
    if(selected)delta[selected]=value;
  }
  // Once a late notch and a sustained ridge are both supported, try the
  // measured carrier instead of boosting the empty space between partials.
  // Compare the same set of competing regions before spending a render.
  if(choice.ringFocus&&choice.gapDepth&&field('trebleQuick')?.value===1){
    const support=view.sustained(choice.ringRatio*root);
    const f=field('ringRatio')!;
    if(support&&support.line/root>=f.min&&support.line/root<=f.max){
      const centred={...choice,ringRatio:support.line/root,
        ringFocus:Math.min(4.5,support.residual)};
      if(view.error(preview(pair,root,centred))<goal-.1){
        delta.ringFocus=centred.ringFocus;
        delta.ringRatio=centred.ringRatio-f.value;
      }
    }
  }
  // A weak high mode may already be present, masked by the sustained
  // first ridge. Preview the transfer on both channels and retain the
  // original focus alone if the same set of regions fails to improve.
  const late=field('lateRingRatio'),gain=field('lateRingGain');
  if(delta.ringFocus>0&&delta.gapDepth&&late&&gain&&!gain.value&&
     settings.lateRingGain==null&&settings.lateRingRatio==null){
    const focus={...choice,ringFocus:delta.ringFocus,ringRatio:delta.ringRatio+field('ringRatio')!.value};
    const lead=view.handover(focus.ringRatio*root);
    if(lead&&lead.line/root>=late.min&&lead.line/root<=late.max){
      const db=Math.min(gain.max,.85*lead.residual);
      const next={...focus,lateRingRatio:lead.line/root,lateRingGain:db};
      const trial=preview(pair,root,next);
      if(view.error(trial)<view.error(preview(pair,root,focus))-.1){
        delta.lateRingRatio=next.lateRingRatio-late.value;
        delta.lateRingGain=db;
      }
    }
  }
  return delta;
}

export function improvesUpper(target:Clip,before:Clip,after:Clip){
  const view=comparison(target,before);
  if(!view||after.left.length!==before.left.length||!(view.error(after)<view.initial-.1))return false;
  const a=trebleReading(target),b=trebleReading(before),c=trebleReading(after);
  if(!a||!b||!c||c.peak>=.995)return false;
  const width=({left,right}:Clip)=>{
    let side=0,total=0;
    for(let i=0;i<left.length;i++){side+=(left[i]-right[i])**2;total+=left[i]**2+right[i]**2;}
    return Math.sqrt(side/(2*total));
  };
  const decay=(x:number[])=>x[2]-x[0];
  return Math.abs(width(after)-width(before))<=.005&&
    Math.abs(decay(c.db)-decay(a.db))<=Math.abs(decay(b.db)-decay(a.db))+.5;
}
