// Judge the audible time window, not the mere presence of MIDI messages.
// Stored automation is never simplified, moved or removed by this analysis.
import { DEFAULT_VOLUME_CONTROL, sortedPoints, transitionValue, type AutomationPoint, type ImportedSound } from './automation';
import { createNoteWindowReader, sectionSourceStart } from './arrangement-render';
import type { Note, Track } from './project';

const controls=['expression','modulation','pressure','volume'] as const;
type State='none'|'setup'|'fixed'|'moving'|'unknown';
const active=(state:State)=>state==='fixed'||state==='moving'||state==='unknown';

// Build each lane once. The next *different* value is indexed so that even
// repeated placements of a dense stream of identical points are inexpensive.
function index(points:AutomationPoint[]){
  const relevant=points.filter(p=>controls.some(c=>c===p.parameter));
  if(relevant.some(p=>!Number.isFinite(p.value)||!Number.isFinite(p.tick)))return;
  const ordered=sortedPoints(relevant);
  return controls.map(parameter=>{
    const lane=ordered.filter(p=>p.parameter===parameter);
    const next=new Uint32Array(lane.length);
    for(let i=lane.length-1;i>=0;i--)
      next[i]=lane[i+1]?.value===lane[i].value?next[i+1]:i+1;
    return {parameter,lane,next};
  });
}
function inspect(lanes:ReturnType<typeof index>,sound:ImportedSound,notes:Note[]):State{
  if(!lanes)return 'unknown';
  if(!notes.length)return 'none';
  let start=Infinity,end=0;
  for(const n of notes){start=Math.min(start,n.start);end=Math.max(end,n.start+n.duration);}
  let state:State='none';
  for(const {lane,parameter,next} of lanes){
    if(!lane.length)continue;
    const base=parameter==='volume'?sound.volumeControlBase??DEFAULT_VOLUME_CONTROL:parameter==='expression'?100:0;
    let lo=0,hi=lane.length;
    while(lo<hi){
      const mid=(lo+hi)>>>1;
      if(lane[mid].tick<=start)lo=mid+1;else hi=mid;
    }
    const before=lane[lo-1],after=lane[lo];
    const value=before?.value??base,tick=before?.tick??0;
    const atStart=after?transitionValue(value,after,(start-tick)/(after.tick-tick)):value;
    // A continuous segment can start inside the excerpt even when its
    // destination is after the last release. A step at that release cannot.
    const change=after?.value===atStart?next[lo]:lo;
    if(change<lane.length&&(lane[change].tick<end||
        (lane[change].curve!=='step'&&(lane[change-1]?.tick??0)<end)))return 'moving';
    if(parameter!=='volume'&&atStart!==base)state='fixed';
    else if(state==='none')state='setup';
  }
  return state;
}
export function importedPerformance(points:AutomationPoint[],sound:ImportedSound,notes:Note[]){
  return active(inspect(index(points),sound,notes));
}

export function performanceControls(t:Track,notes:Note[]){
  const guarded=new Set<string>();
  const cache=new Map<AutomationPoint[],ReturnType<typeof index>>();
  let moving=false,unknown=false,setup=false;
  function collect(points:AutomationPoint[]|undefined,sound:ImportedSound,window:Note[]){
    if(!points?.length||!window.length)return;
    if(!cache.has(points))cache.set(points,index(points));
    const state=inspect(cache.get(points),sound,window);
    if(state==='setup')setup=true;
    if(state==='moving')moving=true;
    if(state==='unknown')unknown=true;
    if(active(state))for(const n of window)guarded.add(n.id);
  }
  if(t.sections?.length&&t.sections.some(s=>s.automation!==undefined||t.automation?.length)){
    const read=createNoteWindowReader(notes);
    for(const s of t.sections){
      const start=sectionSourceStart(s);
      collect(s.automation??t.automation,s.sound??t.sound,read(start,s.duration,start));
    }
  }else collect(t.automation,t.sound,notes);
  // RC64 stamped every note on a channel, including setup-only channels.
  // A selective marking (or one copied without its lane) is still evidence.
  // A complete imported passage can also be selected after insertion among
  // unrelated notes. Never infer a blanket stamp from one marked note.
  const blanket=notes.length>1&&notes.every(n=>n.writtenControl);
  const explained=blanket&&!!t.automation?.some(p=>p.parameter==='expression'||p.parameter==='pressure'||p.parameter==='modulation'||p.parameter==='volume');
  if(blanket&&!explained)for(const n of notes)guarded.add(n.id);
  return {guarded,moving,unknown,setup,blanket};
}
