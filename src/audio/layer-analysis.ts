import { PROFILE_VERSION } from './preset-profile';
import { SharedProbes } from './shared-probes';
import { recallFit,rememberFit,forgetFits } from './layer-cache';
import { layerContext, type Recovery } from '../core/layer-recovery';
import { DEFAULT_ARTICULATION } from '../core/articulation';
import { type Project, type Track, patchId, PPQ } from '../core/project';
import { clearDryMeasurements, type EnhancementProfile, enhancementProbes } from './enhancement';
import { frameMeter } from './spectrum';

export type ProbeRenderer=(session:Project, signal:AbortSignal, seconds:number)=>Promise<Blob>;
import { fitBody, measureBody } from "./body-analysis";
import { calibration, instrumentProbe, single, example, type Gesture, type LayerReading } from './layer-session';
export { instrumentProbe, calibration, type Gesture, type LayerReading } from './layer-session';
export { phrase, phraseLength } from './audition-phrase';

export function layerSession(track:Track,kind:Gesture){
  const center=enhancementProbes(track.instrument)[1].key;
  const base=single(track),settings=base.articulation??DEFAULT_ARTICULATION;
  const tracks=[0,100,settings.blend].map((blend,i):Track=>({
    ...base,id:'layer-'+i,enhancement:undefined,autoPerformance:undefined,feel:undefined,
    mixEffects:undefined,gestureTones:undefined,sound:{...base.sound,reverb:0,echo:0,chorus:0},
    articulation:{...settings,enabled:!!blend,blend},
    notes:[center-4,center,center+3].map((key,j)=>({
      id:'probe-'+i+'-'+j,articulation:kind,key,velocity:[78,96,114][j],duration:Math.round(PPQ*.43),start:PPQ*(i*3+j)
    }))
  }));
  return example(tracks);
}

// Stereo Hann power ratios on the original timeline. Silence and missing
// lower-band energy are not evidence of lost detail.
export function readLayers(session:Project,left:Float32Array,right:Float32Array,rate:number):LayerReading[]{
  const n=2**Math.ceil(Math.log2(rate*.11)),measure=frameMeter(n);
  const db=(offset:number,start:number,end:number)=>{
    const length=Math.round((end-start)*rate/1000);
    const bins=measure(left,right,Math.round((offset+start/1000)*rate),length);
    let lo=0,hi=0;
    for(let i=1;i<bins.length;i++){
      const hz=i*rate/n;
      if(hz<20||hz>20000)continue;
      if(hz<1000)lo+=bins[i];else hi+=bins[i];
    }
    return lo>n*length*1e-10?10*Math.log10(Math.max(hi/lo,1e-10)):NaN;
  };
  return session.tracks[0].notes.map(({key,velocity},j)=>{
    const read=(i:number)=>[[0,40],[40,80],[80,180]].map(([a,b])=>db((3*i+j)*.5,a,b));
    return {key,velocity,sample:read(0),model:read(1),hybrid:read(2)};
  });
}

// The offline renderer produces canonical 16-bit stereo PCM. Keep measurement
// independent of an active AudioContext and of device-rate resampling.
export async function readProbe(blob:Blob){
  const wav=new DataView(await blob.arrayBuffer());
  if(wav.getUint16(20,true)!==1||wav.getUint16(22,true)!==2||wav.getUint16(34,true)!==16||
     wav.getUint32(40,true)!==wav.byteLength-44)throw Error('Unexpected preview format.');
  const rate=wav.getUint32(24,true),n=(wav.byteLength-44)/4;
  const left=new Float32Array(n),right=new Float32Array(n);
  let power=0;
  for(let i=0;i<n;i++){
    const l=left[i]=wav.getInt16(44+4*i,true)/32768,r=right[i]=wav.getInt16(46+4*i,true)/32768;
    power+=l*l+r*r;
  }
  return {left,right,rate,rms:Math.sqrt(power/(2*n))};
}

const cache=new Map<string,LayerReading[]>();
const pending=new SharedProbes<LayerReading[]>();
let revision=0;
export function measurementRevision(){return revision;}
export function clearEnhancementCache(){
  revision++;
  pending.clear();
  cache.clear();
  forgetFits();
  clearDryMeasurements();
}

function layerRequest(track:Track,p:EnhancementProfile,rate:number){
  const kind=instrumentProbe(track),settings=track.articulation??DEFAULT_ARTICULATION;
  if(!kind||!p.digest||p.patch!==patchId(track.instrument)||p.confidence<.45||!settings.enabled||
    settings.blend<15||settings.blend>85||track.variation||track.sound.repetition.voices!==1||
    p.metrics.harmonicMotion>.26||p.metrics.velocityDistance>.27||p.metrics.sampleSetChanges>=3||p.metrics.repeatCorrelation<.985||
    track.contour||track.fingerprint||track.excitation||track.gestureTones?.[kind]||settings.physical?.enabled)return;
  if(p.zones?.length!==8)return;
  const base=calibration(track,kind,'current'),voice=base.tracks[0];
  const id=JSON.stringify(['blend-56.2',PROFILE_VERSION,rate,p.digest,p.patch,kind,p.zones,
    voice.instrument.layout,voice.instrument.tuning,settings,voice.sound,voice.modelling,voice.musician,
    voice.notes.map(n=>[n.key,n.velocity,n.start,n.duration])]);
  return {kind,base,id,zones:p.zones,rate};
}

async function measureLayers(track:Track,job:NonNullable<ReturnType<typeof layerRequest>>,
    render:ProbeRenderer,signal:AbortSignal){
  const {kind,base,id,zones,rate}=job;
  const hit=cache.get(id);
  if(hit)return {kind,rows:hit,cached:true};
  const rows=await pending.run(id,signal,async stop=>{
    const clips=[];
    for(const path of ['sample','sampleStem','modelStem','current'] as const){
      const session=path==='current'?base:calibration(track,kind,path);
      const clip=await readProbe(await render(session,stop,base.tracks[0].notes.length*.5));
      stop.throwIfAborted();
      if(rate&&clip.rate!==rate)throw Error('The playback sample rate changed during analysis.');
      clips.push(clip);
    }
    const result=measureBody(base,clips,zones);
    if(result.length===base.tracks[0].notes.length){
      if(cache.size>=32)cache.delete(cache.keys().next().value!);
      cache.set(id,result);
    }
    return result;
  });
  signal.throwIfAborted();
  if(rows.length)return {kind,rows,cached:false};
}

// Diagnostic callers require the full evidence. Interactive playback only
// needs the bounded settings, which also survive a reload in this tab.
export async function probeLayers(track:Track,p:EnhancementProfile,render:ProbeRenderer,signal:AbortSignal,rate=0){
  signal.throwIfAborted();
  const job=layerRequest(track,p,rate);
  if(job)return measureLayers(track,job,render,signal);
}

export async function fitLayers(track:Track,p:EnhancementProfile,render:ProbeRenderer,signal:AbortSignal,rate:number){
  signal.throwIfAborted();
  const job=layerRequest(track,p,rate),initial=revision;
  if(!job)return;
  const hit=recallFit(job.id,track,job.kind,job.base.tracks[0].notes[1].key,job.zones);
  if(hit)return hit;
  const measured=await measureLayers(track,job,render,signal);
  signal.throwIfAborted();
  if(!measured||initial!==revision)return;
  const recovery=estimateRecovery(track,job.kind,measured.rows);
  rememberFit(job.id,recovery);
  return {cached:measured.cached,recovery};
}

export function estimateRecovery(t:Track,kind:Gesture,rows:LayerReading[]):Recovery|undefined{
  if(kind!==instrumentProbe(t))return;
  if(rows.length===7||rows.length===8){
    const fit=fitBody(rows);
    return fit&&{kind,context:layerContext(t),center:rows[1].key,...fit};
  }
  if(rows.length!==3)return;
  const middle=(a:number[])=>[...a].sort((a,b)=>a-b)[Math.floor(a.length/2)];
  const losses=rows.map(({sample,hybrid,model})=>sample.map((db,i)=>{
    const wet=hybrid[i],physical=model[i];
    // Require a darker physical source, useful detail in the original sample
    // and a real deficit in the sum. A loud bright timbre needs less help.
    if(![db,wet,physical].every(Number.isFinite)||db< -27||physical>db-3||wet>db-1)return 0;
    return Math.min(4,db-wet)*Math.min(1,Math.max(0,(-wet+1)/7));
  }));
  if(losses.some(a=>a.length!==3)||losses.filter(a=>a.filter(g=>g>.6).length>=2).length<2)return;
  const typical=middle(losses.flat());
  if(typical<.75)return;
  const limit=(v:number)=>Math.round(Math.min(4,typical+1.6,v)*100)/100;
  const body=losses.map(a=>limit(.45*a[0]+.55*a[1])),tail=losses.map(a=>limit(a[2]));
  return {kind,context:layerContext(t),center:rows[1].key,body,tail};
}

