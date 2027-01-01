import { readInferred } from './phrase-actions';
import type { Contour } from './contour';
import { readNoteColour } from './note-colour';
import type { Note, Track } from './project';
import { patchId } from './project';
import { familyOf } from './modelling';

export interface PhraseDecision {
  id:string;
  confidence:number;
  actions?:Note['actions'];
  swell?:number;
  reason:string;
  contour?:Contour;
  noteColour?:Note['noteColour'];
  articulation?:'hammer'|'pull';
  from?:string;
  /** Keep measured treatment separate from the performance controls. */
  sample?:Contour;
}
export type StoredDecision = {id:string;choice:'written'} |
  {id:string;choice:'keep';context:string;decision:PhraseDecision};

export function noteContext(t:Track,n:Note,family=familyOf(t)){
  return JSON.stringify([patchId(t.instrument),family,n.key,n.start,n.duration,n.velocity]);
}
const measured=new Set(['impactTrim','arcBody2','arcEnd2','arcEnd3','arcEnd4','brillianceLate','sheenLate']);
const performance=new Set(['sampleAttack','sampleSustain','modelAttack','modelSustain','strike']);
const offsets=new Set(['articulation.position','articulation.contact','articulation.damping','articulation.strength',
  'hardness','damping','impact.resonance','impact.position','sustain.drive','sustain.motion','sustain.noise','sustain.shape','colour']);
const idOk=(id:unknown):id is string=>typeof id==='string'&&id.length>0&&id.length<=512;
function narrow(o:Contour,keys:Set<string>,limit:number):Contour|undefined{
  if(!o||typeof o!=='object'||Array.isArray(o))return;
  const entries=Object.entries(o);
  if(!entries.length||entries.some(([k,v])=>!keys.has(k)||!Number.isFinite(v)||Math.abs(v)>limit))return;
  return Object.fromEntries(entries);
}
function decode(raw:unknown):StoredDecision|undefined{
  const x=raw as StoredDecision;
  if(!x||!idOk(x.id))return;
  const id=x.id;
  if(x.choice==='written')return {id,choice:'written'};
  if(x.choice!=='keep'||typeof x.context!=='string'||x.context.length>512||!x.decision)return;
  const {confidence,reason,contour,sample,noteColour,articulation,from}=x.decision;
  if(x.decision.id!==id||!Number.isFinite(confidence)||confidence<0||confidence>1||
    typeof reason!=='string'||reason.length>180)return;
  const decision:PhraseDecision={id,confidence,reason};
  if(contour!==undefined&&!(decision.contour=narrow(contour,performance,1.8)))return;
  if(sample!==undefined&&!(decision.sample=narrow(sample,measured,1.2)))return;
  if(noteColour!==undefined) {
    try{ decision.noteColour=readNoteColour(noteColour); }catch{return;}
    if(!narrow(decision.noteColour.offsets,offsets,5))return;
  }
  if(articulation!==undefined){
    if((articulation!=='hammer'&&articulation!=='pull')||!idOk(from))return;
    decision.articulation=articulation;
    decision.from=from;
  }
  if(x.decision.actions){
    const actions=readInferred(x.decision.actions);
    if(!actions)return;
    decision.actions=actions;
  }
  const swell=x.decision.swell;
  if(typeof swell==='number'&&swell>0&&swell<=3)decision.swell=swell;
  if(contour||sample||noteColour||articulation||decision.actions||decision.swell)return {id,choice:'keep',context:x.context,decision};
}
export function readDecisions(raw:unknown):StoredDecision[]|undefined{
  if(!Array.isArray(raw)||!raw.length||raw.length>100000)return;
  const result:StoredDecision[]=[], seen=new Set<string>();
  for(const entry of raw){
    const row=decode(entry);
    if(!row||seen.has(row.id))continue;
    seen.add(row.id);
    result.push(row);
  }
  return result.length?result:undefined;
}

export function eligibleNote(n:Note) {
  return n.velocity>0&&!n.rebuilt&&!n.swell&&!n.protected&&!n.autoHold&&!n.autoKept&&n.articulation===undefined&&
    !n.actions&&!n.fingering&&!n.notation?.articulation&&!n.pianoBalance&&!n.contour&&
    !n.noteColour&&!n.fingerprint&&!n.excitation;
}
export function applyPhraseDecision(n:Note,d?:PhraseDecision):Note {
  if(!d||d.id!==n.id||!eligibleNote(n))return n;
  const out={...n};
  if(d.contour||d.sample)out.contour={...d.contour,...d.sample};
  if(d.noteColour)out.noteColour={profile:d.noteColour.profile,offsets:{...d.noteColour.offsets}};
  if(d.articulation)out.articulation=d.articulation;
  if(d.actions){out.actions=d.actions;out.inferredAction=d.reason;}
  if(d.swell)out.swell=d.swell;
  return out;
}
