// Open keeps the performed attack when a gate changes. Only an explicit
// choice on a marked quick stroke may replace that attack with a mute.
import { applyLinkTrial, linkTrial, type LinkLength, type LinkTrial } from './finish-links';
import { applyReturn, returnDraft, type ReturnDraft } from './return-links';
import { interpretBass } from './auto-performance';
import { keptGesture, unchangedGesture } from './kept-gesture';
import { familyOf } from './modelling';
import { gatesPreserveAttacks } from './preview-attacks';
import { DEFAULT_NOTE_VELOCITY, PPQ, type Note, type Track, type Project } from './project';
import { TempoMap } from './tempo';
import { applySlapPreview, createSlapPreview, retainSlapPreview,
  type SlapMode, type SlapPreview, type SlapSuggestion } from './slap-preview';

export type QuickTouch = 'short' | 'ring' | 'muted' | 'ghost';
type OpenChoice = Omit<SlapSuggestion,'from'|'to'> & {
  from:'slap'|'pop'|'hammer'|'pull'; to:'slap'|'pop'|'hammer'|'pull'; nextId:string; nextKey:number;
  oldDuration:number; newDuration:number; ambiguous?:boolean; runContext?:string;
};
type OpenDraft = Omit<SlapPreview,'mode'|'suggestions'> & {
  mode:'open'; quick:boolean; finish?:LinkTrial; suggestions:readonly OpenChoice[];
};
export type PhraseDraft = SlapPreview | OpenDraft | ReturnDraft;
export type PhraseMode = SlapMode | 'open' | 'return';
const step=PPQ/8;
const onGrid=(n:Note)=>Math.abs(n.start-Math.round(n.start/step)*step)<=1;

// A model-selected grip in an unchanged approval is safe. Treat manual
// fingering and every ambiguous form of expression as a boundary.
function safe(n:Note) {
  if (n.velocity!==DEFAULT_NOTE_VELOCITY || n.entryVelocity==='authored' ||
      n.entryDuration==='authored' || n.protected || n.autoHold || n.actions || n.notation ||
      n.noteColour || n.excitation || n.contour || n.fingerprint || !onGrid(n)) return false;
  if (n.autoKept) return !n.autoKept.quickMute && n.autoKept.slapGate!==undefined && !n.autoKept.pinned && unchangedGesture(n);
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

function write(t:Track, choices:readonly OpenChoice[], overrides?:ReadonlyMap<string,QuickTouch>) {
  const changes=new Map(choices.map(c=>[c.id,c]));
  return {...t,notes:t.notes.map(n=>{
    const c=changes.get(n.id);
    if(!c)return n;
    const touch=c.ambiguous && overrides?.get(n.id);
    if(touch==='muted'||touch==='ghost'){
      const dead:Note={...n,articulation:'dead',duration:touch==='ghost'?c.newDuration:n.duration};
      // Preserve the inference input for an unselected following pop.
      // Writing a plain dead articulation here could turn it into a finger.
      dead.autoKept={...keptGesture({...dead,articulation:'dead'},false),
        quickMute:true,slapGate:n.duration};
      return dead;
    }
    const updated={...n,articulation:c.from,duration:c.newDuration,
      ...(c.string!==undefined && {fingering:{string:c.string}})};
    updated.autoKept={...keptGesture(updated,false),slapGate:n.autoKept?.slapGate??n.duration};
    return updated;
  })};
}

// Derive eligible endpoints from the live timeline every time. Parked
// previews can shed approvals but may never pick up a new destination.
function openDraft(p:Project,id:string,ids:ReadonlySet<string>,prior?:OpenDraft,quick=prior?.quick??false):OpenDraft {
  const t=p.tracks.find(track=>track.id===id);
  const selection=prior?.selection??t?.notes.filter(n=>ids.has(n.id)).map(n=>n.id)??[];
  const context=t?JSON.stringify([t.instrument,t.modelling,t.articulation,t.autoPerformance,
    t.feel,t.musician,p.ensemble,p.seed,p.bpm,p.tempoChanges,p.meterChanges,p.timeSignature]):'';
  const base:OpenDraft={mode:'open',quick,trackId:id,selection,context,suggestions:[]};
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
    const seconds=tempo.secondsAt(b.start)-tempo.secondsAt(a.start);
    let ambiguous=false,runContext:string|undefined;
    if(quick){
      const prev=notes[i-1],after=notes[i+2];
      const sixteenth=(x:Note,y:Note)=>Math.abs(y.start-x.start-PPQ/4)<=2;
      if(!sixteenth(a,b)||seconds<.065-1e-9||seconds>.180000001)continue;
      if(!(prev&&safe(prev)&&sixteenth(prev,a))&&!(after&&safe(after)&&sixteenth(b,after)))continue;
      // Look through selection boundaries for leaps, never through a rest.
      ambiguous=b.key-a.key>=12 || !!(prev&&sixteenth(prev,a)&&prev.key-a.key>=12);
      // A parked choice must still have the same rhythm and neighbours.
      runContext=JSON.stringify([prev,a,b,after].map(x=>x&&[x.id,x.key,x.start,x.duration,x.velocity,
        x.fingering,x.autoKept,x.articulation,safe(x)]));
    }else if(delta<PPQ/2 || delta>PPQ || seconds>.650000001)continue;
    const from=kind(a),next=kind(b),d=decisions.get(a.id);
    if((from!=='slap'&&from!=='pop') || d?.actions || decisions.get(b.id)?.actions ||
        next==='hammer'||next==='pull'||next==='slide')continue;
    const string=(a.fingering??d?.fingering)?.string;
    const old=previous.get(a.id);
    if(prior && (!old || old.nextId!==b.id || old.nextKey!==b.key || old.target.key!==a.key ||
        old.target.start!==a.start || old.oldDuration!==a.duration || old.newDuration!==delta ||
        old.from!==from || old.string!==string || old.runContext!==runContext || !!old.ambiguous!==ambiguous))continue;
    suggestions.push({id:a.id,from,to:from,string,...(quick&&{ambiguous,runContext}),nextId:b.id,nextKey:b.key,oldDuration:a.duration,
      newDuration:delta,target:{id:a.id,start:a.start,key:a.key,duration:a.duration,velocity:a.velocity},
      reason:ambiguous?'Low stroke beside an octave leap. Keep it short unless you choose a different touch.':'Let this stroke ring until the next selected attack.'});
  }
  if(!suggestions.length)return {...base,reason:quick?'No eligible short slaps or pops in a sixteenth-note run. Select both ends of a 65–180 ms step.':'No eligible short slaps or pops. Select both ends of a gap from half a beat to one beat, up to 650 ms.'};
  const automatic=suggestions.filter(s=>!s.ambiguous);
  if(automatic.length&&!gatesPreserveAttacks(p,t,write(t,automatic),new Set(automatic.map(s=>s.id))))
    return {...base,reason:'Extending these gates would change the performance. Try a shorter selection.'};
  return {...base,suggestions};
}

export function finishDraft(p:Project,id:string,selection:ReadonlySet<string>,length:LinkLength):OpenDraft {
  const d=linkTrial(p,id,selection,length);
  return {mode:'open',trackId:id,selection:d.selection,quick:false,finish:d,context:d.context,
    reason:d.reason,suggestions:d.choices.map(c=>({id:c.id,from:c.from,to:c.from,target:c.target,
      nextId:c.nextId,nextKey:c.nextKey,oldDuration:c.before,newDuration:c.after,
      reason:'Let the connected pitch ring longer without changing its attack.'}))};
}

export function createPhraseDraft(p:Project,id:string,selection:ReadonlySet<string>,mode:PhraseMode,quick=false):PhraseDraft {
  if(mode==='return')return returnDraft(p,id,selection);
  return mode==='open'?openDraft(p,id,selection,undefined,quick):createSlapPreview(p,id,selection,mode);
}
export function retainPhraseDraft(draft:PhraseDraft,p:Project):PhraseDraft {
  if(draft.mode==='return')return draft.context===JSON.stringify(p)?draft:
    {...draft,blocked:[],suggestions:[],reason:'The performance changed. Choose Linked turns again.'};
  if(draft.mode!=='open')return retainSlapPreview(draft,p);
  if(draft.finish){
    if(draft.context===JSON.stringify(p))return draft;
    return {...draft,suggestions:[],finish:{...draft.finish,choices:[]},reason:'The performance changed. Choose Finish links again to check the new phrase.'};
  }
  return draft.suggestions.length?openDraft(p,draft.trackId,new Set(draft.selection),draft):draft;
}
export function applyPhraseDraft(p:Project,draft:PhraseDraft,approved?:ReadonlySet<string>,overrides?:ReadonlyMap<string,QuickTouch>):Project {
  if(draft.mode==='return')return applyReturn(p,draft,approved);
  if(draft.mode!=='open')return applySlapPreview(p,draft,approved);
  if(draft.finish)return applyLinkTrial(p,draft.finish,approved);
  const t=p.tracks.find(t=>t.id===draft.trackId);
  if(!t||!draft.suggestions.length||approved?.size===0)return p;
  const fresh=openDraft(p,t.id,new Set(draft.selection),draft);
  // Checking all suggestions cannot turn an octave leap into evidence for
  // a mute. A separate per-note decision is always required on these rows.
  const choices=fresh.suggestions.filter(c=>{
    if(approved&&!approved.has(c.id))return false;
    if(!c.ambiguous)return true;
    const touch=overrides?.get(c.id);
    return touch==='ring'||touch==='muted'||touch==='ghost';
  });
  if(!choices.length)return p;
  const edited=write(t,choices,overrides);
  const muted=new Set(choices.filter(c=>c.ambiguous&&overrides?.get(c.id)!=='ring').map(c=>c.id));
  if(!gatesPreserveAttacks(p,t,edited,new Set(choices.map(s=>s.id)),muted))return p;
  return {...p,tracks:p.tracks.map(track=>track===t?edited:track)};
}

// Use the exact same quick-run planner for automatic batch trials. Omit
// ambiguous strokes entirely so a bulk approval can only change lengths.
export function shortRunChoices(p:Project,id:string,ids:ReadonlySet<string>):OpenDraft {
  const d=openDraft(p,id,ids,undefined,true);
  return {...d,suggestions:d.suggestions.filter(s=>!s.ambiguous)};
}
export function keepShortRun(p:Project,draft:OpenDraft,approved?:ReadonlySet<string>):Project {
  return draft.quick?applyPhraseDraft(p,draft,approved):p;
}
