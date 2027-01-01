import { createNoteWindowReader, sectionSourceStart } from './arrangement-render';
import { profileFor, regionFor } from './instrument-profile';
import { familyOf } from './modelling';
import { performanceControls } from './performance-controls';
import { eligibleNote } from './phrase-decisions';
import { audibleTracks, clamp, type Note, type Project, type Track } from './project';
import { performanceEvidence, phraseAround, reconstructParts,
  type PartProposal, type PerformanceRole, type RebuildOptions } from './reconstruct-score';
import { trackOwner, type Scope } from './reconstruction';
import { guidanceFor } from './reference-guidance';
import { isSustained } from './sustained';
import type { TempoMap } from './tempo';

export type HumanStyle='automatic'|'natural'|'expressive';
export interface HumanOptions {
  style:HumanStyle;
  strength:number;
  velocity:boolean;
  articulation:boolean;
  expression:boolean;
  timing:boolean;
  length:boolean;
}
export interface HumanPart extends PartProposal {
  style:RebuildOptions['style'];
  rationale:string;
  timingCount:number;
  lengthCount:number;
  preserved?:boolean;
}

// In arrangement view, an ID can be heard many times. Locate its nearest
// placement and use the local clock, keeping only source IDs in the result.
export function phraseScope(p:Project,t:Track,anchorId:string|undefined,position:number):Set<string>{
  const at=Number.isFinite(position)?Math.max(0,position):0;
  if(!t.sections)return phraseAround(p,t,anchorId,at);
  const read=createNoteWindowReader(t.notes);
  let nearest=Infinity,matched=false,window:Note[]=[];
  for(const s of t.sections){
    const notes=read(sectionSourceStart(s),s.duration,s.start);
    for(const n of notes){
      if(!n.velocity)continue;
      const anchor=n.id===anchorId;
      if(matched&&!anchor)continue;
      const distance=Math.max(0,n.start-at,at-(n.start+n.duration)+1);
      if((anchor&&!matched)||distance<nearest){
        matched=anchor;nearest=distance;window=notes;
      }
    }
  }
  // An unplaced source selection is still editable in the instrument editor.
  if(!matched&&anchorId&&t.notes.some(n=>n.id===anchorId&&n.velocity))
    return phraseAround(p,t,anchorId,at);
  return phraseAround(p,{...t,notes:window},anchorId,at);
}

type Advice=Pick<HumanPart,'style'|'rationale'|'preserved'>;
function choose(t:Track,p:Project,role:PerformanceRole,tempo:TempoMap,o:HumanOptions,ids?:ReadonlySet<string>){
  const automatic=o.style==='automatic';
  const fallback=o.style==='automatic'?'natural':o.style;
  const skip=(rationale:string)=>({
    advice:{style:fallback,rationale,preserved:true} as Advice,
    settings:{...o,style:fallback,respect:true,strength:0} as RebuildOptions
  });
  const owner=trackOwner(p,t);
  if(owner)return skip(owner+' already shapes this part.');
  if(!(o.strength>0))return skip('Strength is at zero.');
  const notes=t.notes.filter(n=>n.velocity>0).sort((a,b)=>a.start-b.start||a.key-b.key||a.id.localeCompare(b.id));
  const selected=ids?notes.filter(n=>ids.has(n.id)):notes;
  if(!selected.length)return skip('No sounding notes here.');
  const approved=new Set(t.intelligence?.decisions?.map(d=>d.id));
  for(const d of t.reconstruction?.notes??[])approved.add(d.id);
  if(!selected.some(n=>eligibleNote(n)&&!n.writtenDynamic&&!approved.has(n.id)))
    return skip('Keep the written, protected and approved notes.');

  // A single selection must still hear its neighbours. A narrow or varied
  // performance is evidence in its own right, even when it sits on the grid.
  const context=selected.length===1?notes:selected;
  const d=performanceEvidence(context.filter(n=>!n.rebuilt&&!approved.has(n.id)));
  const f=familyOf(t);
  const repeated=d.uniform||d.clipped&&d.min>=126;
  const mechanical=d.rigid&&repeated;
  const controllers=performanceControls(t,selected);
  const strongGrid=d.uniform&&d.high&&d.rigid;
  const attacks=new Set(context.map(n=>n.start)).size;
  if(f==='synth')return skip('Keep the programmed pulse and dynamics.');
  if(automatic&&!mechanical){
    return skip(!repeated?'The existing dynamics already shape this passage.':
      'The player already varies the timing. Keep the existing phrasing.');
  }
  if(automatic&&attacks<2&&context.length<3)
    return skip('Too little phrase context to change this attack.');
  if(controllers.guarded.size===selected.length&&(!strongGrid||attacks<8||controllers.unknown))
    return skip('Existing controllers already shape this performance.');

  const preset=t.intelligence?.enabled!==false&&t.intelligence?.enhancement!==false?profileFor(t):undefined;
  const ref=t.intelligence?.enabled!==false?guidanceFor(t):undefined;
  const sustained=isSustained(f);
  let low=127,high=0,held=0,joined=0,moving=0,measured=0;
  for(const [i,n] of context.entries()){
    low=Math.min(n.key,low);high=Math.max(n.key,high);
    const start=tempo.secondsAt(n.start);
    if(tempo.secondsAt(n.start+n.duration)-start>=.45)held++;
    const prior=context[i-1];
    if(prior&&prior.start<n.start&&n.key!==prior.key&&Math.abs(n.key-prior.key)<=7&&
       Math.abs(start-tempo.secondsAt(prior.start+prior.duration))<.04)joined++;
    const region=regionFor(preset,n.key,n.velocity);
    if(preset&&preset.confidence>=.55&&region&&region.confidence>=.66){
      measured++;
      if(region.pitchSpan>=18||region.motion>.25||region.attackMs>=70)moving++;
    }
  }
  const motion=measured>=Math.min(3,context.length)&&moving*2>=measured;
  const controlled=controllers.guarded.size>0;
  const line=role==='melody'&&sustained&&attacks>=4&&attacks===context.length&&
    held*2>=attacks&&joined*2>=attacks-1&&high-low>=5;
  let style:RebuildOptions['style']=fallback;
  let rationale='';
  if(!automatic){
    rationale=style==='expressive'?'Allow more contrast at peaks and resolutions.':'Use restrained changes along the phrase.';
  }else if(controlled){
    rationale='Shape repeated strong attacks where possible. Retain the controller curves.';
  }else if(motion){
    style=strongGrid?'natural':'subtle';
    rationale='The measured preset already develops its own attack or motion. Use a lighter touch.';
  }else if(line&&(!ref||ref.dynamics>=0)){
    style='expressive';
    rationale='A connected melody with long notes has room to develop toward the peak.';
  }else if(strongGrid||d.low){
    rationale=d.low?'Lift a uniformly quiet sequence without losing its pulse.':'Restore some contrast to uniformly strong attacks.';
  }else if(role==='percussion'||role==='accompaniment'||role==='harmony'||ref&&ref.dynamics<-.3){
    style='subtle';
    rationale=ref&&ref.dynamics<-.3?'Follow the restrained dynamics in the reference.':
      role==='percussion'?'Keep the beat steady and vary repeated contacts lightly.':
      'Leave room for the lead with restrained changes to supporting voices.';
  }else{
    rationale=role==='bass'?'Shape the low line around the pulse and kick.':'Shape the phrase while retaining its register and pulse.';
  }
  const treatment=!!(t.enhancement?.enabled||t.fingerprint||t.excitation||t.contour||t.gestureTones);
  const lanes=(a:NonNullable<Track['automation']>[number])=>
    ['tone','attack','decay','release','resonance','softPedal'].includes(a.parameter)||
    ['glide','portamento','pitch'].includes(a.parameter)&&a.value!==0;
  const preserveTone=treatment||t.sound.portamento||t.sound.glide||
    t.automation?.some(lanes)||t.sections?.some(s=>s.automation?.some(lanes)||s.sound?.portamento||s.sound?.glide);
  if(preserveTone)rationale+=' Retain the existing tone and automation.';
  const settings:RebuildOptions={
    ...o,style,respect:true,strength:clamp(o.strength,0,100),
    // A selected style is permission for gesture changes. Authored velocity
    // contours still belong to the musician in every style.
    velocity:o.velocity&&mechanical,
    articulation:o.articulation&&!preserveTone,
    expression:o.expression&&!preserveTone
  };
  return {advice:{style,rationale} as Advice,settings};
}

export function planPerformance(score:Project,options:HumanOptions,scope?:Scope):HumanPart[]{
  const decisions=new Map<string,Advice>();
  // Muted and solo-excluded tracks cannot cue the audible ensemble.
  const audible=new Set(audibleTracks(score).map(t=>t.id));
  const p={...score,tracks:score.tracks.filter(t=>audible.has(t.id)||scope?.has(t.id))};
  const rows=reconstructParts(p,scope,(t,role,tempo)=>{
    const {advice,settings}=choose(t,p,role,tempo,options,scope?.get(t.id));
    decisions.set(t.id,advice);
    return settings;
  },true);
  return rows.map(({part,timingCount,lengthCount})=>{
    const advice=decisions.get(part.id)!;
    if(advice.preserved)part.reasons=[advice.rationale];
    return {...part,...advice,timingCount,lengthCount};
  });
}
