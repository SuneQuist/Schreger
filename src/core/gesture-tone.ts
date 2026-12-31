import { ARTICULATIONS, type Articulation } from './articulation';
import { contourKnobs, contourValue, readContour, type Contour } from './contour';
import { patchId, type Track } from './project';

// A correction is relative to the reusable instrument. Bind it to the bank
// and program it was measured on, never to a pitch, velocity or note ID.
export type GestureTone = {patch:string; contour?:Contour; tone?:number};
export type GestureTones = Partial<Record<Articulation,GestureTone>>;

export function readGestureTones(raw:unknown):GestureTones|undefined {
  const invalid=()=>Error('Invalid gesture tone.');
  if(!raw||typeof raw!=='object'||Array.isArray(raw)) throw invalid();
  const result:GestureTones={};
  for(const [key,value] of Object.entries(raw)) {
    const kind=ARTICULATIONS.find(a=>a.id===key)?.id;
    if(!kind||kind==='normal'||!value||typeof value!=='object') throw invalid();
    const {patch,tone}=value;
    if(typeof patch!=='string'||!/^(generaluser|[a-f0-9]{64}):0:\d{1,3}:\d{1,3}:\d{1,3}$/.test(patch)
       || (tone!==undefined && (!Number.isFinite(tone)||Math.abs(tone)>100))) throw invalid();
    const contour=value.contour===undefined?undefined:readContour(value.contour,true);
    if(contour||tone) result[kind]={patch,...(contour && {contour}),...(tone && {tone})};
  }
  return Object.keys(result).length?result:undefined;
}

export function gestureTone(track:Track,kind:Articulation) {
  const correction=track.gestureTones?.[kind];
  return correction && correction.patch===patchId(track.instrument) ? correction : undefined;
}

export function withGesture(track:Track,kind:Articulation,value?:GestureTone):Track {
  const gestureTones={...track.gestureTones};
  if(value) gestureTones[kind]=value;
  else delete gestureTones[kind];
  const next={...track};
  if(Object.keys(gestureTones).length) next.gestureTones=gestureTones;
  else delete next.gestureTones;
  return next;
}

// Compose in the same order as the shared trial. Clamp the gesture first,
// then add the player's existing note offsets in voiceTouch.
export function gestureContour(base?:Contour,delta?:Contour) {
  if(!delta)return base;
  const result={...base};
  for(const k of contourKnobs) {
    if(!delta[k.key])continue;
    const value=contourValue(k,base,delta);
    if(value===k.initial) delete result[k.key];
    else result[k.key]=value;
  }
  return result;
}

export function gestureMatch(source:Track,shared:Track,kind:Articulation):{track?:Track;reason?:string} {
  const patch=patchId(source.instrument);
  if(patch!==patchId(shared.instrument))
    return {reason:'To keep a gesture correction, match with the current SoundFont preset.'};
  if(kind==='normal'||source.instrument.isDrum)
    return {reason:'Select a fretted gesture to compare a separate correction.'};
  const previous=gestureTone(source,kind);
  const delta={...previous?.contour};
  let changed=false;
  for(const k of contourKnobs) {
    const base=contourValue(k,source.contour);
    if(base===contourValue(k,shared.contour))continue; // keep locked offsets, even if saturated
    const target=contourValue(k,shared.contour,previous?.contour);
    delta[k.key]=Number((target-base).toFixed(6));
    if(delta[k.key] !== (previous?.contour?.[k.key]??0))changed=true;
  }
  const tone=Math.max(-100,Math.min(100,(previous?.tone??0)+shared.sound.tone-source.sound.tone));
  if(!changed && tone===(previous?.tone??0))
    return {reason:'This match has no new Shaping or Tone changes for the gesture.'};
  const contour=readContour(delta,true);
  const value=contour||tone ? {patch,...(contour && {contour}),...(tone && {tone})} : undefined;
  return {track:withGesture(source,kind,value)};
}
