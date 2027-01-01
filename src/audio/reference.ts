import { performanceSnapshot } from '../core/interpretation';
import { spectrumFrames } from './spectrum';
import { defaultVibration } from '../core/physical';
import { ARTICULATIONS, DEFAULT_ARTICULATION } from '../core/articulation';
import { activeStroke, replacesSample } from './articulation';
import { attackVelocity, buildPlan } from './plan';
import { directKit, usesSpace } from '../core/space';
import { hasStudioFX, type MixEffects } from '../core/mix';
import { sliceAutomation,hasAutomation } from '../core/automation';
import { notesForWindow } from '../core/arrangement-render';
import type { TestSource } from './velocity-test';
import { isolate, type Stem } from './stem';
export type AuditionPath=TestSource|Stem;
import { defaultSustained, isSustained, withSustained } from '../core/sustained';
import { isStruck, familyOf, newStringModel, activeImpact, withImpact } from '../core/modelling';
import { defaultStruck, impactControls } from '../core/struck';
import { TempoMap } from '../core/tempo';
import { clamp, patchId, PPQ, type Project, type Track } from '../core/project';
import { isFretted } from '../core/families';

// Reference audio stays in memory. All processing is confined to the selected window.
export interface ReferenceTake {trackId:string;noteId:string;name:string;buffer:AudioBuffer;from:number;seconds:number;validation:boolean}
export interface ReferenceRecording {
  takes?:ReferenceTake[];
  buffer: AudioBuffer;
  name: string;
  overview: number[];
  from: number;
  length: number;
}

export type Clip = {
  left:Float32Array;right:Float32Array;rate:number;
  /** Highest supported frequency (Hz) when analysis uses an upsampled recording. */
  bandLimit?:number;
};
export function cut(buffer:AudioBuffer, start:number, seconds:number):Clip {
  const rate=buffer.sampleRate;
  const first=clamp(Math.round(start*rate),0,buffer.length);
  const channel=(ch:number)=>buffer.getChannelData(ch).subarray(first,first+Math.round(rate*seconds));
  return {left:channel(0),right:channel(buffer.numberOfChannels-1),rate};
}
export function waveform(c:Clip,count=260) {
  const bins=new Float32Array(count);
  for(let i=0;i<c.left.length;i++){
    const bin=Math.floor(i*count/c.left.length);
    bins[bin]=Math.max(bins[bin],Math.abs(c.left[i]),Math.abs(c.right[i]));
  }
  return Array.from(bins);
}
export const phases=['Whole clip','Attack','Body','Tail'];
export type Reading=ReturnType<typeof analyse>;
const db=(x:number)=>20*Math.log10(Math.max(1e-6,x));
const chunkSeconds=.005;
const columns=96;
export const partials=96;
const tolerance=(hz:number,step:number,f:number)=>Math.min(.41*hz,Math.max(3*step,13,.013*f));

// Autocorrelate a low-pass decimated channel. Choose the first strong local
// peak rather than a mathematically stronger period several octaves lower.
function period(samples:Float32Array,rate:number) {
  const step=Math.max(1,Math.floor(rate/8000)), n=Math.floor(samples.length/step);
  const x=new Float64Array(n);
  let mean=0;
  for(let i=0;i<n;i++){
    for(let j=0;j<step;j++) x[i]+=samples[i*step+j];
    mean+=x[i]/n;
  }
  for(let i=0;i<n;i++) x[i]-=mean;
  const sr=rate/step, last=Math.min(Math.floor(n/2.5),Math.floor(sr/27));
  const correlation=new Float64Array(last+2);
  let best=0;
  for(let k=1;k<=last+1;k++){
    let cross=0,total=0;
    for(let i=k;i<n;i++){
      cross+=x[i]*x[i-k];
      total+=x[i]**2+x[i-k]**2;
    }
    const value=total>1e-15 ? 2*cross/total : 0;
    correlation[k]=value;
    if(k>=3 && correlation[k-1]>=value && correlation[k-1]>correlation[k-2]) best=Math.max(best,correlation[k-1]);
  }
  for(let k=Math.floor(sr/1800);k<=last;k++){
    const a=correlation[k-1],b=correlation[k],c=correlation[k+1];
    if(b>=Math.max(.54,best*.94) && b>a && b>=c) return {f:sr/(k+.5*(a-c)/(a-2*b+c)),clarity:b};
  }
  return {f:0,clarity:0};
}

function bands(power:Float64Array,step:number,hz:number,limit:number) {
  const spectrum=new Float64Array(columns), harmonics=new Float64Array(partials);
  let total=0, centroid=0,high=0,stray=0,upper=0,between=0;
  for(let i=1;i<power.length;i++){
    const f=i*step;
    const span=(lo:number)=>Math.max(0,Math.min(i+.5,limit/step)-Math.max(i-.5,lo/step));
    const p=power[i]*span(20);
    if(!p) continue;
    const bin=clamp(Math.floor(columns*Math.log10(f/20)/3),0,columns-1);
    spectrum[bin]+=p;
    total+=p; centroid+=p*f;
    high+=power[i]*span(1000);
    if(!hz) continue;
    const k=Math.round(f/hz);
    if(f>=5000)upper+=p;
    if(k>0 && Math.abs(f-k*hz)<tolerance(hz,step,f)){
      if(k<=partials) harmonics[k-1]+=p;
    } else {
      stray+=p;
      if(f>=5000)between+=p;
    }
  }
  const normalized=(v:Float64Array)=>Array.from(v,p=>Math.max(-60,10*Math.log10(Math.max(1e-6,p/(total||1)))));
  // Keep the original resolution. Log columns merge several high partials.
  return {present:total>0,spectrum:normalized(spectrum), harmonics:normalized(harmonics),centroid:centroid/(total||1),
    step,limit,bins:Float32Array.from(power,p=>p/(total||1)),
    upperBetween:upper>total*1e-6?between/upper:null,
    high:10*Math.log10(Math.max(1e-8,high/(total||1))),offGrid:stray/(total||1)};
}

export function analyse(clip:Clip){
  const {left,right,rate}=clip,n=left.length;
  if(!Number.isFinite(rate)||rate<8000||rate>192000||right.length!==n||n<.04*rate||n>rate*12+1)
    throw Error('Choose a window between 40 ms and 12 seconds.');
  const chunk=Math.round(rate*chunkSeconds),envelope=new Float64Array(Math.floor(n/chunk));
  let peak=0,total=0,side=0;
  for(let i=0;i<n;i++){
    const a=left[i],b=right[i],energy=(a*a+b*b)*.5;
    peak=Math.max(peak,Math.abs(a),Math.abs(b));
    total+=energy;
    side+=((a-b)*.5)**2;
    if(i<envelope.length*chunk) envelope[Math.floor(i/chunk)]+=energy;
  }
  if(!Number.isFinite(total)||!(peak>1e-6)) throw Error('This window is silent or invalid. Choose an audible passage.');
  const rms=Math.sqrt(total/n);
  const top=Math.max(...envelope),index=envelope.indexOf(top);
  const onset=envelope.findIndex(v=>v>=top*.01);
  const rise=envelope.findIndex(v=>v>=top*.81);
  const fall=envelope.findIndex((v,i)=>i>index && v<top*.0631);
  // Overlap short windows, then bound the work on a long phrase. Include
  // the loudest frame even when sparse events lie between sampled windows.
  const length=Math.min(Math.round(rate*.120),n);
  const starts=new Set<number>([clamp(index*chunk-Math.round(length*.22),0,n-length)]);
  const windows=Math.min(18,Math.ceil((n-length)/(.45*length)));
  for(let k=0;k<=windows;k++) starts.add(Math.round((n-length)*k/(windows||1)));

  const pitches:{f:number; clarity:number;energy:number}[]=[];
  let sum=0;
  for(const s of starts){
    const l=left.subarray(s,s+length),r=right.subarray(s,s+length);
    let a=0,b=0;
    for(let i=0;i<length;i++){a+=l[i]**2;b+=r[i]**2;}
    const energy=a+b;
    if(energy<top*.02) continue;
    const peakPitch=period(a>=b?l:r,rate);
    pitches.push({...peakPitch,energy}); sum+=energy;
  }
  // Estimate periods on a bounded sample of frames. Measure spectral power
  // on every frame, with full coverage of the first attack and clip edges.
  const parts:Float64Array[]=[];
  const {step,power,frameMs}=spectrumFrames(left,right,rate,(p,centreMs)=>{
    const centre=centreMs*rate/1000;
    const part=centre<=onset*chunk+length*.6 ? 1 : centre<.7*n?2:3;
    const target=parts[part]??=new Float64Array(p.length);
    for(let i=1;i<p.length;i++) target[i]+=p[i];
  });
  // Weighted median and agreement downweight noise bursts, chord mixtures and changing notes.
  const valid=pitches.filter(x=>x.f>0).sort((a,b)=>a.f-b.f);
  let weight=valid.reduce((sum,p)=>sum+p.energy,0)/2;
  const hz=valid.find(p=>(weight-=p.energy)<=0)?.f||0;
  const periodic=valid.reduce((sum,p)=>sum+(Math.abs(p.f/hz-1)<.037?p.clarity*p.energy:0),0)/(sum||1);
  const limit=Math.min(20000,clip.bandLimit??Infinity,step*power.length);
  const frames=phases.map((_,i)=>bands(i===0?power:parts[i]??new Float64Array(power.length),step,hz,limit));
  // Two unrelated notes often imply a shared period with no actual fundamental.
  const evidence=clamp((frames[0].harmonics[0]+34)/18,0,1);
  const confidence=clamp(periodic*evidence*(1-.8*frames[0].offGrid)*Math.min(1,hz*length/rate/4),0,1);
  return {clip,rms,peak,level:db(rms),crest:db(peak/rms),width:100*Math.sqrt(side/total),hz,confidence,frames,frameMs,
    blockMs:1000*chunk/rate,attack:top>0?1000*(rise-onset)*chunk/rate:0,decay:!top||fall<0?null:1000*(fall-index)*chunk/rate,wave:waveform(clip)};
}

export function resolvedPitch(row:Reading){
  return row.confidence>.3 && row.frameMs*row.hz>=4000;
}

// Fractional bin overlap avoids discontinuities as the cursor crosses a bin.
export function frequencyLevel(frame:Reading['frames'][number],hz:number,radius=12.5){
  if(!frame.present||!Number.isFinite(hz)||hz<20||hz>=frame.limit)return;
  const lo=Math.max(20,hz-radius)/frame.step, hi=Math.min(frame.limit,hz+radius)/frame.step;
  let sum=0;
  for(let i=Math.max(1,Math.floor(lo+.5));i<hi+.5&&i<frame.bins.length;i++){
    sum+=frame.bins[i]*(Math.min(i+.5,hi)-Math.max(i-.5,lo));
  }
  return 10*Math.log10(Math.max(1e-6,sum));
}

// Optional model ratios are a common hypothesis for A/B/C, not an estimate
// of the recording's string stiffness. Never interpolate absent model modes.
export function overtoneSeries(row:Reading,phase:number,grid?:readonly {n:number;hz:number}[]){
  const frame=row.frames[phase];
  if(!resolvedPitch(row)||!frame.present)return [];
  const base=grid?.find(m=>m.n===1)?.hz;
  return Array.from({length:partials},(_,i)=>{
    const mode=grid?.find(m=>m.n===i+1);
    if(grid&&(!base||!mode))return;
    const hz=row.hz*(base&&mode?mode.hz/base:i+1);
    if(hz<20||hz>=frame.limit)return;
    const level=grid?frequencyLevel(frame,hz,tolerance(row.hz,frame.step,hz)):frame.harmonics[i];
    if(level!==undefined)return {hz,level};
  });
}

// The common target must leave headroom for the largest transient in every audition.
export function matchTarget(rows:Reading[]){
  return Math.min(.09,...rows.map(r=>.88*r.rms/r.peak));
}

export type Excerpt = {projectTiming?:boolean;path?:AuditionPath; master?:boolean;mode:'pitch'|'notes'|'passage'; key:number;velocity:number;selection:readonly string[]; start:number;seconds:number; room:boolean};

// Keep written gestures, controllers, expression and the track's fixed-seed
// variation. The test-source projection only changes which voices may sound.
export function auditionSource(track:Track,path:AuditionPath='current'):Track {
  if(path==='current')return track;
  if(path==='modelStem'||path==='sampleStem')return isolate(track,path);
  const family=familyOf(track);
  if(path==='sample')return {...track,intelligence:undefined,articulation:undefined,modelling:{override:family}};
  if(!isFretted(family)&&!isStruck(family)&&!isSustained(family))throw Error('Choose an instrument model first.');
  if(isFretted(family)){
    const a=track.articulation??DEFAULT_ARTICULATION;
    const p=a.physical??newStringModel(family);
    // An explicit alternate partner is a sample even at a 100% main blend.
    return {...track,modelling:{override:family},articulation:{...a,enabled:true,blend:100,
      physical:{...p,enabled:true,companion:{...p.companion,alternate:undefined}}}};
  }
  if(isSustained(family))return withSustained(track,{...(track.modelling?.sustained?.[family]??defaultSustained(family)),enabled:true,blend:100});
  if(isStruck(family))return withImpact(track,{...(activeImpact(track)??defaultStruck(family)),enabled:true,blend:100});
  return track;
}

export function previewVibration(t:Track,enabled?:boolean):Track{
  const a=t.articulation,p=a?.physical;
  if(!p||enabled===undefined||enabled===!!p.vibration?.enabled)return t;
  return {...t,articulation:{...a,physical:{...p,vibration:{...(p.vibration??defaultVibration()),enabled}}}};
}

function processingNames(fx?:MixEffects) {
  if(!fx)return [];
  const s=fx.processing;
  return [fx.model!=='clean'&&fx.blend&&fx.model,fx.body&&'body',fx.noise&&'mechanics',
    fx.transformer&&'transformer',fx.grain&&'tape texture',fx.drift&&'level drift',
    fx.cabinet&&'cabinet',fx.harmonics&&'harmonic saturation',fx.room&&'reflections',
    hasStudioFX(fx)&&(fx.wow||fx.flutter||fx.mic||fx.crosstalk||fx.hiss)&&'recording colour',
    s?.eq.enabled&&'EQ',s?.compressor.enabled&&'compressor',s?.limiter?.enabled&&'limiter'].filter(Boolean);
}

// Read the actual scheduled first strike, including assignments inferred by
// the planner and gestures that replace a sample even in a blended part.
export function auditionInfo(session:Project,target?:{trackId:string;noteId:string;at:number}){
  // Editable plans expose identity cells. They distinguish simultaneous
  // notes with the same pitch, and velocity splits, across instruments.
  const plan=buildPlan(session,!!target);
  const cell=target && plan.attacks?.get(target.trackId)?.get(target.noteId);
  let event:typeof plan.events[number]|undefined;
  for(const e of plan.events) {
    if(!e.on || e.companion || !attackVelocity(e))continue;
    if(target && (!cell || e.attack!==cell))continue;
    if(!event || target && Math.abs(e.time-target.at)<Math.abs(event.time-target.at))event=e;
    if(!target)break;
  }
  if(!event)throw Error('No audible notes in this source window.');
  const s=event.stroke;
  const model=activeStroke(s);
  const blend=!model?0:replacesSample(s)?100:(s.struck??s.sustained??s.settings).blend;
  const string=model&&!s.struck&&!s.sustained?s:undefined;
  const physical=string?.settings.physical;
  const gesture=s?.expression?.attack || ARTICULATIONS.find(a=>a.id===(s?.strike??s?.kind))?.label;
  const track=plan.lanes[event.lane].track;
  const {lane,key,time}=event;
  const off=plan.events.find(e=>!e.on&&!e.control&&e.lane===lane&&e.key===key&&e.time>time);
  const stages=processingNames(track.mixEffects);
  if(event.touch?.fingerprint) stages.unshift('fingerprint');
  if(event.touch?.contour) stages.unshift('harmonic shaping');
  if(event.touch?.excitation) stages.unshift('excitation');
  if(usesSpace(session.space) && !directKit(track)) stages.push('Recording Space');
  stages.push(...processingNames(session.mixEffects).map(name=>'master '+name),'output safety');
  return {key:event.key,scheduledSeconds:event.time,durationMs:off?1000*(off.time-event.time):undefined,
    preset:track.instrument.name,presetId:patchId(track.instrument),writtenVelocity:event.velocity,velocity:attackVelocity(event),performanceSeed:event.touch?.seed??s?.seed,blend,
    technique:!model?'SoundFont':[gesture??'Normal',s.mute,s.transition].filter(Boolean).join(' · '),
    open:string?.open,fret:string?.fret,sampledPartner:!!s?.companionSample,
    vibration:physical?.enabled?(physical.vibration?.enabled?'Evolving harmonics':'Classic harmonics'):undefined,
    stages:stages.join(' → ')};
}

// Isolate the source part using the same offline worklet as the song. Slice
// tempo and automation, rather than rendering a long silent lead-in.
export function auditionProject(score:Project,track:Track,q:Excerpt):Project {
  const tempo=new TempoMap(score);
  const solo=q.mode==='pitch';
  // A selected octave must keep its partner's context when the excerpt is
  // cropped. A synthetic test key or sample-only probe has no such context.
  if (track.autoPerformance?.enabled)
    track = solo || q.path==='sample' ? {...track,autoPerformance:undefined} : performanceSnapshot(track,score);
  const ids=new Set(q.selection);
  const notes=q.mode==='notes'?track.notes.filter(n=>ids.has(n.id)):track.notes;
  const first=solo ? 0 : q.mode==='notes' ? notes.reduce((a,n)=>Math.min(a,n.start),Infinity) : Math.round(tempo.tickAt(q.start));
  if(!Number.isFinite(first)||first<0||!(q.seconds>=.04&&q.seconds<=12)) throw Error('Select notes or choose a valid excerpt.');
  const length=Math.max(1,Math.round(tempo.tickAt(tempo.secondsAt(first)+q.seconds)-first));
  const end=first+length;
  const bpm=tempo.points.filter(p=>p.tick<=first).at(-1)!.bpm;
  const tempoChanges=tempo.points.filter(p=>p.tick>first&&p.tick<end).map(p=>({tick:p.tick-first,bpm:p.bpm}));
  const projection=auditionSource(track,q.path);
  const part:Track={...projection,
    sections:undefined,solo:false,muted:false,
    automation:solo?undefined:sliceAutomation(track,first,end),
    notes:solo ? [{id:'reference',start:0,key:q.key,velocity:q.velocity,duration:Math.round(length*.79)}]
      : notesForWindow(notes,first,length,0)};
  if (!solo && q.projectTiming) {
    const starts=new Map(notes.map(n=>[n.id,n.performanceStart??n.start]));
    part.notes=part.notes.map(n=>({...n,performanceStart:starts.get(n.id)}));
  }
  // A written gesture can otherwise opt the key back into simulation.
  if(q.path==='sample') part.notes=part.notes.map(n=>({...n,actions:undefined,articulation:undefined}));
  if(!part.notes.some(n=>n.velocity)) throw Error('No audible notes in this source window.');
  const space=q.room&&score.space&&!directKit(part) ? {...score.space,ambience:undefined}:undefined;
  return {...score,bpm,tempoChanges,bars:Math.ceil(length/PPQ),timeSignature:[1,4],meterChanges:undefined,
    tracks:[part],patterns:undefined,audioTracks:undefined,space,ensemble:undefined,mixEffects:q.master?score.mixEffects:undefined,masterVolume:q.master?score.masterVolume:65};
}

// A patch contains only scoped scalar colour controls. Validate against the
// active family on every load. Never replace bank references or source notes.
export type Colour=Record<string,number>;
export function colour(t:Track) {
  const a=t.articulation,p=a?.physical,hit=activeImpact(t),key=familyOf(t);
  if(isFretted(key)&&a?.enabled&&a.blend&&p?.enabled)
    return {id:key+':material',fields:[
      {id:'harmonics',label:'Upper harmonics',hint:'Changes the initial string overtones. Fret rebound and pickup position also shape the result.',value:p.material.harmonics},
      {id:'decay',label:'Harmonic decay',hint:'Lower values keep the bright edge ringing longer.',value:p.material.decay},
      {id:'hardness',label:'Contact hardness',hint:'Harder contact gives a sharper attack.',value:p.contact.hardness},
      {id:'pickup',label:key==='bass'||key==='electric'?'Pickup position':'Listening point',
        hint:'Lower values move towards the bridge. Different positions cancel different overtones.',value:p.strings.pickup}
    ]};
  const sustaining=isSustained(key)?t.modelling?.sustained?.[key]:undefined;
  if(sustaining?.enabled&&sustaining.blend)
    return {id:key+':sustained',fields:[
      {id:'colour',label:'Brightness',hint:'Higher values bring out more upper harmonics.',value:sustaining.colour},
      {id:'resonance',label:'Resonance',hint:'Raise the character of ringing tones.',value:sustaining.resonance},
      {id:'release',label:'Release',hint:'Higher values let the sound fade more slowly.',value:sustaining.release}
    ]};
  if(hit?.enabled&&hit.blend) return {id:key+':impact',fields:
    impactControls(hit.family).filter(([id])=>id==='hardness'||id==='damping').map(([id,label])=>({id,label,
      hint:id==='hardness'?'Harder strikes give the impact more edge.':'Higher values shorten the ringing tail.',value:hit[id]}))};
  return {id:key+':sound',fields:hasAutomation(t,'tone')?[]:[{id:'tone',label:'Tone',hint:'Raise the SoundFont filter to let more treble through.',value:t.sound.tone}]};
}
export function applyColour(t:Track,values:Colour):Track{
  const {fields,id}=colour(t);
  if(!fields.length||!fields.every(f=>Number.isFinite(values[f.id])&&values[f.id]>=0&&values[f.id]<=100))
    throw Error('This preset is incompatible with the active model.');
  if(id.endsWith(':material')){
    const a=t.articulation!,p=a.physical!;
    return {...t,articulation:{...a,physical:{...p,
      strings:{...p.strings,pickup:values.pickup},
      contact:{...p.contact,hardness:values.hardness},
      material:values.harmonics===p.material.harmonics && values.decay===p.material.decay
        ? p.material : {...p.material,preset:'custom',harmonics:values.harmonics,decay:values.decay}}}};
  }
  const family=familyOf(t);
  if(id.endsWith(':sustained') && isSustained(family)) return withSustained(t,{
    ...t.modelling!.sustained![family]!,colour:values.colour,resonance:values.resonance,release:values.release
  });
  if(id.endsWith(':impact')) return withImpact(t,{...activeImpact(t)!,hardness:values.hardness,damping:values.damping});
  return {...t,sound:{...t.sound,tone:values.tone}};
}
export function suggestion(a:Reading,b:Reading,t:Track) {
  if(Math.min(a.confidence,b.confidence)<.65 || Math.abs(a.hz/b.hz-1)>.055) return;
  const gap=a.frames[0].high-b.frames[0].high;
  const params=colour(t);
  const lever=params.fields[0];
  if(!lever) return;
  // Decay needs a measurable upper band on both sides. A clipped window
  // of a pure sine can show a large relative change in negligible leakage.
  if(params.id.endsWith(':material') && [a,b].every(row=>[1,3].every(i=>
    row.frames[i].present && row.frames[i].high > -40))){
    const lateA=a.frames[3].high-a.frames[1].high,lateB=b.frames[3].high-b.frames[1].high;
    const decay=params.fields.find(f=>f.id==='decay')!;
    const value=clamp(Math.round(decay.value-clamp((lateA-lateB)*1.5,-14,14)),0,100);
    if(Math.abs(lateA-lateB)>4&&value!==decay.value) return {id:decay.id,value,text:
      'The upper harmonics fade '+(lateA>lateB?'less':'more')+' in the reference. Try harmonic decay at '+value+'.'};
  }
  if(Math.abs(gap)<1) return;
  const value=clamp(Math.round(lever.value+clamp(gap*1.6,-16,16)),0,100);
  if(value!==lever.value) return {id:lever.id,value,text:'The reference has '+(gap>0?'more':'less')+' energy above 1 kHz. Try '+lever.label.toLowerCase()+' at '+value+'.'};
}
