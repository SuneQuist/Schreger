import { sliceAutomation,hasAutomation } from '../core/automation';
import { notesForWindow } from '../core/arrangement-render';
import { velocityProject,type TestSource } from './velocity-test';
import { isSustained, withSustained } from '../core/sustained';
import { familyOf, activeImpact, withImpact } from '../core/modelling';
import { impactControls } from '../core/struck';
import { TempoMap } from '../core/tempo';
import { clamp, PPQ, type Project, type Track } from '../core/project';
import { isFretted } from '../core/families';

// Reference audio stays in memory. All processing is confined to the selected window.
export interface ReferenceRecording {
  buffer: AudioBuffer;
  name: string;
  overview: number[];
  from: number;
  length: number;
}

export type Clip = {left:Float32Array;right:Float32Array;rate:number};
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
export const partials=48;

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

// Short-time FFT. Average powers for L and R, so wide and anti-phase sources survive.
function frameMeter(size:number) {
  const re=new Float64Array(size),im=new Float64Array(size);
  const cos=new Float64Array(size/2),sin=new Float64Array(size/2),idx=new Uint32Array(size);
  for(let i=0;i<size;i++){
    idx[i]=(idx[i>>1]>>1)|((i&1)*(size>>1));
    if(i<size/2){ cos[i]=Math.cos(-2*Math.PI*i/size); sin[i]=Math.sin(-2*Math.PI*i/size); }
  }
  return (left:Float32Array,right:Float32Array)=>{
    const power=new Float64Array(size/2);
    for(const samples of [left,right]){
      re.fill(0); im.fill(0);
      for(let i=0;i<samples.length;i++) re[idx[i]]=samples[i]*(.5-.5*Math.cos(2*Math.PI*i/samples.length));
      for(let width=2;width<=size;width*=2){
        const half=width/2;
        for(let base=0;base<size;base+=width) for(let j=0;j<half;j++){
          const a=base+j,b=a+half,w=j*size/width;
          const x=re[b]*cos[w]-im[b]*sin[w], y=im[b]*cos[w]+re[b]*sin[w];
          re[b]=re[a]-x; im[b]=im[a]-y;
          re[a]+=x; im[a]+=y;
        }
      }
      for(let i=1;i<power.length;i++) power[i]+=re[i]*re[i]+im[i]*im[i];
    }
    return power;
  };
}

function bands(power:Float64Array,step:number,hz:number) {
  const spectrum=new Float64Array(columns), harmonics=new Float64Array(partials);
  let total=0, centroid=0,high=0,stray=0;
  for(let i=1;i<power.length;i++){
    const f=i*step,p=power[i];
    if(f<20 || f>20000) continue;
    const bin=Math.min(columns-1,Math.floor(columns*Math.log10(f/20)/3));
    spectrum[bin]+=p;
    total+=p; centroid+=p*f;
    if(f>=1000) high+=p;
    if(!hz) continue;
    const k=Math.round(f/hz);
    const tolerance=Math.min(.41*hz,Math.max(3*step,13,.013*f));
    if(k>0 && Math.abs(f-k*hz)<tolerance){
      if(k<=partials) harmonics[k-1]+=p;
    } else stray+=p;
  }
  const normalized=(v:Float64Array)=>Array.from(v,p=>Math.max(-60,10*Math.log10(Math.max(1e-6,p/(total||1)))));
  return {present:total>0,spectrum:normalized(spectrum), harmonics:normalized(harmonics),centroid:centroid/(total||1),
    high:10*Math.log10(Math.max(1e-8,high/(total||1))),offGrid:stray/(total||1)};
}

export function analyse(clip:Clip){
  const {left,right,rate}=clip,n=left.length;
  if(!Number.isFinite(rate)||rate<8000||rate>192000||right.length!==n||n<.04*rate||n>rate*12+1)
    throw Error('Choose a window between 40 ms and 12 seconds.');
  const chunk=Math.round(rate*chunkSeconds),envelope=new Float64Array(Math.ceil(n/chunk));
  let peak=0,total=0,side=0;
  for(let i=0;i<n;i++){
    const a=left[i],b=right[i],energy=(a*a+b*b)*.5;
    peak=Math.max(peak,Math.abs(a),Math.abs(b));
    total+=energy;
    side+=((a-b)*.5)**2;
    envelope[Math.floor(i/chunk)]+=energy;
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
  const size=2**Math.ceil(Math.log2(length*2));
  const measure=frameMeter(size);
  const starts=new Set<number>([clamp(index*chunk-Math.round(length*.22),0,n-length)]);
  const windows=Math.min(18,Math.ceil((n-length)/(.45*length)));
  for(let k=0;k<=windows;k++) starts.add(Math.round((n-length)*k/(windows||1)));
  const powers=phases.map(()=>new Float64Array(size/2));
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
    const p=measure(l,r);
    const part=s<=onset*chunk+length*.4 ? 1 : s+length*.5<.7*n?2:3;
    for(let i=0;i<p.length;i++){
      powers[0][i]+=p[i];
      powers[part][i]+=p[i];
    }
  }
  // Weighted median and agreement downweight noise bursts, chord mixtures and changing notes.
  const valid=pitches.filter(x=>x.f>0).sort((a,b)=>a.f-b.f);
  let weight=valid.reduce((sum,p)=>sum+p.energy,0)/2;
  const hz=valid.find(p=>(weight-=p.energy)<=0)?.f||0;
  const periodic=valid.reduce((sum,p)=>sum+(Math.abs(p.f/hz-1)<.037?p.clarity*p.energy:0),0)/(sum||1);
  const frames=powers.map(p=>bands(p,rate/size,hz));
  // Two unrelated notes often imply a shared period with no actual fundamental.
  const evidence=clamp((frames[0].harmonics[0]+34)/18,0,1);
  const confidence=clamp(periodic*evidence*(1-.8*frames[0].offGrid)*Math.min(1,hz*length/rate/4),0,1);
  return {clip,rms,peak,level:db(rms),crest:db(peak/rms),width:100*Math.sqrt(side/total),hz,confidence,frames,
    attack:1000*(rise-onset)*chunk/rate,decay:fall<0?null:1000*(fall-index)*chunk/rate,wave:waveform(clip)};
}

// The common target must leave headroom for the largest transient in every audition.
export function matchTarget(rows:Reading[]){
  return Math.min(.09,...rows.map(r=>.88*r.rms/r.peak));
}

export type Excerpt = {path?:TestSource;mode:'pitch'|'notes'|'passage'; key:number;velocity:number;selection:readonly string[]; start:number;seconds:number; room:boolean};

// Isolate the source part using the same offline worklet as the song. Slice
// tempo and automation, rather than rendering a long silent lead-in.
export function auditionProject(score:Project,track:Track,q:Excerpt):Project {
  const tempo=new TempoMap(score);
  const solo=q.mode==='pitch';
  const ids=new Set(q.selection);
  const notes=q.mode==='notes'?track.notes.filter(n=>ids.has(n.id)):track.notes;
  const first=solo ? 0 : q.mode==='notes' ? notes.reduce((a,n)=>Math.min(a,n.start),Infinity) : Math.round(tempo.tickAt(q.start));
  if(!Number.isFinite(first)||first<0||!(q.seconds>=.04&&q.seconds<=12)) throw Error('Select notes or choose a valid excerpt.');
  const length=Math.max(1,Math.round(tempo.tickAt(tempo.secondsAt(first)+q.seconds)-first));
  const end=first+length;
  const bpm=tempo.points.filter(p=>p.tick<=first).at(-1)!.bpm;
  const tempoChanges=tempo.points.filter(p=>p.tick>first&&p.tick<end).map(p=>({tick:p.tick-first,bpm:p.bpm}));
  const projection=q.path && q.path!=='current'
    ? velocityProject(track,q.key,'normal',q.path,false,score.seed).tracks[0] : track;
  const part:Track={...track,articulation:projection.articulation,modelling:projection.modelling,
    sections:undefined,solo:false,muted:false,
    automation:solo?undefined:sliceAutomation(track,first,end),
    notes:solo ? [{id:'reference',start:0,key:q.key,velocity:q.velocity,duration:Math.round(length*.79)}]
      : notesForWindow(notes,first,length,0)};
  // A written gesture can otherwise opt the key back into simulation.
  if(q.path==='sample') part.notes=part.notes.map(n=>({...n,actions:undefined,articulation:undefined}));
  if(!part.notes.some(n=>n.velocity)) throw Error('No audible notes in this source window.');
  const space=q.room&&score.space ? {...score.space,ambience:undefined}:undefined;
  return {...score,bpm,tempoChanges,bars:Math.ceil(length/PPQ),timeSignature:[1,4],meterChanges:undefined,
    tracks:[part],patterns:undefined,audioTracks:undefined,space,ensemble:undefined,mixEffects:undefined,masterVolume:65};
}

// A patch contains only scoped scalar colour controls. Validate against the
// active family on every load. Never replace bank references or source notes.
export type Colour=Record<string,number>;
export function colour(t:Track) {
  const a=t.articulation,p=a?.physical,hit=activeImpact(t),key=familyOf(t);
  if(isFretted(key)&&a?.enabled&&a.blend&&p?.enabled)
    return {id:key+':material',fields:[
      {id:'harmonics',label:'Upper harmonics',hint:'Higher values bring out brighter string overtones.',value:p.material.harmonics},
      {id:'decay',label:'Harmonic decay',hint:'Lower values keep the bright edge ringing longer.',value:p.material.decay},
      {id:'hardness',label:'Contact hardness',hint:'Harder contact gives a sharper attack.',value:p.contact.hardness},
      {id:'pickup',label:key==='bass'||key==='electric'?'Pickup position':'Listening point',
        hint:'Move towards the bridge for a brighter edge.',value:p.strings.pickup}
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
      material:{...p.material,preset:'custom',harmonics:values.harmonics,decay:values.decay}}}};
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
  if(params.id.endsWith(':material') && a.frames[3].present&&b.frames[3].present){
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
