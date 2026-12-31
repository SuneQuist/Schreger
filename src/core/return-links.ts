// A deliberately narrow alternative for an approved four-note chain. Only
// the two middle strokes change. No inference runs when a score is played.
import { canSupport, readTurnSupport, turnContext } from './turn-support';
import { familyOf } from './modelling';
import { keptGesture, unchangedGesture } from './kept-gesture';
import { previewAttacks, sampled, sameAttack, sameOnset, type PreviewAttacks } from './preview-attacks';
import { DEFAULT_NOTE_VELOCITY, PPQ, type Note, type Project, type Track } from './project';
import type { SlapPreview, SlapSuggestion } from './slap-preview';

type Turn = SlapSuggestion & {
  firstId:string; sourceId:string; followingId:string;
  begin:number; last:number; end:number;
};
export type ReturnDraft = Omit<SlapPreview,'mode'|'suggestions'> & {
  mode:'return'; suggestions:readonly Turn[];
  blocked:readonly {first:string; upper:string; lower:string; following:string}[];
};

function eligible(n:Note) {
  return n.entryDuration!=='authored' && n.entryVelocity!=='authored' && n.velocity===DEFAULT_NOTE_VELOCITY &&
    n.fingering && !n.actions && !n.notation && !n.noteColour && !n.protected && !n.autoHold &&
    !n.pianoBalance && !n.excitation && !n.contour && !n.fingerprint &&
    n.autoKept?.slapGate===PPQ/8 && !n.autoKept.pinned && !n.autoKept.quickMute && unchangedGesture(n);
}
function single(events:PreviewAttacks,id:string) {
  const a=events.get(id);
  if(a?.length===1)return a[0];
}
function anchor({id,key,start,duration,velocity}:Note){return {id,key,start,duration,velocity};}

function write(t:Track,turns:readonly Turn[]) {
  const upper=new Set(turns.map(x=>x.sourceId)),lower=new Set(turns.map(x=>x.id));
  return {...t,notes:t.notes.map((n):Note=>{
    const articulation=upper.has(n.id)?'slap':lower.has(n.id)?'pull':undefined;
    if(!articulation)return n;
    const updated: Note & {articulation:'slap'|'pull'}={...n,articulation};
    updated.autoKept={...keptGesture(updated,false),slapGate:n.autoKept!.slapGate,
      ...(articulation==='pull' && {heldLink:true as const})};
    return updated;
  })};
}

// Re-plan the whole track for the requested subset. A different grip or
// changed link even outside the selection is grounds to withhold the edit.
function valid(p:Project,t:Track,turns:readonly Turn[],before:PreviewAttacks) {
  const after=previewAttacks(p,write(t,turns));
  if(before.size!==after.size || before.size!==t.notes.length)return false;
  const upper=new Set(turns.map(x=>x.sourceId)),lower=new Map(turns.map(x=>[x.id,x.sourceId]));
  for(const [id] of before){
    const a=single(before,id),b=single(after,id);
    if(!a||!b || !sameOnset(a,b) || a.event.lane!==b.event.lane || a.note.duration!==b.note.duration ||
        a.event.stroke?.duration!==b.event.stroke?.duration || a.event.stroke?.stringId!==b.event.stroke?.stringId)return false;
    if(upper.has(id)){
      if(!sampled(b.event)||b.from||b.event.stroke?.kind!=='slap')return false;
    }else if(lower.has(id)){
      if(sampled(b.event)||b.from?.id!==lower.get(id)||b.event.stroke?.kind!=='pull')return false;
    }else if(!sameAttack(a,b))return false;
  }
  return true;
}

export function returnDraft(p:Project,trackId:string,ids:ReadonlySet<string>):ReturnDraft {
  const t=p.tracks.find(x=>x.id===trackId);
  const base:ReturnDraft={mode:'return',trackId,selection:[...ids],context:JSON.stringify(p),suggestions:[],blocked:[]};
  if(!t||t.instrument.isDrum||familyOf(t)!=='bass'||!t.autoPerformance?.enabled||p.ensemble?.enabled||
      t.sections || t.variation || t.sound.repetition.voices!==1 ||
      (t.articulation && (!t.articulation.enabled || !t.articulation.blend || t.articulation.physical?.companion.enabled)))
    return {...base,reason:'Try a single bass preset with Auto Performance, string modelling and one voice.'};
  const notes=[...t.notes].sort((a,b)=>a.start-b.start);
  if(notes.some((n,i)=>n.notation?.voice!==undefined || i>0&&n.start<notes[i-1].start+notes[i-1].duration))
    return {...base,reason:'Choose a single bass line without overlapping notes.'};
  try{
    const before=previewAttacks(p,t),suggestions:Turn[]=[],blocked:ReturnDraft['blocked'][number][]=[];
    for(let i=0;i+3<notes.length;i++){
      const group=notes.slice(i,i+4),[a,b,c,d]=group;
      if(a.articulation!=='slap'||b.articulation!=='hammer'||c.articulation!=='slap'||
          !(d.articulation==='hammer'||d.articulation==='pull')||!b.autoKept?.heldLink||
          a.key!==c.key||a.key>=b.key||!group.every(x=>ids.has(x.id)&&eligible(x))||
          !group.slice(0,3).every((x,j)=>x.duration===PPQ/4&&x.start+x.duration===group[j+1].start))continue;
      const [A,B,C,D]=group.map(n=>single(before,n.id));
      if(!A||!B||!C||!D||!sampled(A.event)||sampled(B.event)||!sampled(C.event)||sampled(D.event)||
         A.from||B.from?.id!==a.id||C.from||D.from?.id!==c.id||
         ![A,B,C,D].every((x,j)=>x.event.stroke?.kind===group[j].articulation))continue;
      if(!group.every(n=>n.fingering!.string===a.fingering!.string)||
          ![B,C,D].every(x=>x.event.stroke!.stringId===A.event.stroke!.stringId)){
        blocked.push({first:a.id,upper:b.id,lower:c.id,following:d.id});
        continue;
      }
      suggestions.push({id:c.id,from:'slap',to:'pull',target:anchor(c),firstId:a.id,followingId:d.id,
        sourceId:b.id,sourceFrom:'hammer',sourceTo:'slap',launch:anchor(b),string:b.fingering!.string,
        begin:A.event.time,last:D.event.time,end:D.event.time+D.event.stroke!.duration,
        reason:'Strike the high note, pull back to the lower note and keep the following link.'});
      i+=3; // Never let one approval change another group's launch.
    }
    if(!suggestions.length)return {...base,blocked,reason:'Select an approved rise and return on one string, including the following link. Keep the full ending of the hammer-on first.'};
    if(!valid(p,t,suggestions,before))return {...base,blocked,reason:'This would change another attack. Try a smaller selection.'};
    return {...base,blocked,suggestions};
  }catch{
    return {...base,reason:'The full performance could not be checked. Try a shorter phrase.'};
  }
}

export function applyReturn(p:Project,draft:ReturnDraft,approved?:ReadonlySet<string>) {
  if(!approved?.size||!draft.suggestions.length||JSON.stringify(p)!==draft.context)return p;
  const fresh=returnDraft(p,draft.trackId,new Set(draft.selection));
  if(JSON.stringify(fresh.suggestions)!==JSON.stringify(draft.suggestions))return p;
  const selected=fresh.suggestions.filter(x=>approved.has(x.id));
  const track=p.tracks.find(t=>t.id===draft.trackId);
  if(!track||!selected.length)return p;
  try{
    if(!valid(p,track,selected,previewAttacks(p,track)))return p;
    return {...p,tracks:p.tracks.map(t=>t===track?write(t,selected):t)};
  }catch{return p;}
}

// Include the launch and the next attack even when the changed samples
// are quieter than the navigation threshold used for ordinary gate edits.
export function returnLoops(draft:ReturnDraft,ids:ReadonlySet<string>,seek:number,rate:number,frames:number){
  return draft.suggestions.flatMap(x=>{
    if(!ids.has(x.id)||x.begin<seek||x.last+.06>seek+frames/rate)return [];
    return [{following:x.followingId,at:x.last-seek,until:x.end-seek,
      from:Math.max(0,Math.floor((x.begin-seek-.14)*rate)),
      to:Math.min(frames,Math.ceil((x.end-seek+.15)*rate))}];
  });
}

// When a supported turn is revisited, recover Finish for the two reference
// renders. Rebuild only the two known roles. Never change a neighbouring
// note, erase a user contour or restore a now-ineligible gesture.
export function turnReference(p:Project,trackId:string,selection:ReadonlySet<string>) {
  const t=p.tracks.find(t=>t.id===trackId);
  if(!t)return p;
  const ns=[...t.notes].sort((a,b)=>a.start-b.start);
  const i=ns.findIndex(n=>n.autoKept?.turnSupport);
  if(i<3)return p;
  const group=ns.slice(i-3,i+1),[,b,c,d]=group;
  if(!group.every(n=>eligible(n)&&selection.has(n.id))||b.articulation!=='slap'||c.articulation!=='pull'||
      !c.autoKept?.heldLink||!canSupport(d))return p;
  const track={...t,notes:t.notes.map((n):Note=>{
    const articulation=n===b?'hammer':n===c?'slap':n===d?'hammer':undefined;
    if(!articulation)return n;
    return {...n,articulation,autoKept:{...keptGesture({...n,articulation},false),
      slapGate:PPQ/8,...(articulation==='hammer'&&{heldLink:true as const})}};
  })};
  const source={...p,tracks:p.tracks.map(other=>other===t?track:other)};
  const check=returnDraft(source,trackId,selection);
  return check.suggestions.length===1&&check.suggestions.some(x=>x.followingId===d.id)?source:p;
}

// Only one approved turn in a measured phrase. Multiple edits would change
// the comparison baseline and need to be re-auditioned together.
export function supportTurn(p:Project,draft:ReturnDraft,chosen:ReadonlySet<string>,loss:number,digest:string) {
  if(chosen.size!==1||!Number.isFinite(loss)||loss<3)return;
  const turn=draft.suggestions.find(s=>chosen.has(s.id));
  if(!turn||turn.end-turn.last<.08-1e-9)return;
  const after=applyReturn(p,draft,chosen);
  const track=after.tracks.find(t=>t.id===draft.trackId);
  if(after===p||!track||track.notes.some(n=>n.autoKept?.turnSupport)||
      track.contour?.modelAttack||track.enhancement?.enabled||track.gestureTones)return;
  const n=track.notes.find(n=>n.id===turn.followingId);
  if(!n||!canSupport(n))return;
  const events=previewAttacks(after,track);
  const hit=single(events,n.id);
  if(!hit||hit.from?.id!==turn.id||hit.event.stroke?.kind!=='hammer'||sampled(hit.event))return;
  let next=Infinity;
  for(const attacks of events.values())for(const {event} of attacks)
    if(event.time>turn.last)next=Math.min(next,event.time);
  if(next-turn.last<.08-1e-9)return;
  const support=readTurnSupport({db:Math.min(3,Math.round(loss*5)/10),digest:track.instrument.bankId??digest,
    context:turnContext(after,track,n.id)});
  if(!support)return;
  const supported={...track,notes:track.notes.map(v=>v===n?{...v,autoKept:{...v.autoKept!,turnSupport:support}}:v)};
  const score={...after,tracks:after.tracks.map(t=>t===track?supported:t)};
  return {score,db:support.db,id:n.id,next};
}
