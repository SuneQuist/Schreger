import type { Note, Project, Track } from '../core/project';
import { fallbackTechnique, type NoteActions } from '../core/articulation';
import { applicable, bakeReconstruction, clearApprovals, performedNote, rememberRebuilt } from '../core/reconstruction';
import { eligibleNote } from '../core/phrase-decisions';
import { applyPhraseDecision, interpretPhrase, setDecisions } from '../core/phrase-performance';
import { defaultSustained, isSustained, withSustained } from '../core/sustained';
import { defaultStruck } from '../core/struck';
import { activeImpact, beginStrings, familyOf, isStruck, withImpact } from '../core/modelling';

export type ReviewChoice='keep'|'written'|'auto'|'protect'|'unprotect';
export interface NoteReview {
  project:Project;
  digest?:string;
  rate:number;
  change:(track:Track)=>boolean;
  hear:(track:Track,note:Note)=>Promise<void>;
  stop:()=>void;
}

// Only the open inspector requests a full phrase pass. Live pointer previews
// stay on the bounded path. A batch never copies a neighbour's action unless
// the user explicitly asks to apply the current gesture to the whole selection.
export function inspectPerformance({project,digest,rate}:NoteReview,t:Track) {
  const suggested=new Map(interpretPhrase(project,t,digest,rate).map(d=>[d.id,d]));
  const approved=applicable(t,project);
  const saved=new Map(t.intelligence?.decisions?.map(d=>[d.id,d.choice]));
  return (n:Note)=>{
    const row=approved?.get(n.id),decision=suggested.get(n.id),choice=saved.get(n.id);
    const played=row?performedNote(n,row):applyPhraseDecision(n,decision);
    // The sample correction follows the current bank and must never be baked.
    const editable=row?played:decision?applyPhraseDecision(n,{...decision,sample:undefined}):n;
    const source=n.protected?'Protected':n.rebuilt?.edited?'Edited':n.rebuilt?'Applied':row?'Approved':
      n.actions||n.articulation?'Written':choice==='written'?'As written':decision&&choice==='keep'?'Kept':
      decision?'Suggested':'As written';
    return {played,editable,source,decision,approved:!!row,
      reason:n.inferredAction??n.rebuilt?.reason??played.inferredAction??decision?.reason};
  };
}

export type ReviewItem=ReturnType<ReturnType<typeof inspectPerformance>>;

function materialize(n:Note,info:ReviewItem){
  if(!eligibleNote(n))return n;
  const {editable,decision,approved}=info;
  if(approved||decision?.actions||decision?.articulation||decision?.noteColour||decision?.contour||decision?.swell)
    return rememberRebuilt(n,editable,info.reason??'Kept performance');
  return n;
}

export function reviewChoice(review:NoteReview,t:Track,n:Note,info:ReviewItem,choice:ReviewChoice){
  const ids=new Set([n.id]);
  if(choice==='protect'||choice==='unprotect'){
    const protectedNote=choice==='protect';
    const current=protectedNote?materialize(n,info):n;
    const track=info.approved?clearApprovals(t,ids):t;
    return {...track,notes:track.notes.map(note=>note.id===n.id?{...current,protected:protectedNote||undefined}:note)};
  }
  if(n.protected)return t;
  return setDecisions(review.project,t,ids,choice,review.digest,review.rate);
}

// Explicit manual model use is a separate choice. Inferred gestures stay on
// the sample path until that choice is made. Never switch on a disabled model.
export function gestureVoice(t:Track,useModel:boolean){
  if(!useModel)return t;
  const family=familyOf(t);
  if(isSustained(family)&&!t.modelling?.sustained?.[family])
    return withSustained(t,defaultSustained(family));
  if(isStruck(family)&&!activeImpact(t))return withImpact(t,defaultStruck(family));
  return beginStrings(t);
}

export function editedGesture(n:Note,info:ReviewItem,actions:NoteActions,useModel:boolean,swell?:number):Note{
  const result={...info.editable,actions,articulation:fallbackTechnique(actions)};
  delete result.autoKept;
  delete result.autoHold;
  if(swell!==undefined){
    if(swell)result.swell=swell;
    else delete result.swell;
  }
  if(useModel)delete result.inferredAction;
  else result.inferredAction='Edited in Adjust note';
  if(n.rebuilt||eligibleNote(n)){
    const edited=rememberRebuilt(n,result,'Edited in Adjust note');
    if(edited.rebuilt)edited.rebuilt={...edited.rebuilt,edited:true};
    return edited;
  }
  return result;
}

export function editGestures(review:NoteReview,t:Track,targets:Note[],inspect:ReturnType<typeof inspectPerformance>,
    actions:NoteActions,useModel:boolean,swell?:number){
  const ids=new Set(targets.filter(n=>!n.protected).map(n=>n.id));
  const scope=new Map([[t.id,ids]]);
  // Legacy overlays get the same editable velocity and duration as the preview.
  const source=t.reconstruction?bakeReconstruction(review.project,scope,true).tracks.find(track=>track.id===t.id)!:t;
  const voice=gestureVoice(clearApprovals(source,ids),useModel);
  const decisions=voice.intelligence?.decisions?.filter(d=>!ids.has(d.id));
  const before=new Map(targets.map(n=>[n.id,n]));
  return {...voice,
    ...(voice.intelligence?.decisions&&{intelligence:{...voice.intelligence,decisions:decisions?.length?decisions:undefined}}),
    notes:voice.notes.map(n=>{
      if(!ids.has(n.id))return n;
      const info=inspect(before.get(n.id)!);
      return editedGesture(n,info.approved?{...info,editable:n}:info,actions,useModel,swell);
    })};
}
