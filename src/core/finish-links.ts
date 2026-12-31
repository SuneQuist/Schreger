// Lengthen a kept Connect destination without re-interpreting the attack.
// No audition or edit runs implicitly when a project is loaded.
import { type Project, type Note, type Track, DEFAULT_NOTE_VELOCITY, PPQ } from './project';
import { unchangedGesture } from './kept-gesture';
import { sameAttack, previewAttacks, sampled, type PreviewAttacks } from './preview-attacks';
import { TempoMap } from './tempo';
import { familyOf } from './modelling';

export type LinkLength='threeQuarters'|'breath'|'full';
type LinkChoice={
  readonly id:string;
  readonly from:'hammer'|'pull';
  readonly before:number;
  readonly after:number;
  readonly nextId:string;
  readonly nextKey:number;
  readonly cue?:{at:number;next:number};
  readonly target:Pick<Note,'id'|'start'|'velocity'|'key'|'duration'>;
};
export interface LinkTrial {
  readonly track:string;
  readonly selection:readonly string[];
  readonly length:LinkLength;
  readonly choices:readonly LinkChoice[];
  readonly context:string;
  readonly reason?:string;
}

function safe(n:Note){
  return n.entryDuration!=='authored'&&n.entryVelocity!=='authored'&&
    n.velocity===DEFAULT_NOTE_VELOCITY&&!n.actions&&!n.notation&&!n.noteColour&&
    !n.protected&&!n.autoHold&&!n.excitation&&!n.fingerprint&&!n.contour&&
    (!n.autoKept ? !n.articulation&&!n.fingering :
      n.autoKept.slapGate!==undefined&&!n.autoKept.pinned&&!n.autoKept.quickMute&&unchangedGesture(n));
}

function change(t:Track,c:readonly LinkChoice[]):Track{
  const byId=new Map(c.map(x=>[x.id,x.after]));
  return {...t,notes:t.notes.map(n=>{
    const d=byId.get(n.id);
    // Keep the click length in slapGate for inference and the ensemble.
    if(d===undefined||!n.autoKept)return n;
    return {...n,duration:d,autoKept:{...n.autoKept,duration:d,heldLink:true as const}};
  })};
}

// Check the final plan for the exact approval subset. Only the duration
// of a checked stroke may differ, including on expressive profiles.
function preserves(p:Project,t:Track,choices:readonly LinkChoice[],before:PreviewAttacks){
  const edited=change(t,choices),allowed=new Set(choices.map(x=>x.id));
  const after=previewAttacks(p,edited);
  if(before.size!==after.size)return false;
  for(const [id,attacks]of before){
    const b=after.get(id),approved=allowed.has(id);
    if(!b||b.length!==attacks.length||attacks.some((x,i)=>{
      const actual=b[i].event;
      if(!sameAttack(x,b[i],approved))return true;
      if(!approved)return JSON.stringify(x.event)!==JSON.stringify(actual);
      if(!actual.stroke||!x.event.stroke)return true;
      return JSON.stringify(x.event)!==JSON.stringify({...actual,stroke:{...actual.stroke,duration:x.event.stroke.duration}});
    }))return false;
  }
  return true;
}

function compute(p:Project,id:string,ids:ReadonlySet<string>,length:LinkLength,checked?:ReadonlySet<string>,context=JSON.stringify(p)):LinkTrial{
  const t=p.tracks.find(x=>x.id===id);
  const base:LinkTrial={track:id,selection:[...ids],length,choices:[],context};
  if(!t||familyOf(t)!=='bass'||!t.autoPerformance?.enabled||t.instrument.isDrum||
    t.sections||t.variation||t.sound.repetition.voices!==1||
    (t.articulation&&(!t.articulation.enabled||!t.articulation.blend)))
    return {...base,reason:'Finish links needs one bass preset, Auto Performance and a source line without arrangement sections.'};
  const ns=[...t.notes].sort((a,b)=>a.start-b.start);
  if(ns.some((n,i)=>n.notation?.voice!==undefined||i>0&&n.start<ns[i-1].start+ns[i-1].duration))
    return {...base,reason:'Finish links needs a single line without overlapping voices.'};
  const time=new TempoMap(p);
  const choices:LinkChoice[]=[];
  try {
    let view:PreviewAttacks|undefined;
    for(let i=1;i<ns.length-1;i++){
      const a=ns[i-1],n=ns[i],b=ns[i+1];
      if(checked&&!checked.has(n.id))continue;
      if(![a,n,b].every(v=>ids.has(v.id)&&safe(v)))continue;
      if(!n.autoKept||!a.autoKept||n.autoKept.slapGate!==n.duration||
          !n.fingering||n.fingering.string!==a.fingering?.string||
          (n.articulation!=='hammer'&&n.articulation!=='pull')||
          (a.articulation!=='slap'&&a.articulation!=='pop'))continue;
      const to=b.start-n.start,ms=1000*(time.secondsAt(b.start)-time.secondsAt(n.start));
      if(Math.abs(to-PPQ/4)>2||Math.abs(n.duration-PPQ/8)>1||
         Math.abs(n.start-a.start-PPQ/4)>2||a.start+a.duration!==n.start||
         ms<65-1e-6||ms>180.000001)continue;
      view??=previewAttacks(p,t);
      const e=view.get(n.id);
      if(!e?.length||e.some(x=>x.from?.id!==a.id||sampled(x.event)||x.event.stroke?.kind!==n.articulation))continue;
      const after=length==='full'?to:length==='breath'?
        Math.round(time.tickAt(time.secondsAt(b.start)-.010))-n.start:Math.round(.75*to);
      const {id,key,velocity,start,duration}=n;
      // Collect the performed clock while validating. Never infer attack
      // times from the grid when an expressive profile can move a stroke.
      const following=view.get(b.id);
      const cue=e.length===1&&following?.length===1
        ?{at:e[0].event.time,next:following[0].event.time}:undefined;
      if(after>duration&&after<=to)choices.push({id,before:duration,after,from:n.articulation,cue,
        nextId:b.id,nextKey:b.key,target:{id,key,velocity,start,duration}});
    }
    if(!choices.length||!view)return {...base,reason:'Keep a short hammer-on or pull-off in Connect first. Select its launch, the linked note and the next attack in a sixteenth-note run.'};
    if(!preserves(p,t,choices,view))return {...base,reason:'A longer ending would change another attack. Try a shorter selection or enable Keep timing when notes ring.'};
    return {...base,choices};
  }catch{
    // Reject the edit if channel or plan limits prevent complete validation.
    return {...base,reason:'The full performance could not be checked. Try a shorter passage.'};
  }
}
export function linkTrial(p:Project,id:string,ids:ReadonlySet<string>,length:LinkLength='full'):LinkTrial{
  return compute(p,id,ids,length);
}
export function applyLinkTrial(p:Project,d:LinkTrial,checked?:ReadonlySet<string>):Project{
  if(!d.choices.length||checked?.size===0||d.context!==JSON.stringify(p))return p;
  const approved=d.choices.filter(c=>!checked||checked.has(c.id));
  if(!approved.length)return p;
  // The snapshot was just compared synchronously. Replan the exact subset
  // with the current project without serializing the same score twice.
  const fresh=compute(p,d.track,new Set(d.selection),d.length,new Set(approved.map(c=>c.id)),d.context);
  if(fresh.choices.length!==approved.length||fresh.choices.some((v,i)=>v.id!==approved[i].id||v.after!==approved[i].after))return p;
  return {...p,tracks:p.tracks.map(t=>t.id===d.track?change(t,fresh.choices):t)};
}
