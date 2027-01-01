import { readInferred } from './phrase-actions';
// Approvals are sparse source decisions. A repeated placement shares its
// source note. No cursor, sampler or persisted PCM belongs in this layer.
import type { Note, Project, Track } from './project';
import { patchId, songTicks } from './project';
import type { PartProposal, RebuiltNote } from './reconstruct-score';
import { eligibleNote } from './phrase-decisions';
import { readContour } from './contour';
import { readNoteColour } from './note-colour';
import { familyOf } from './modelling';
import { isFretted } from './families';
import { isSustained } from './sustained';

export function trackOwner(p:Project,t:Track) {
  if(t.autoPerformance?.enabled)return 'Bass Auto Performance';
  if(t.stringTiming||t.stringTimings?.length)return 'Approved string timing';
  if(p.ensemble?.enabled)return 'Ensemble humanization';
  if(t.musician||t.sections?.some(s=>s.musician)||t.feel)return 'Musician or Feel settings';
  if(t.variation||t.sound.repetition.voices!==1||t.sections?.some(s=>s.sound&&s.sound.repetition.voices!==1))
    return 'Alternate samples or layered voices';
  if(t.notes.some(n=>n.autoKept?.turnSupport))return 'Approved physical turn';
  return '';
}

export interface Approval extends Omit<RebuiltNote,'reason'> {
  paused?:true;
  base:[number,number,number,number];
}
export interface Reconstruction {
  version:1;
  patch:string;
  family:string;
  suspended?:boolean;
  notes:Approval[];
}
// Missing scope covers the whole arrangement. An empty set covers nothing.
// Track and note IDs are both needed for independently imported phrases.
export type Scope=ReadonlyMap<string,ReadonlySet<string>> | undefined;
const int=(n:number|undefined,min:number,max:number):n is number =>
  n!==undefined && Number.isInteger(n) && n>=min && n<=max;
function current(n:Note,d:Approval){
  const b=d.base;
  return Array.isArray(b)&&b.length===4&&b[0]===n.key&&b[1]===n.start&&b[2]===n.duration&&b[3]===n.velocity;
}

function readChange(d:RebuiltNote|Approval,n:Note,family:ReturnType<typeof familyOf>):Approval|undefined{
  const c:Approval={id:n.id,base:[n.key,n.start,n.duration,n.velocity]};
  if(int(d.velocity,1,127)&&d.velocity!==n.velocity)c.velocity=d.velocity;
  if(int(d.delay,-96,96)&&d.delay&&n.start+d.delay>=0)c.delay=d.delay;
  if(int(d.length,Math.max(1,Math.floor(.5*n.duration)),Math.ceil(1.25*n.duration))&&d.length!==n.duration)c.length=d.length;
  if(d.actions){
    const actions=readInferred(d.actions,family);
    if(!actions)return;
    const why='reason' in d?d.reason:d.inferredAction;
    c.actions=actions;
    c.inferredAction=typeof why==='string'&&why?why.slice(0,180):'Phrase gesture';
  }
  if(isFretted(family)){
    if(d.articulation && ['pick','finger','dead','palmMute','pop','slap'].includes(d.articulation))c.articulation=d.articulation;
    if(d.fingering&&int(d.fingering.string,0,11))c.fingering={string:d.fingering.string};
  }
  if(isSustained(family)&&family!=='synth'&&typeof d.swell==='number'&&d.swell>0&&d.swell<=3)c.swell=d.swell;
  try {
    if(d.contour){
      const shape=readContour(d.contour,true);
      if(shape)c.contour=shape;
    }
    if(d.noteColour)c.noteColour=readNoteColour(d.noteColour);
  } catch { return; }
  return Object.keys(c).length>2?c:undefined;
}

export function readReconstruction(raw:unknown,t:Track):Reconstruction|undefined {
  const x=raw as Reconstruction;
  if(!x||x.version!==1||x.patch!==patchId(t.instrument)||!Array.isArray(x.notes)||
      x.notes.length>20000||!x.notes.length)return;
  const family=familyOf(t);
  if(x.family!==family)return;
  const source=new Map(t.notes.map(n=>[n.id,n]));
  const rows=new Map<string,Approval>();
  for(const candidate of x.notes){
    if(!candidate||typeof candidate.id!=='string'||rows.has(candidate.id))continue;
    const n=source.get(candidate.id);
    if(!n||!current(n,candidate))continue;
    const d=readChange(candidate,n,family);
    if(d)rows.set(n.id,candidate.paused===true?{...d,paused:true}:d);
  }
  if(rows.size)return {version:1,patch:x.patch,family,...(x.suspended===true&&{suspended:true}),notes:[...rows.values()]};
}

// Remove stale approvals at the edit boundary. Returning a velocity to its
// old value later is still a user edit. Undo restores the previous snapshot.
export function pruneApprovals(t:Track):Track{
  const r=t.reconstruction;
  if(!r)return t;
  if(r.patch!==patchId(t.instrument)||r.family!==familyOf(t))return clearApprovals(t);
  const notes=new Map(t.notes.map(n=>[n.id,n]));
  const rows=r.notes.filter(d=>{
    const n=notes.get(d.id);
    return !!n&&current(n,d);
  });
  return rows.length===r.notes.length?t:rows.length?
    {...t,reconstruction:{...r,notes:rows}}:clearApprovals(t);
}

// Eligibility is checked again after loading and after every user edit.
// A velocity, pitch, start or gate edit invalidates only that approval.
export function applicable(t:Track,p:Project):Map<string,Approval>|undefined {
  const r=t.reconstruction;
  if(!r||r.suspended||r.patch!==patchId(t.instrument)||r.family!==familyOf(t)||
     trackOwner(p,t))return;
  const blocked=new Set(t.intelligence?.decisions?.map(d=>d.id));
  const byId=new Map(r.notes.map(d=>[d.id,d]));
  const end=songTicks(p);
  const controlled=t.automation?.length||t.sections?.some(s=>s.automation?.length);
  const result=new Map<string,Approval>();
  for(const n of t.notes){
    const d=byId.get(n.id);
    if(!d||d.paused||!current(n,d)||blocked.has(n.id)||!eligibleNote(n))continue;
    const at=n.start+(d.delay??0);
    if((d.delay||d.length)&&(t.sections!==undefined||controlled||at<0||at+(d.length??n.duration)>end)){
      const {delay,length,...safe}=d;
      if(Object.keys(safe).length>2)result.set(n.id,safe);
    }else result.set(n.id,d);
  }
  return result.size?result:undefined;
}

export function performedNote(n:Note,d:Approval):Note {
  const {base,id,delay,length,paused,...fields}=d;
  return {...n,...fields,start:n.start+(delay??0),duration:length??n.duration};
}

export function reconstructionTrack(t:Track,p:Project,bake=false):Track{
  const rows=applicable(t,p);
  if(!rows)return t;
  const notes=t.notes.map(n=>{
    const d=rows.get(n.id);
    if(!d)return n;
    const note=performedNote(n,d);
    if(bake){
      if(d.velocity)note.entryVelocity='authored';
      if(d.length)note.entryDuration='authored';
    }
    return note;
  });
  return {...t,notes};
}

export function approveReconstruction(p:Project,parts:readonly PartProposal[],scope?:Scope):Project{
  const proposals=new Map(parts.map(a=>[a.id,a.notes]));
  return {...p,tracks:p.tracks.map(t=>{
    const changes=proposals.get(t.id);
    if(!changes?.length||scope&&!scope.has(t.id))return t;
    const family=familyOf(t);
    const patch=patchId(t.instrument);
    const keep=t.reconstruction?.patch===patch&&t.reconstruction.family===family?t.reconstruction:undefined;
    const rows=new Map<string,Approval>();
    const targets=scope?.get(t.id);
    // Only the reviewed scope is replaced. Allow a new partial approval
    // while the rest of an older interpretation is paused in Original.
    if(targets)for(const d of keep?.notes??[])if(!targets.has(d.id))
      rows.set(d.id,keep?.suspended?{...d,paused:true}:d);
    const notes=new Map(t.notes.map(n=>[n.id,n]));
    const blocked=new Set(t.intelligence?.decisions?.map(d=>d.id));
    let added=0;
    for(const delta of changes){
      const n=notes.get(delta.id);
      if(!n||targets&&!targets.has(n.id)||!eligibleNote(n)||blocked.has(n.id))continue;
      const d=readChange(delta,n,family);
      if(d){rows.set(n.id,d);added++;}
    }
    if(!added)return t;
    const next:Track={...t,reconstruction:{version:1,patch,family,notes:[...rows.values()]}};
    const valid=applicable(next,p);
    if(!valid)return t;
    next.reconstruction!.notes=Array.from(rows.values()).flatMap(d=>{
      if(targets&&!targets.has(d.id))return [d];
      const safe=valid.get(d.id);
      return safe?[safe]:[];
    });
    return next.reconstruction!.notes.length?next:t;
  })};
}

export function withoutReconstruction(p:Project,scope?:Scope):Project{
  return {...p,tracks:p.tracks.map(t=>{
    if(!t.reconstruction||scope&&!scope.has(t.id))return t;
    return clearApprovals(t,scope?.get(t.id));
  })};
}
export function clearApprovals(t:Track,ids?:ReadonlySet<string>):Track{
  if(!t.reconstruction)return t;
  const {reconstruction,...other}=t;
  const notes=ids?reconstruction.notes.filter(d=>!ids.has(d.id)):[];
  return notes.length?{...other,reconstruction:{...reconstruction,notes}}:other;
}

// Bake only targeted rows. An automation lane would affect neighboring
// polyphonic voices, so keep the expression envelope on the individual note.
export function bakeReconstruction(p:Project,scope?:Scope,reversible=false):Project{
  return {...p,tracks:p.tracks.map(t=>{
    if(!t.reconstruction||scope&&!scope.has(t.id))return t;
    const ids=scope?.get(t.id);
    if(ids&&!ids.size)return t;
    const target=ids?{...t,reconstruction:{...t.reconstruction,notes:t.reconstruction.notes.filter(d=>ids.has(d.id))}}:t;
    const baked=reconstructionTrack(target,p,true);
    if(baked===target)return t;
    const notes=reversible?baked.notes.map((note,i)=>note===t.notes[i]?note:
      rememberRebuilt(t.notes[i],note,note.inferredAction??'Reevaluated performance')):baked.notes;
    return {...clearApprovals(t,ids),notes};
  })};
}

// Only unmarked notes may enter the review. Their original state therefore
// needs three scalar values and provenance, never a nested clone of a note.
// Geometry is stored as offsets so a later move or a paste moves both takes.
export interface RebuiltSource {
  velocity:number;
  offset:number;
  extension:number;
  entryVelocity?:Note['entryVelocity'];
  entryDuration?:Note['entryDuration'];
  reason:string;
  edited?:true;
  humanized?:true;
}
export function rememberRebuilt(before:Note,after:Note,reason:string):Note{
  return {...after,rebuilt:before.rebuilt??{
    velocity:before.velocity,offset:before.start-after.start,extension:before.duration-after.duration,
    ...(before.entryVelocity&&{entryVelocity:before.entryVelocity}),
    ...(before.entryDuration&&{entryDuration:before.entryDuration}),reason:reason.slice(0,180)
  }};
}
export function readRebuiltSource(raw:unknown,n:Note,end:number):RebuiltSource|undefined{
  const x=raw as RebuiltSource;
  if(!x||!int(x.velocity,1,127)||!int(x.offset,-96,96)||!int(x.extension,-end,end)||
     n.start+x.offset<0||n.duration+x.extension<1||n.start+x.offset+n.duration+x.extension>end||
     typeof x.reason!=='string'||x.reason.length>180)return;
  return {velocity:x.velocity,offset:x.offset,extension:x.extension,reason:x.reason,
    ...(x.edited===true&&{edited:true}),
    ...(x.humanized===true&&{humanized:true}),
    ...((x.entryVelocity==='default'||x.entryVelocity==='authored')&&{entryVelocity:x.entryVelocity}),
    ...((x.entryDuration==='default'||x.entryDuration==='authored')&&{entryDuration:x.entryDuration})};
}
export function editableRebuilt(n:Note){
  return !!n.rebuilt&&!n.rebuilt.edited&&!n.protected&&!n.autoHold&&!n.autoKept;
}
export function restoreRebuilt(t:Track,ids?:ReadonlySet<string>,includeEdited=true):Track{
  let changed=false;
  const notes=t.notes.map(n=>{
    const r=n.rebuilt;
    if(!r||n.protected||n.autoHold||n.autoKept||ids&&!ids.has(n.id)||r.edited&&!includeEdited)return n;
    const {actions,inferredAction,rebuilt,articulation,fingering,contour,noteColour,swell,entryVelocity,entryDuration,...plain}=n;
    changed=true;
    return {...plain,start:n.start+r.offset,duration:n.duration+r.extension,velocity:r.velocity,
      ...(r.entryVelocity&&{entryVelocity:r.entryVelocity}),...(r.entryDuration&&{entryDuration:r.entryDuration})};
  });
  return changed?{...t,notes}:t;
}
export function writtenForReview(p:Project,scope?:Scope):Project{
  return {...p,tracks:p.tracks.map(t=>scope&&!scope.has(t.id)?t:restoreRebuilt(t,scope?.get(t.id),false))};
}
