import { plainPianoNote, plainPianoTrack } from '../core/piano-trim';
import { DEFAULT_NOTE_VELOCITY, PPQ, clamp, defaultSound, patchId, type Note, type Project, type Track } from '../core/project';
import { activeImpact, familyOf } from '../core/modelling';
import { TempoMap } from '../core/tempo';
import { readProbe, measurementRevision } from './layer-analysis';
import { matchedGains, type Comparison } from './phrase-comparison';

type Device={
  readonly voiceContext:{readonly sampleRate:number;readonly state?:string};
  readonly generalDigest:string;
  readonly profileBanks:readonly {id:string;data:Blob}[];
  renderProbe:(p:Project,signal:AbortSignal,seconds:number,seek?:number)=>Promise<Blob>;
};
type Clip=Comparison['takes'][number];
type Reading={attack:number;sustain:number;whole:number};
type Run={base:Project;track:Track;run:Note[];peak:number;starts:number[];seek:number;seconds:number};
type StepPair={outer:number;inner:number;gain:number;before:number[];after:number[]};
export type PianoCheck={steps?:StepPair;key:number;before:number;reason:string;neutral?:number;after?:number;notes?:Note[];pair?:Comparison;current:()=>boolean};

// A single selected line up to the first chord. Do not isolate a chord member
// or remove a protected note and silently analyse its neighbours as a phrase.
export function pianoRun(project:Project,track:Track,selected:readonly Note[],planned:Note[]):Run|undefined {
  if(selected.length<3||track.notes.length!==planned.length||familyOf(track)!=='piano'||
    !plainPianoTrack(track)||project.ensemble?.enabled||activeImpact(track)?.enabled)return;
  const ids=new Set(selected.map(n=>n.id));
  const all=[...track.notes].sort((a,b)=>a.start-b.start);
  const first=all.findIndex(n=>ids.has(n.id));
  if(first<0)return;
  // A held bass note can bridge several shorter notes before the selection.
  if(all.slice(0,first).some(n=>n.start+n.duration>all[first].start))return;
  const after=new Map(planned.map(n=>[n.id,n]));
  if(after.size!==all.length||all.some(n=>!after.has(n.id)))return;
  const run:Note[]=[],tempo=new TempoMap(project),starts:number[]=[];
  for(let i=first;i<all.length;i++){
    const n=all[i],next=all[i+1];
    if(!ids.has(n.id)||next?.start===n.start||i>first&&n.start-all[i-1].start>PPQ)break;
    const candidate=after.get(n.id);
    if(!candidate||!plainPianoNote(n)||!plainPianoNote(candidate)||n.pianoBalance||candidate.pianoBalance||
      n.entryVelocity!=='default'||n.velocity!==DEFAULT_NOTE_VELOCITY||
      n.key!==candidate.key||n.duration!==candidate.duration||!candidate.velocity)return;
    const at=tempo.secondsAt(candidate.start);
    const length=tempo.secondsAt(candidate.start+candidate.duration)-at;
    // Need an uncontaminated first 200 ms and a genuine ringing portion.
    // Abstain on deliberately clipped entries, overlapping notes and chords.
    const delta=next?tempo.secondsAt(after.get(next.id)!.start)-at:undefined;
    if(length<.09||delta!==undefined&&(delta<.21||length>=delta||length<.30*delta||
      n.start+n.duration>=next.start))return;
    run.push(candidate);starts.push(at);
    if(run.length>24||at-starts[0]>9.5)return;
  }
  if(run.length<3||new Set(run.map(n=>n.key)).size>12)return;
  const peaks=run.map((_,i)=>i).filter(i=>i>0&&i<run.length-1&&
    run[i].key>Math.max(run[i-1].key,run[i+1].key)&&
    run[i].velocity>Math.max(run[i-1].velocity,run[i+1].velocity));
  if(peaks.length!==1)return;
  const seek=Math.max(0,starts[0]-1.5);
  const seconds=Math.min(12,starts.at(-1)!-seek+1.4);
  const part={...track,notes:planned,solo:false,muted:false};
  const base={...project,tracks:[part],audioTracks:undefined};
  return {base,track:part,run,peak:peaks[0],starts:starts.map(at=>at-seek),seek,seconds};
}

function measure(clip:Clip,time:number):Reading{
  // Use the same 6 ms onset offset as the native comparison measurements.
  const level=(from:number,to:number)=>{
    const start=Math.round((time+.006+from)*clip.rate),end=Math.round((time+.006+to)*clip.rate);
    if(start<0||end>clip.left.length||end<=start)throw Error('This passage needs longer notes to measure.');
    let p=0;
    for(let i=start;i<end;i++)p+=clip.left[i]**2+clip.right[i]**2;
    const db=10*Math.log10(p/(2*(end-start)));
    if(!Number.isFinite(db)||db< -70)throw Error('The sample is too quiet to assess reliably.');
    return db;
  };
  return {attack:level(0,.06),sustain:level(.06,.2),whole:level(0,.2)};
}
const contrast=(rows:Reading[],i:number)=>rows[i].whole-(rows[i-1].whole+rows[i+1].whole)/2;
const mean=(rows:Reading[],field:keyof Reading)=>rows.reduce((s,r)=>s+r[field],0)/rows.length;
const cache=new WeakMap<Device,Map<string,{file:Blob;rows:Reading[]}>>();
export async function checkPiano(request:Run,device:Device,signal:AbortSignal,
    progress:(message:string)=>void=()=>{},inspectSteps=false):Promise<PianoCheck>{
  const {run,peak,base,track,starts,seek,seconds}=request;
  const key=run[peak].key,patch=patchId(track.instrument);
  const bank=track.instrument.bankId??'generaluser';
  const digest=track.instrument.bankId??device.generalDigest;
  const file=device.profileBanks.find(b=>b.id===bank)?.data;
  if(!file||!/^[a-f0-9]{64}$/.test(digest))throw Error('Load this piano’s SoundFont before checking.');
  const context=device.voiceContext,revision=measurementRevision(),snapshot=JSON.stringify(base);
  const current=()=>!signal.aborted&&device.voiceContext===context&&context.state!=='closed'&&
    (track.instrument.bankId??device.generalDigest)===digest&&revision===measurementRevision()&&
    device.profileBanks.find(b=>b.id===bank)?.data===file&&JSON.stringify(base)===snapshot;
  const verify=()=>{
    signal.throwIfAborted();
    if(!current())throw Error('The instrument or plan changed. Check again.');
  };
  async function render(p:Project,length:number,offset=0){
    verify();
    const clip=await readProbe(await device.renderProbe(p,signal,length,offset));
    verify();
    return clip;
  }
  progress('Checking the planned piano phrase…');
  const a=await render(base,seconds,seek);
  const planned=starts.map(at=>measure(a,at));
  const before=contrast(planned,peak);
  // Optional secondary check. Ask only when the peak already clears its
  // neighbours, and exactly the same conflict recurs on both sides.
  const sides=[peak-2,peak-1,peak+1,peak+2];
  const change=(levels:Reading[],i:number,j:number)=>levels[i].whole-levels[j].whole;
  const mirror=inspectSteps&&before>=.75&&peak>=2&&peak+2<run.length&&
    run[peak-1].key===run[peak+1].key&&run[peak-2].key===run[peak+2].key&&
    run[peak-1].key>run[peak-2].key&&run[peak-1].velocity>run[peak-2].velocity&&
    run[peak+1].velocity>run[peak+2].velocity&&
    change(planned,peak-1,peak-2)<=-.5&&change(planned,peak+1,peak+2)<=-.5;
  const result={key,before,current};
  if(before> -1&&!mirror)return {...result,reason:'The peak is already close to or above its neighbours. Keep the plan.'};
  // Separate dry hits at the uniform entry velocity. Cache only the small
  // level readings, tied to this bank file, preset, playback rate and version.
  const keys=[...new Set(run.map(n=>n.key))];
  const id=JSON.stringify([patch,digest,revision,context.sampleRate,keys,DEFAULT_NOTE_VELOCITY]);
  const memo=cache.get(device)??new Map<string,{file:Blob;rows:Reading[]}>();
  const hit=memo.get(id);
  let rows:Reading[];
  if(hit?.file===file)rows=hit.rows;
  else{
    progress('Measuring the selected pitches at equal velocity…');
    const notes=keys.map((key,i)=>({id:'probe-'+i,key,velocity:DEFAULT_NOTE_VELOCITY,start:i*PPQ,duration:PPQ/8}));
    const dry:Project={version:2,name:'Piano probe',seed:123,bars:3,bpm:60,timeSignature:[4,4],masterVolume:70,
      tracks:[{id:'piano-probe',name:'Piano',instrument:track.instrument,notes,solo:false,muted:false,sound:{...defaultSound(),reverb:0}}]};
    const clip=await render(dry,keys.length-.5);
    rows=keys.map((_,i)=>measure(clip,i));
    memo.set(id,{file,rows});
    if(memo.size>12)memo.delete(memo.keys().next().value!);
    cache.set(device,memo);
  }
  const neutral=contrast(run.map(n=>rows[keys.indexOf(n.key)]),peak);
  if(mirror){
    // Confirm an instrument-level dip with equal-velocity dry notes.
    const inner=rows[keys.indexOf(run[peak-1].key)],outer=rows[keys.indexOf(run[peak-2].key)];
    if(inner.whole-outer.whole>-.5)return {...result,neutral,reason:'The neutral samples do not explain both steps.'};
    const gain=Math.round(10*Math.min(.8,(outer.whole-inner.whole+.3)/2))/10;
    const offsets=new Map(sides.map(i=>[run[i].id,Math.abs(i-peak)===1?gain:-gain]));
    const notes=track.notes.map(n=>{
      const db=offsets.get(n.id);
      if(!db)return n;
      const {key,velocity,start,duration}=n;
      return {...n,pianoBalance:{key,velocity,start,duration,digest,patch,sampleAttack:db,sampleSustain:db}};
    });
    progress('Checking both steps through the studio…');
    const b=await render({...base,tracks:[{...track,notes}]},seconds,seek);
    if(a.rate!==b.rate||a.left.length!==b.left.length)throw Error('The playback clock changed. Try again.');
    const revised=starts.map(at=>measure(b,at)),after=contrast(revised,peak);
    const acceptable=[-1,1].every(k=>{
      const i=peak+k;
      const step=change(revised,i,peak+2*k);
      // Protect the next note out if its planned velocity differs.
      const j=peak+2*k,out=peak+3*k;
      if(run[out]){
        const direction=Math.sign(run[j].velocity-run[out].velocity);
        if(direction&&direction*change(revised,j,out)<0)return false;
      }
      return step>=0&&step<=1&&change(revised,peak,i)>=.5;
    });
    if(!acceptable)return {...result,neutral,reason:'Keep the plan. The two steps could not be improved together.'};
    const pair:Comparison={takes:[a,b],gains:matchedGains(a.rms,b.rms),identical:false,ending:undefined};
    const levels=(v:Reading[])=>[-1,1].map(k=>change(v,peak+k,peak+2*k));
    const steps={outer:run[peak-2].key,inner:run[peak-1].key,gain,before:levels(planned),after:levels(revised)};
    return {...result,neutral,after,pair,notes,steps,reason:'The peak already stands out. Compare the smaller steps on each side.'};
  }
  if(neutral> -1)return {...result,neutral,reason:'The preset alone does not explain the quieter peak. Keep the plan.'};
  const trims=new Map(run.map(n=>{
    const row=rows[keys.indexOf(n.key)];
    const db=(field:keyof Reading)=>Math.round(10*clamp(mean(rows,field)-row[field],-2,2))/10;
    const {key,velocity,start,duration}=n;
    return [n.id,{key,velocity,start,duration,digest,patch,sampleAttack:db('attack'),sampleSustain:db('sustain')}];
  }));
  const notes=track.notes.map(n=>{
    const trim=trims.get(n.id);
    return trim&&(trim.sampleAttack||trim.sampleSustain)?{...n,pianoBalance:trim}:n;
  });
  progress('Checking the adjusted phrase through the studio…');
  const b=await render({...base,tracks:[{...track,notes}]},seconds,seek);
  if(a.rate!==b.rate||a.left.length!==b.left.length)throw Error('The playback clock changed. Try again.');
  const after=contrast(starts.map(at=>measure(b,at)),peak);
  if(after<before+.5||after>2||Math.abs(after-.5)>=Math.abs(before-.5))
    return {...result,neutral,reason:'A small adjustment did not improve this peak enough. Keep the plan.'};
  const pair:Comparison={takes:[a,b],gains:matchedGains(a.rms,b.rms),identical:false,ending:undefined};
  return {...result,neutral,after,pair,notes,reason:'Compare the peak before keeping the level change.'};
}
