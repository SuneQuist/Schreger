import { isSustained, defaultSustained, withSustained } from '../core/sustained';
import { createProject, PPQ, type Track } from '../core/project';
import { DEFAULT_ARTICULATION, type Articulation } from '../core/articulation';
import { isFretted } from '../core/families';
import { activeImpact, familyOf, newStringModel, isStruck, withImpact } from '../core/modelling';
import { defaultStruck } from '../core/struck';
import { pcmWav } from '../export/wav';

export const VELOCITIES=[40,58,76,82,92,100,106,124] as const;
export type TestSource='model'|'sample'|'current';

// The lab is a temporary project. Use the same scheduling, SF voice selection
// and offline worklet as WAV export, with a fixed key and no musical edits.
export function velocityProject(source:Track, key:number, articulation:Articulation,
  mode:TestSource, single:boolean, seed:number) {
  const song=createProject(), family=familyOf(source);
  song.seed=seed;
  song.name='Velocity test';
  song.masterVolume=55;
  const t:Track={
    id:'test',name:source.name,instrument:source.instrument,solo:false,muted:false,
    sound:{...source.sound, volume:80,pan:0, reverb:0,echo:0,chorus:0,
      repetition:{voices:1,offsetMs:0,random:false}},
    modelling:{override:family},
    notes:VELOCITIES.map((velocity,i)=>({id:'v'+velocity,start:2*i*PPQ,duration:1.25*PPQ,key,velocity}))
  };
  if (mode!=='sample' && isFretted(family)) {
    const s=source.articulation ?? DEFAULT_ARTICULATION;
    const p=s.physical ?? (mode==='model' ? newStringModel(family) : undefined);
    const physical=p && {...p,enabled:mode==='model' || p.enabled,companion:{
      ...p.companion,enabled:!single && p.companion.enabled,alternate:undefined
    }};
    t.articulation={...s,variation:0,enabled:mode==='model' || s.enabled,blend:mode==='model'?100:s.blend,physical};
    if (articulation!=='normal') for (const note of t.notes) note.articulation=articulation;
  }
  song.tracks=[t];
  if (mode!=='sample' && isSustained(family)) {
    const s=source.modelling?.sustained?.[family] ?? (mode==='model'?defaultSustained(family):undefined);
    if(s) song.tracks=[withSustained(t,mode==='model'?{...s,enabled:true,blend:100}:s)];
  }
  if (mode!=='sample' && isStruck(family)) {
    const s=activeImpact(source) ?? (mode==='model'?defaultStruck(family):undefined);
    if (s) {
      const overrides= s.overrides && Object.fromEntries(Object.entries(s.overrides).map(([k,v])=>[k,{...v,variation:0}]));
      song.tracks=[withImpact(t,{ ...s,enabled:mode==='model'||s.enabled,blend:mode==='model'?100:s.blend,variation:0,overrides })];
    }
  }
  return song;
}

const N=2048;
function spectrumMeter(rate:number) {
  // 50% overlap and a Hann taper reduce leakage at both gate boundaries.
  // Power is summed per channel, so panned signals cannot cancel in a fold-down.
  const real=new Float64Array(N), imag=new Float64Array(N), reverse=new Uint16Array(N);
  const sine=new Float64Array(N),cosine=new Float64Array(N),window=new Float64Array(N);
  for (let i=0;i<N;i++) {
    reverse[i]=(reverse[i>>1]>>1)|((i&1)*(N>>1));
    sine[i]=-Math.sin(2*Math.PI*i/N);
    cosine[i]=Math.cos(2*Math.PI*i/N);
    window[i]=.5-.5*cosine[i];
  }
  const lo=Math.ceil(1000*N/rate), hi=Math.min(N/2,Math.floor(20000*N/rate));
  return (pcm:Int16Array, start:number) => {
    let high=0,total=0;
    for (let ch=0;ch<2;ch++) for (let offset=-N/2;offset<rate;offset+=N/2) {
      imag.fill(0);
      for (let n=0;n<N;n++) {
        const i=offset+n;
        real[reverse[n]]=i<0 || i>=rate ? 0 : pcm[2*(start+i)+ch]*window[n];
      }
      for (let width=2;width<=N;width*=2) {
        const half=width/2;
        for(let base=0;base<N;base+=width) for(let j=0;j<half;j++) {
          const i=base+j, k=i+half, w=j*(N/width);
          const x=real[k]*cosine[w]-imag[k]*sine[w], y=imag[k]*cosine[w]+real[k]*sine[w];
          real[k]=real[i]-x; imag[k]=imag[i]-y;
          real[i]+=x; imag[i]+=y;
        }
      }
      for (let i=1;i<=N/2;i++) {
        const power=real[i]*real[i]+imag[i]*imag[i];
        total+=power;
        if(i>=lo && i<=hi) high+=power;
      }
    }
    return high>0 && total>0 ? 10*Math.log10(high/total) : null;
  };
}

export function velocityReadings(pcm:Int16Array, rate:number) {
  if (!Number.isInteger(rate) || rate<8000 || pcm.length<2*VELOCITIES.length*rate)
    throw Error('Incomplete velocity test recording.');
  const highBand=spectrumMeter(rate);
  let target=Infinity;
  const rows=VELOCITIES.map((velocity,i)=>{
    const start=i*rate;
    let energy=0, peak=0;
    for(let n=start*2;n<(start+rate)*2;n++){
      const v=pcm[n];
      energy+=v*v; peak=Math.max(peak,Math.abs(v));
    }
    const rms=Math.sqrt(energy/(2*rate));
    if(rms>0) target=Math.min(target,rms*30000/peak);
    return {velocity,rms,level:rms>0 ? 20*Math.log10(rms/32768):null,high:highBand(pcm,start),peak};
  });
  const reference=rows[VELOCITIES.indexOf(100)];
  // Match to the reference, lowering the common target if a transient would clip.
  target=Math.min(target,reference.rms || 2400);
  const matched=new Int16Array(rate*2*rows.length);
  for (const [i,row] of rows.entries()) {
    const gain=row.rms>0 ? target/row.rms : 0;
    for (let n=i*rate*2;n<(i+1)*rate*2;n++) {
      const frame=(n>>1)%rate;
      const prev=rows[i-1];
      const prevGain=prev?.rms ? target/prev.rms : gain;
      const fade=Math.min(1,frame/(rate*.002));
      matched[n]=Math.round(pcm[n]*Math.min(peakSafe(row.peak),prevGain+(gain-prevGain)*fade));
    }
  }
  return {matched,rows:rows.map(r=>({...r,delta:r.high===null||reference.high===null?null:r.high-reference.high}))};
}
function peakSafe(peak:number) { return peak>0 ? 30000/peak : 1; }

export async function inspectVelocity(file:Blob) {
  const data=await file.arrayBuffer();
  const rate=new DataView(data).getUint32(24,true);
  const pcm=new Int16Array(data,44);
  const {matched,rows}=velocityReadings(pcm,rate);
  const size=rate*rows.length;
  return {rows, raw:pcmWav([pcm.slice(0,2*size).buffer],rate,size), matched:pcmWav([matched.buffer],rate,size)};
}
