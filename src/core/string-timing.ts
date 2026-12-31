import type { Note, Project, Track } from './project';

// One explicitly accepted decision per note. The context is compared by exact
// value. No timing is inferred for another velocity, sample, seed or phrase.
export interface StringTiming {
  version:1; digest:string; rate:number; note:string; frames48:number;
  low:number; high:number; context:string;
}
export function readStringTiming(value:unknown):StringTiming|undefined {
  if(!value||typeof value!=='object')return;
  const {version,digest,rate,note,frames48,low,high,context}=value as StringTiming;
  if(version!==1||typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest)||
    !Number.isInteger(rate)||rate<8000||rate>192000||typeof note!=='string'||!note||note.length>256||
    ![25,50,75,100,125,150,175,200].includes(frames48)||!Number.isInteger(low)||!Number.isInteger(high)||
    low<1||high>127||high-low<2||typeof context!=='string'||context.length>24000||!context)return;
  return {version,digest,rate,note,frames48,low,high,context};
}
export function timingContext(p:Project,t:Track) {
  // Ignore object insertion order, editor state, routing flags and the fit itself.
  return JSON.stringify([p.seed,p.bpm,p.tempoChanges??[],p.masterVolume,t.id,t.instrument,
    t.articulation,t.modelling,t.sound,t.notes],(_,v)=>v && typeof v==='object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
}
export function timingAllowed(p:Project,t:Track) {
  const a=t.articulation;
  return t.notes.length>0&&t.notes.length<=80&&a?.enabled&&a.blend>0&&a.blend<=75&&
    a.physical?.enabled&&a.physical.presetFirst&&!a.physical.companion.enabled&&
    !p.ensemble?.enabled&&!p.space?.enabled&&!p.mixEffects&&!t.mixEffects&&!t.sections&&!t.variation&&
    !t.gestureTones&&!t.fingerprint&&!t.contour&&!t.excitation&&!t.autoPerformance?.enabled&&
    !t.feel&&!t.musician&&!t.automation?.length&&!t.enhancement?.enabled&&!t.sound.pitch&&
    !t.sound.glide&&!t.sound.portamento&&!t.sound.softPedal&&t.sound.repetition.voices===1&&
    !t.sound.echo&&!t.sound.chorus;
}
export function plainTimingNote(n:Note) {
  return n.velocity>0&&!n.protected&&!n.autoHold&&!n.autoKept&&n.articulation===undefined&&
    !n.actions&&!n.fingering&&!n.notation?.articulation&&!n.noteColour&&!n.excitation&&
    !n.fingerprint&&!n.contour&&!n.pianoBalance;
}
// Keep the first decision in the RC62 field. Additional notes share the
// identical, unmodified bank, rate and canonical playback context.
export type StringDecision=Pick<StringTiming,'note'|'frames48'|'low'|'high'>;
export function readDecisions(first:StringTiming,value:unknown) {
  if(!Array.isArray(value)||!value.length||value.length>11)return;
  const seen=new Set([first.note]), result:StringDecision[]=[];
  for(const entry of value){
    if(!entry||typeof entry!=='object')return;
    const {note,frames48,low,high}=entry;
    if(seen.has(note)||!readStringTiming({...first,note,frames48,low,high}))return;
    seen.add(note);
    result.push({note,frames48,low,high});
  }
  return result;
}
export function withTimings(track:Track,decisions:StringTiming[]):Track {
  const [stringTiming,...others]=decisions;
  const stringTimings=stringTiming&&readDecisions(stringTiming,others);
  if(others.length&&(!stringTimings||others.some(row=>row.digest!==stringTiming.digest||
      row.rate!==stringTiming.rate||row.context!==stringTiming.context)))
    throw Error('Each note needs a separate decision from the same phrase check.');
  return {...track,stringTiming,stringTimings};
}
export function activeTimings(p:Project,t:Track,bundledDigest?:string) {
  const first=readStringTiming(t.stringTiming), result=new Map<string,StringTiming>();
  if(!first||first.digest!==(t.instrument.bankId??bundledDigest)||!timingAllowed(p,t)||
    first.context!==timingContext(p,t))return result;
  const extras=readDecisions(first,t.stringTimings)??[];
  for(const row of [first,...extras]){
    const f={...first,...row},n=t.notes.find(n=>n.id===f.note);
    if(!n||!plainTimingNote(n)||n.performanceStart!==undefined||n.velocity<f.low||n.velocity>f.high||
      t.notes.some(o=>o!==n&&(n.id===o.id||(o.start<n.start+n.duration&&n.start<o.start+o.duration))))continue;
    result.set(f.note,f);
  }
  return result;
}
export function activeTiming(p:Project,t:Track,bundledDigest?:string) {
  return t.stringTiming&&activeTimings(p,t,bundledDigest).get(t.stringTiming.note);
}
