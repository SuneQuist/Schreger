import type { Gesture } from './gesture-voice';
import { resolveExcitation, type Excitation, type Fingerprint } from '../core/fingerprint';
import type { Note, Track } from '../core/project';
import { gestureContour, type GestureTone } from '../core/gesture-tone';
import { resolvedContour, type Contour } from '../core/contour';
import { straight } from '../core/mix';
import type { Feel } from '../core/mix';

// A cropped reference excerpt can keep its original performance without
// shifting note onsets, durations or controller events back to that tick.
export function performanceId(track:Track,note:Note) {
  return track.id+'/'+note.id+'/'+(note.performanceStart??note.start);
}

// Stable per-note/per-voice random number, unaffected by unrelated edits.
export function random01(seed: number, id: string, voice: number): number {
  let hash = (seed ^ Math.imul(voice + 1, 0x9e3779b9)) >>> 0;

  for (let index = 0; index < id.length; index++)
    hash = Math.imul(hash ^ id.charCodeAt(index), 16777619) >>> 0;

  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x7feb352d);
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x846ca68b);
  hash ^= hash >>> 16;

  return (hash >>> 0) / 4294967296;
}

export interface Touch extends Feel { gesture?:Gesture; seed: number; vibrato?: number; noteTone?: number; contour?: Contour; excitation?: Excitation; fingerprint?: Fingerprint }

// Fixed, independent streams. Editing a range does not re-roll the others.
// A shared effort component relates loudness, brightness and attack speed.
export function performanceFor(range: Feel, seed: number, id: string, voice: number): Touch {
  const base = Math.floor(random01(seed, id, voice) * 4294967296);
  const draw = (i: number) => random01(base, '', i) + random01(base, '', i + 10) - 1;
  const effort = draw(1);
  return {
    seed: base, timing: range.timing * draw(0), velocity: Math.round(range.velocity * effort),
    pitch: range.pitch * draw(2), attack: range.attack * (.65 * draw(3) - .35 * effort),
    decay: range.decay * draw(4), release: range.release * draw(5),
    tone: range.tone * (.55 * draw(6) + .45 * effort), start: range.start * random01(base, '', 7)
  };
}

// Equal power at the crossover. SF2 attenuation is in centibels.
export function blendAttenuation(velocity: number, threshold: number, width: number, alternate: boolean) {
  const t = Math.max(0, Math.min(1, .5 + (velocity - threshold + .5) / (2 * width)));
  const weight = alternate ? t : 1 - t;
  return weight === 0 ? Infinity : -100 * Math.log10(weight);
}

export function withContour(touch:Touch|undefined, settings?:Contour, delta?:Contour):Touch {
  return {...(touch??{...straight,seed:0}),contour:resolvedContour(settings,delta)};
}

export function voiceTouch(touch:Touch|undefined,track:Track,note?:Note,gesture?:GestureTone,auto?:Contour,seconds?:number):Touch {
  const shaped=withContour(touch,gestureContour(auto?{...auto,...track.contour}:track.contour,gesture?.contour),note?.contour);
  // Auto-only coefficients are validated as preset evidence, never read
  // from the editable contour or exposed as project knobs.
  if(auto?.autoMotion){
    const c=shaped.contour??={};
    for(const k of Object.keys(auto))if(k.startsWith("auto"))c[k]=auto[k];
  }else if(auto?.autoBody||auto?.autoTail)shaped.contour={...shaped.contour,autoBody:auto.autoBody,autoTail:auto.autoTail};
  if(note?.swell && seconds && seconds>0){
    // Private voice data. No channel CC11 is sent across overlapping notes.
    shaped.contour={...shaped.contour,phraseDepth:note.swell,phraseSeconds:seconds};
  }
  if(gesture?.tone)shaped.noteTone=(shaped.noteTone??0)+gesture.tone;
  const excitation=resolveExcitation(track.excitation,note?.excitation);
  if (excitation) shaped.excitation=excitation;
  const fp=note?.fingerprint??track.fingerprint;
  if (fp?.blend && fp.modes.length) shaped.fingerprint=fp;
  return shaped;
}
