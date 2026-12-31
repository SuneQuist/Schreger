import type { Note, Project, Track } from './project';

// A written turn may have a separate, optional attack approval. Keep it
// outside the authored contour so an edit cannot leave a fixed boost behind.
export type TurnSupport = { db:number; digest:string; context:string };
export function readTurnSupport(value:unknown):TurnSupport|undefined {
  if(!value||typeof value!=='object')return;
  const {db,digest,context}=value as TurnSupport;
  if(typeof db!=='number'||!Number.isInteger(10*db)||db<1.5||db>3||
      typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest)||
      typeof context!=='string'||!context||context.length>96000)return;
  return {db,digest,context};
}

// Keep exact inputs, including the surrounding phrase. Exclude presentation,
// audition mute/solo and the approval record itself. Key order can change on load.
export function turnContext(p:Project,t:Track,id:string) {
  return JSON.stringify([id,p.seed,p.bpm,p.tempoChanges??[],p.timeSignature,p.meterChanges??[],
    p.masterVolume,p.mixEffects,p.space,p.ensemble,t.id,t.instrument,t.modelling,t.sound,t.articulation,
    t.autoPerformance,t.feel,t.musician,t.automation,t.mixEffects,t.gestureTones,t.enhancement,
    t.contour,t.excitation,t.fingerprint,t.sections,t.variation,t.notes],(k,v)=>
      k==='turnSupport'?undefined:v&&typeof v==='object'&&!Array.isArray(v)
        ? Object.fromEntries(Object.keys(v).sort().map(key=>[key,v[key]])):v);
}

export function canSupport(n:Note) {
  return n.articulation==='hammer'&&n.autoKept?.heldLink&&!n.autoKept.pinned&&!n.protected&&
    !n.autoHold&&!n.actions&&!n.notation&&!n.noteColour&&!n.contour&&!n.excitation&&!n.fingerprint&&
    !n.pianoBalance&&n.entryDuration!=='authored'&&n.entryVelocity!=='authored';
}

// Apply the ordinary 40–80 ms model contour on a private playback copy.
// Imported markers are bounded. Missing bank evidence fails closed.
export function supportedSource(p:Project,t:Track,performed:Track,bundledDigest?:string) {
  if(!t.autoPerformance?.enabled||t.sections||t.variation||p.ensemble?.enabled)return performed;
  const n=t.notes.find(n=>n.autoKept?.turnSupport);
  if(!n||!canSupport(n))return performed;
  const fit=readTurnSupport(n.autoKept?.turnSupport);
  if(!fit||fit.digest!==(t.instrument.bankId??bundledDigest)||fit.context!==turnContext(p,t,n.id))return performed;
  return {...performed,notes:performed.notes.map(v=>v.id===n.id&&!v.contour&&v.articulation==='hammer'?
    {...v,contour:{modelAttack:fit.db}}:v)};
}
