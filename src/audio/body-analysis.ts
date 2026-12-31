import { modelSustain, type Interaction } from './layer-interaction';
import { frameMeter } from './spectrum';
import { BodyMotion } from './body-motion';
import type { Contour } from '../core/contour';
import type { Project } from '../core/project';
import type { Signal } from './preset-profile';

export type Evidence={
  interaction?:Array<Interaction|undefined>;
  zone:number;startMs:number;zones:number[][];stock:number[][];stem:number[][];physical:number[][];sum:number[][];
  recombination:number;balanced:number[][];mix:number[];residual:number[][];trim:number;
};
const limits=[4,6,5,3];
const cents=(x:number)=>Math.round(100*x)/100;
const channels=['left','right'] as const;

// Relative power, not a phase-cancelling mono downmix. Require energy in both
// the original and the actual sample stem, and a usable lower-band reference.
export function measureBody(session:Project,clips:Signal[],zones:number[][]){
  if(!clips.length||!session.tracks[0]?.notes[1])return [];
  const rate=clips[0].rate;
  if(clips.length!==4||zones.length!==8||rate<22050||clips.some(x=>x.rate!==rate))return [];
  const n=2**Math.ceil(Math.log2(rate*.16)),meter=frameMeter(n);
  const a=session.tracks[0].notes;
  const center=a[1].key;
  // A later peak defines every peak-relative onset threshold. Protect it
  // across all touches of a sample region, on both channels. The timing
  // bound is learnt only from the unenhanced calibration, never a target.
  const peaks=new Map<number,number>();
  a.forEach(({key,velocity},i)=>{
    const [region,lo,hi]=zones[key-center+4];
    if(velocity<lo||velocity>hi)return;
    const start=Math.round(i*.5*rate);
    let peak=0,at=0;
    for(const ch of channels)for(let j=0;j<rate*.18;j++){
      const v=Math.abs(clips[3][ch][start+j]);
      if(v>peak){peak=v;at=j;}
    }
    peaks.set(region,Math.max(peaks.get(region)??13,Math.ceil(at*1000/rate-6)+2));
  });
  return a.map(({key,velocity},i)=>{
    const start=Math.round(i*.5*rate),end=start+Math.round(.32*rate);
    const [stock,stem,physical,hybrid]=clips.map(x=>({left:x.left.subarray(start,end),right:x.right.subarray(start,end)}));
    const zone=zones[key-center+4];
    const f=440*2**((key-69)/12);
    // A fitted row is shared with this sample region. A crossing band
    // must not enter the peak/trim test on one key and veto lower bands
    // on its neighbour. Keep H2/H3 eligible independently of H4.
    const top=center-4+zones.map(row=>row[0]).lastIndexOf(zone[0]);
    const upper=440*2**((top-69)/12);
    const validBand=(j:number)=>j===3||(j+2.5)*upper<=1000;
    // Capture the absolute sustain powers during the existing FFT pass.
    // Spectrum predictions do not append to these observations.
    const absolute:number[][]=[];
    const spectrum=(s:Omit<Signal,'rate'>,capture=false)=>[[40,80],[80,180]].map(([from,to])=>{
      const length=Math.round((to-from)*rate/1000);
      const power=meter(s.left,s.right,Math.round(from*rate/1000),length);
      function band(l:number,h:number){
        let t=0;
        for(let j=Math.ceil(l*n/rate);j<Math.min(power.length,Math.ceil(h*n/rate));j++)t+=power[j];
        return t;
      }
      if(capture&&from===80)absolute.push([2,3,4].map(h=>band(f*(h-.5),f*(h+.5))));
      const norm=band(20,1000);
      const db=(l:number,h:number)=>norm>n*length*1e-10?10*Math.log10(Math.max(1e-12,band(l,h)/norm)):-120;
      return [2,3,4].map(k=>db(f*(k-.5),f*(k+.5))).concat(db(1000,20000),db(1000,2500),db(2500,5000));
    });
    let total=0,error=0,peak=0;
    for(const ch of channels)for(let j=0;j<hybrid[ch].length;j++){
      const x=hybrid[ch][j];
      error+=(stem[ch][j]+physical[ch][j]-x)**2;
      total+=x*x;
      peak=Math.max(peak,Math.abs(x));
    }
    const recombination=Math.sqrt(error/Math.max(1e-12,total));
    const original=spectrum(stock),sample=spectrum(stem,true),model=spectrum(physical,true),sum=spectrum(hybrid,true);
    const startMs=peaks.get(zone[0])??13;
    const eligible=startMs<=48&&velocity>=zone[1]&&velocity<=zone[2]&&peak>.001&&peak<.94&&recombination<.04&&
      f>=60&&2.5*f<=1000&&model.every(frame=>frame[3]>-100);
    const target=sample.map((row,k)=>row.map((v,j)=>Math.min(v,original[k][j])));
    const interaction=[0,1,2].map(j=>{
      const [a,b,x]=absolute.map(row=>row[j]);
      if(!eligible||!validBand(j)||!(a>0&&b>0&&x>0))return;
      return {interaction:10*Math.log10(x/(a+b)),balance:10*Math.log10(a/b),
        deficit:target[1][j]-sum[1][j],floor:Math.min(target[1][j],sum[1][j],model[1][j])};
    });
    // Require sustained evidence. A narrow cancellation cannot be filled
    // by amplifying a spectral null. The edge needs both presence bands.
    const audible=(j:number)=>target.every((row,k)=>row[j]>-30&&sum[k][j]>-37&&row[j]-sum[k][j]>.65);
    const allowed=limits.map((_,j)=>eligible&&validBand(j)&&audible(j)&&(j!==3||
      (audible(4)&&audible(5)&&sample.every((v,k)=>v[j]-model[k][j]>3))));
    const errorAt=(bands:number[][])=>bands.reduce((total,row,k)=>total+row.reduce((e,x,j)=>
      e+((j>=3||validBand(j))&&target[k][j]>-36?Math.abs(x-target[k][j]):0),0),0);
    const predict=(c:Contour)=>{
      c.autoStart=startMs;
      const result={left:new Float32Array(end-start),right:new Float32Array(end-start)};
      for(const ch of channels){
        const s=new BodyMotion(rate,key,'sample',c),m=new BodyMotion(rate,key,'model',c);
        for(let j=Math.round(.006*rate),frame=0;j<result[ch].length;j++,frame++)
          result[ch][j]=s.process(stem[ch][j],frame)+m.process(physical[ch][j],frame);
      }
      return result;
    };
    // Test a small redistribution first. Use the same fade and phase
    // response as playback. Drop it when it moves away from the sample.
    let mix=[0,0],balanced=sum;
    if(allowed.some(Boolean)){
      const amounts=target.map((row,k)=>Math.min(1.5,.32*Math.max(...limits.map((_,j)=>allowed[j]?row[j]-sum[k][j]:0))));
      const trial=spectrum(predict({autoMix:amounts[0],autoSustainMix:amounts[1]}));
      if(errorAt(trial)+.15<errorAt(sum)){mix=amounts;balanced=trial;}
    }
    const residual=balanced.map((row,k)=>limits.map((max,j)=>allowed[j]?
      cents(Math.min(max,Math.max(0,target[k][j]-row[j]))):0));
    const trial:Contour={autoMix:mix[0],autoSustainMix:mix[1],autoBody:residual[0][3],autoTail:residual[1][3]};
    for(let j=0;j<3;j++){trial['autoH'+(j+2)]=residual[0][j];trial['autoEnd'+(j+2)]=residual[1][j];}
    let trim=0;
    if(allowed.some(Boolean)){
      const rendered=predict(trial);
      // Stereo-linked bound at full strength on the calibration signals.
      // Keep extra margin for interpolation and a different performance.
      let ratio=1;
      for(const ch of channels)for(let j=0;j<rendered[ch].length;j++){
        const ms=j*1000/rate-6;
        if(ms<=startMs||ms>=314)continue;
        const u=Math.min(1,(ms-startMs)/16,(314-ms)/80),w=u*u*(3-2*u);
        const v=rendered[ch][j];
        if(Math.abs(v)<=peak)continue;
        const fixed=(1-w)*(stem[ch][j]+physical[ch][j]);
        ratio=Math.min(ratio,(Math.sign(v)*peak-fixed)/(v-fixed));
      }
      trim=cents(Math.max(.45,.22-20*Math.log10(Math.max(.01,ratio))));
      if(trim>1.5||errorAt(spectrum(rendered))>=errorAt(sum)){
        residual.forEach(r=>r.fill(0));mix=[0,0];trim=0;
      }
    }
    const edge=(x:number[][])=>x.map(w=>w[3]);
    const evidence:Evidence={interaction,zone:zone[0],startMs,zones,stock:original,stem:sample,physical:model,sum,
      recombination,balanced,mix:mix.map(cents),residual,trim};
    return {key,velocity,sample:edge(sample),hybrid:edge(sum),model:edge(model),evidence};
  });
}

// Restrict each band to a contiguous group of actual samples. Two
// different keys must corroborate it. Additional touches at the centre
// cannot substitute for the neighbouring key.
export function fitBody(rows:{key:number;velocity:number;evidence?:Evidence}[]){
  const [first,mid,last]=rows;
  if((rows.length!==7&&rows.length!==8)||rows.some(r=>!r.evidence)||!first.evidence)return;
  const zones=first.evidence.zones;
  const fits=[first,mid,last].map(r=>{
    const e=r.evidence!;
    const peers=rows.filter(q=>q.evidence!.zone===e.zone&&q.velocity===96&&q.key!==r.key);
    const nearest=peers.sort((a,b)=>Math.abs(a.key-r.key)-Math.abs(b.key-r.key))[0]?.evidence;
    const touch=rows.filter(q=>q.key===r.key&&q.velocity!==96);
    const supported=(i:number)=>nearest&&[e,nearest].every(p=>p.residual.every(w=>w[i]>.25))&&
      (!touch.length||touch.some(q=>q.evidence!.residual.every(w=>w[i]>.25)));
    const values=[0,1].map(k=>limits.map((_,i)=>supported(i)?
      cents(.5*(e.residual[k][i]+nearest!.residual[k][i])):0));
    const enabled=values.some(row=>row.some(Boolean));
    const mix=e.mix.map((v,k)=>enabled&&nearest?Math.min(v,nearest.mix[k]):0);
    const trim=enabled?Math.max(...rows.filter(q=>q.evidence!.zone===e.zone).map(q=>q.evidence!.trim)):0;
    return {values,mix,trim,start:Math.min(48,e.startMs)};
  });
  if(!fits.some(f=>f.trim))return;
  const neutralV1=modelSustain(rows);
  return {body:fits.map(f=>f.values[0][3]),tail:fits.map(f=>f.values[1][3]),
    partials:{body:fits.map(f=>f.values[0].slice(0,3)),tail:fits.map(f=>f.values[1].slice(0,3)),
      start:fits.map(f=>f.start),mix:fits.map(f=>f.mix[0]),sustainMix:fits.map(f=>f.mix[1]),trim:fits.map(f=>f.trim),zones,
      ...(neutralV1&&{neutralV1})}};
}
