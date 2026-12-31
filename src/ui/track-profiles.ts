import type { Articulation } from '../core/articulation';
import { gestureTone, readGestureTones, withGesture } from '../core/gesture-tone';
import { readContour } from '../core/contour';
import { patchId, type Track } from '../core/project';
import type { AutoPerformance } from '../core/auto-performance';

// Only settings the user can see in the two editors. Never persist a
// performance snapshot, score data, audio, track ID, locks or mix state.
export function toneProfile(t:Track){
  return {patch:patchId(t.instrument),tone:t.sound.tone,contour:t.contour??{}};
}
export function useTone(t:Track,text:string):Track{
  const {patch,tone,contour}=JSON.parse(text);
  if(patch!==patchId(t.instrument)||!Number.isFinite(tone)||tone<0||tone>100)
    throw Error('Save a tone from the same SoundFont preset first.');
  return {...t,sound:{...t.sound,tone},contour:readContour(contour)};
}
export function gestureProfile(t:Track,kind:Articulation){
  const correction=gestureTone(t,kind);
  return correction ? {[kind]:correction} : undefined;
}
export function useGesture(t:Track,kind:Articulation,text:string){
  const correction=readGestureTones(JSON.parse(text))?.[kind];
  if(!correction||correction.patch!==patchId(t.instrument))
    throw Error('Save a correction for this gesture and SoundFont preset first.');
  return withGesture(t,kind,correction);
}
export function playingProfile(config:AutoPerformance){
  return {style:config.style,variation:config.variation,rhythm:!!config.rhythm};
}
export function usePlaying(config:AutoPerformance,text:string):AutoPerformance{
  const {style,variation,rhythm}=JSON.parse(text);
  if((style!=='finger'&&style!=='funk')||!Number.isInteger(variation)||variation<0||variation>100||
     typeof rhythm!=='boolean')throw Error('Save a bass style first.');
  return {...config,style,variation,rhythm};
}
