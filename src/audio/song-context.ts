import { renderTrackSections } from '../core/arrangement-render';
import { isFretted } from '../core/families';
import { performanceSnapshot } from '../core/interpretation';
import { familyOf, modelTuning } from '../core/modelling';
import { audibleTracks, patchId, type Project, type Track } from '../core/project';
import { TempoMap } from '../core/tempo';
import { compareSpectrum, describeSpectrum } from './match-spectrum';
import { compareWave, matchBandwidth, onRenderGrid } from './match-wave';
import { analyse, auditionInfo, auditionProject, type Clip, type Excerpt } from './reference';
import { strokeKind } from './articulation';
import { stringLayout } from './string-layout';

// A pitch probe has no neighbours. Freeze the interpretation of the complete
// source before isolating notes, including implicit string choices. Keep an
// independent, uncut song for the second check: links, tails, other players,
// sections, buses and the master can all change what reaches the output.
export function songSessions(score:Project,track:Track,q:Excerpt) {
  const phrase={...score,tracks:score.tracks.map(t=>t.id===track.id?track:t)};
  if(!audibleTracks(phrase).includes(track) ||
    !track.solo && phrase.audioTracks?.some(t=>t.solo&&!t.muted))return;
  const tempo=new TempoMap(score);
  const snapshot=performanceSnapshot(track,score);
  const ids=new Set(q.selection);
  let notes=snapshot.notes.filter(n=>n.velocity && ids.has(n.id));
  const inferred=q.mode==='pitch'&&!ids.size;
  if(inferred) {
    // When no selection exists, prefer a played strike close in velocity.
    const delta=(v:number)=>Math.abs(v-q.velocity);
    notes=snapshot.notes.filter(n=>n.velocity && n.key===q.key)
      .sort((a,b)=>delta(a.velocity)-delta(b.velocity)||a.start-b.start).slice(0,1);
  } else if(q.mode==='passage') {
    notes=snapshot.notes.filter(n=>{
      const at=tempo.secondsAt(n.start);
      return n.velocity && at>=q.start && at<q.start+q.seconds;
    });
  }
  if(!notes.length)return;
  notes.sort((a,b)=>a.start-b.start);
  const first=notes[0];
  const placements=renderTrackSections(snapshot).flatMap(r=>r.track.notes);
  const placed=placements.filter(n=>n.id===first.id).sort((a,b)=>a.start-b.start)[0];
  if(!placed)return;
  const start=tempo.secondsAt(placed.start);
  const selected=auditionProject(score,snapshot,{...q,mode:'notes',path:'current',
    selection:notes.map(n=>n.id),projectTiming:true});
  const byId=new Map(notes.map(n=>[n.id,n]));
  const strings=isFretted(familyOf(snapshot))?modelTuning(snapshot):[];
  const layout=strings.length?stringLayout(snapshot,placements,tempo):undefined;
  const fingering=new Map<string,number>();
  for(const n of placements) {
    if(!byId.has(n.id)||n.start<placed.start||fingering.has(n.id))continue;
    const pos=layout?.get(n);
    if(pos && pos.string<strings.length)fingering.set(n.id,pos.string);
  }
  // An excerpt length is a measurement window, never a new note-off.
  selected.tracks[0].notes=selected.tracks[0].notes.map(n=>{
    const string=fingering.get(n.id);
    return {...n,duration:byId.get(n.id)!.duration,
      ...(!n.fingering && string!==undefined && {fingering:{string}})};
  });
  const details={
    preview:auditionInfo(auditionProject(score,track,q)),
    selected:auditionInfo(selected,{trackId:track.id,noteId:first.id,at:0}),
    scheduled:auditionInfo(phrase,{trackId:track.id,noteId:first.id,at:start})
  };
  // Preserve all preceding tails in short examples. Further into a song,
  // use the transport seek path, leaving two seconds to warm up the mix.
  const seek=start>8?start-2:0;
  const offset=start-seek;
  // The target must be explicit and homogeneous. A nearest-velocity guess
  // or a mixed selection should never decide how other gestures will sound.
  const kind=strokeKind(first);
  // A repeated pitch can take a different turn in a cropped round robin.
  // Never offer a gesture on the primary if the selected strike bypasses it.
  const primary=patchId(track.instrument);
  const samePreset=Object.values(details).every(hit=>hit.presetId===primary);
  const gesture=samePreset && !inferred && kind!=='normal' && details.selected.open!==undefined &&
    details.scheduled.open!==undefined && notes.every(n=>!n.protected && strokeKind(n)===kind)
    ? kind : undefined;
  return {phrase,selected,details,gesture,seek,offset,start,seconds:offset+q.seconds+.45,
    tick:placed.start,inferred,count:selected.tracks[0].notes.length};
}

type Hit=ReturnType<typeof auditionInfo>;
export function changedSettings(a:Hit,b:Hit) {
  return [
    a.key!==b.key && 'pitch',
    (a.preset!==b.preset || a.presetId!==b.presetId) && 'preset',
    a.technique!==b.technique && 'gesture',
    a.blend!==b.blend && 'blend',
    (a.velocity!==b.velocity||a.writtenVelocity!==b.writtenVelocity) && 'velocity',
    Math.abs((a.durationMs??0)-(b.durationMs??0))>.01 && 'gate',
    (a.fret!==b.fret || a.open!==b.open) && 'fingering',
    a.vibration!==b.vibration && 'vibration',
    a.performanceSeed!==b.performanceSeed && 'seed',
    a.stages!==b.stages && 'processing'
  ].filter((x):x is string=>!!x);
}

// Fixed musical crop, independently rounded at the renderer's sample rate.
// Correlation uses the same bounded alignment as the regular Deep report.
export function songMeter(reference:Clip) {
  const window=[{start:0,end:reference.left.length/reference.rate}];
  const target=describeSpectrum(reference,window);
  return (input:Clip):{brightness:number;high:number;correlation:number;balance:number}=>{
    if(reference.rate!==input.rate)return songMeter(onRenderGrid(reference,input.rate))(input);
    const clip=matchBandwidth(input,reference);
    const description=clip===reference ? target : describeSpectrum(clip,window);
    const profile=description.features[0];
    const balance=compareSpectrum(target,description).balance;
    return {brightness:profile.centroidHz,high:100*profile.shares.slice(4).reduce((a,b)=>a+b,0),
      correlation:clip===reference ? 1 : compareWave(reference,clip).correlation,balance};
  };
}

function slice(clip:Clip,at:number,seconds:number):Clip {
  const first=Math.round(at*clip.rate);
  const end=first+Math.round(seconds*clip.rate);
  return {rate:clip.rate,left:clip.left.slice(first,end),right:clip.right.slice(first,end)};
}

export type SongSessions=NonNullable<ReturnType<typeof songSessions>>;
export async function checkSong(plan:SongSessions,seconds:number,meter:ReturnType<typeof songMeter>,
  render:(project:Project,seconds:number,seek:number,stage:string)=>Promise<Clip>,signal:AbortSignal) {
  signal.throwIfAborted();
  const isolated=await render(plan.selected,seconds,0,'selected notes');
  signal.throwIfAborted();
  const mix=await render(plan.phrase,plan.seconds,plan.seek,'song with pre-roll');
  signal.throwIfAborted();
  const crop=slice(mix,plan.offset,seconds);
  const pre=Math.min(.6,plan.offset,12-seconds);
  return {selected:analyse(isolated),phrase:analyse(slice(mix,plan.offset-pre,Math.min(12,pre+seconds+.45))),
    selectedMeter:meter(isolated),songMeter:meter(crop),pre,seek:plan.seek,tick:plan.tick,
    inferred:plan.inferred,count:plan.count,details:plan.details};
}
export type SongCheck=Awaited<ReturnType<typeof checkSong>>;
