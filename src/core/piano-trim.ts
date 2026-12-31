import type { Note, Track } from './project';

// Private level trims have a narrower scope than a freely edited contour.
// Changing bank, program or note must never apply a calibration by accident.
export interface PianoTrim {
  patch:string; digest:string;
  key:number; velocity:number; start:number; duration:number;
  sampleAttack:number; sampleSustain:number;
}
export function readPianoTrim(raw:unknown,n:Note):PianoTrim|undefined {
  if(!raw||typeof raw!=='object')return;
  const {patch,digest,key,velocity,start,duration,sampleAttack,sampleSustain}=raw as PianoTrim;
  if(typeof patch!=='string'||!/^(?:generaluser|[a-f0-9]{64}):0:\d{1,3}:\d{1,3}:\d{1,3}$/.test(patch)||
      typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest)||
      key!==n.key||velocity!==n.velocity||start!==n.start||duration!==n.duration||
      ![sampleAttack,sampleSustain].every(db=>Number.isFinite(db)&&Math.abs(db)<=2))return;
  return {patch,digest,key,velocity,start,duration,sampleAttack,sampleSustain};
}
export function plainPianoNote(n:Note) {
  return !n.protected&&!n.autoHold&&!n.autoKept&&!n.articulation&&!n.actions&&!n.fingering&&
    !n.notation&&!n.noteColour&&!n.excitation&&!n.fingerprint&&!n.contour;
}
export function plainPianoTrack(t:Track){
  return !t.instrument.isDrum&&!t.variation&&!t.sections&&!t.enhancement?.enabled&&
    !t.gestureTones&&!t.fingerprint&&!t.contour&&!t.excitation&&!t.autoPerformance?.enabled&&
    !t.feel&&!t.automation?.length&&!t.sound.pitch&&!t.sound.glide&&!t.sound.portamento&&
    !t.sound.softPedal&&t.sound.repetition.voices===1;
}
export function pianoTrim(n:Note,t:Track,patch:string,generalDigest?:string) {
  const b=n.pianoBalance;
  if(!b||b.patch!==patch||b.digest!==(t.instrument.bankId??generalDigest)||
    !plainPianoTrack(t)||!plainPianoNote(n)||!readPianoTrim(b,n))return;
  return {sampleAttack:b.sampleAttack,sampleSustain:b.sampleSustain};
}
