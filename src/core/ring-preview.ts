// Open is a duration-only preview on the current source, including a saved
// Connect take. It never feeds longer gates back into gesture inference.
import { interpretBass } from './auto-performance';
import { keptGesture, unchangedGesture } from './kept-gesture';
import { familyOf } from './modelling';
import { gatesPreserveAttacks } from './preview-attacks';
import { DEFAULT_NOTE_VELOCITY, PPQ, type Note, type Track, type Project } from './project';
import { TempoMap } from './tempo';
import { applySlapPreview, createSlapPreview, retainSlapPreview,
  type SlapMode, type SlapPreview, type SlapSuggestion } from './slap-preview';

type OpenChoice = Omit<SlapSuggestion,'from'|'to'> & {
  from:'slap'|'pop'; to:'slap'|'pop'; nextId:string; nextKey:number;
  oldDuration:number; newDuration:number;
};
type OpenDraft = Omit<SlapPreview,'mode'|'suggestions'> & {
  mode:'open'; suggestions:readonly OpenChoice[];
};
export type PhraseDraft = SlapPreview | OpenDraft;
export type PhraseMode = SlapMode | 'open';
const step=PPQ/8;
const onGrid=(n:Note)=>Math.abs(n.start-Math.round(n.start/step)*step)<=1;

// A model-selected grip in an unchanged approval is safe. Treat manual
// fingering and every ambiguous form of expression as a boundary.
function safe(n:Note) {
  if (n.velocity!==DEFAULT_NOTE_VELOCITY || n.entryVelocity==='authored' ||
      n.entryDuration==='authored' || n.protected || n.autoHold || n.actions || n.notation ||
      n.noteColour || n.excitation || n.contour || n.fingerprint || !onGrid(n)) return false;
  if (n.autoKept) return n.autoKept.slapGate!==undefined && !n.autoKept.pinned && unchangedGesture(n);
  return !n.articulation && !n.fingering;
}

function reason(t:Track|undefined) {
  if (!t || familyOf(t)!=='bass' || t.instrument.isDrum || !t.autoPerformance?.enabled)
    return 'Open needs Auto Performance on a bass track.';
  if (t.sections!==undefined) return 'Open works on a source line without arrangement sections.';
  if (t.variation || t.sound.repetition.voices!==1)
    return 'Open needs a single preset with one repetition voice.';
  if (t.articulation && (!t.articulation.enabled || !t.articulation.blend))
    return 'Enable the bass model and raise its blend to hear Open.';
}

function write(t:Track, choices:readonly OpenChoice[]) {
  const changes=new Map(choices.map(c=>[c.id,c]));
  return {...t,notes:t.notes.map(n=>{
    const c=changes.get(n.id);
    if(!c)return n;
    const updated={...n,articulation:c.from,duration:c.newDuration,
      ...(c.string!==undefined && {fingering:{string:c.string}})};
    updated.autoKept={...keptGesture(updated,false),slapGate:n.autoKept?.slapGate??n.duration};
    return updated;
  })};
}

// Derive eligible endpoints from the live timeline every time. Parked
// previews can shed approvals but may never pick up a new destination.
function openDraft(p:Project,id:string,ids:ReadonlySet<string>,prior?:OpenDraft):OpenDraft {
  const t=p.tracks.find(track=>track.id===id);
  const selection=prior?.selection??t?.notes.filter(n=>ids.has(n.id)).map(n=>n.id)??[];
  const context=t?JSON.stringify([t.instrument,t.modelling,t.articulation,t.autoPerformance,
    t.feel,t.musician,p.seed,p.bpm,p.tempoChanges,p.meterChanges,p.timeSignature]):'';
  const base:OpenDraft={mode:'open',trackId:id,selection,context,suggestions:[]};
  const blocked=reason(t);
  if(!t||blocked||selection.length<2)return {...base,reason:blocked??'Select at least two bass notes.'};
  if(prior&&prior.context!==context)return {...prior,suggestions:[],reason:'The track or timing changed. Choose Open again.'};
  const notes=[...t.notes].sort((a,b)=>a.start-b.start);
  if(notes.some((n,i)=>n.notation?.voice!==undefined||i>0&&n.start<notes[i-1].start+notes[i-1].duration))
    return {...base,reason:'Open needs a single bass line without overlapping voices.'};
  const decisions=interpretBass(t,p),tempo=new TempoMap(p);
  const kind=(n:Note)=>n.articulation??decisions.get(n.id)?.articulation;
  const previous=new Map(prior?.suggestions.map(c=>[c.id,c]));
  const suggestions:OpenChoice[]=[];
  for(let i=0;i<notes.length-1;i++){
    const a=notes[i],b=notes[i+1];
    if(!ids.has(a.id)||!ids.has(b.id)||!safe(a)||!safe(b)||Math.abs(a.duration-step)>1)continue;
    const delta=b.start-a.start;
    if(delta<PPQ/2 || delta>PPQ || tempo.secondsAt(b.start)-tempo.secondsAt(a.start)>.650000001)continue;
    const from=kind(a),next=kind(b),d=decisions.get(a.id);
    if((from!=='slap'&&from!=='pop') || d?.actions || decisions.get(b.id)?.actions ||
        next==='hammer'||next==='pull'||next==='slide')continue;
    const string=(a.fingering??d?.fingering)?.string;
    const old=previous.get(a.id);
    if(prior && (!old || old.nextId!==b.id || old.nextKey!==b.key || old.target.key!==a.key ||
        old.target.start!==a.start || old.oldDuration!==a.duration || old.newDuration!==delta ||
        old.from!==from || old.string!==string))continue;
    suggestions.push({id:a.id,from,to:from,string,nextId:b.id,nextKey:b.key,oldDuration:a.duration,
      newDuration:delta,target:{id:a.id,start:a.start,key:a.key,duration:a.duration,velocity:a.velocity},
      reason:'Let this stroke ring until the next selected attack.'});
  }
  if(!suggestions.length)return {...base,reason:'No eligible short slaps or pops. Select both ends of a gap from half a beat to one beat, up to 650 ms.'};
  if(!gatesPreserveAttacks(p,t,write(t,suggestions),new Set(suggestions.map(s=>s.id))))
    return {...base,reason:'Extending these gates would change the performance. Try a shorter selection.'};
  return {...base,suggestions};
}

export function createPhraseDraft(p:Project,id:string,selection:ReadonlySet<string>,mode:PhraseMode):PhraseDraft {
  return mode==='open'?openDraft(p,id,selection):createSlapPreview(p,id,selection,mode);
}
export function retainPhraseDraft(draft:PhraseDraft,p:Project):PhraseDraft {
  if(draft.mode!=='open')return retainSlapPreview(draft,p);
  return draft.suggestions.length?openDraft(p,draft.trackId,new Set(draft.selection),draft):draft;
}
export function applyPhraseDraft(p:Project,draft:PhraseDraft,approved?:ReadonlySet<string>):Project {
  if(draft.mode!=='open')return applySlapPreview(p,draft,approved);
  const t=p.tracks.find(t=>t.id===draft.trackId);
  if(!t||!draft.suggestions.length||approved?.size===0)return p;
  const fresh=openDraft(p,t.id,new Set(draft.selection),draft);
  const choices=fresh.suggestions.filter(c=>!approved||approved.has(c.id));
  if(!choices.length)return p;
  const edited=write(t,choices);
  if(choices.length!==fresh.suggestions.length &&
      !gatesPreserveAttacks(p,t,edited,new Set(choices.map(s=>s.id))))return p;
  return {...p,tracks:p.tracks.map(track=>track===t?edited:track)};
}
