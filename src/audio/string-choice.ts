import { DEFAULT_ARTICULATION } from '../core/articulation';
import { beginStrings, familyOf, newStringModel } from '../core/modelling';
import type { Track } from '../core/project';
import { supportsPresetFirst } from './articulation';
import { frameMeter } from './spectrum';
import type { Clip } from './reference';

export const stringNames=['Original','Existing model','Preset first'] as const;
export type StringChoice = 0|1|2;
export function canCompareStrings(track:Track) {
  const a=track.articulation??DEFAULT_ARTICULATION;
  return !!(a.enabled && a.blend>0 && a.blend<100 && !a.physical?.companion.enabled && supportsPresetFirst(track));
}
export function stringChoice(t:Track):StringChoice {
  const p=t.articulation?.physical;
  return p?.enabled ? p.presetFirst?2:1 : 0;
}
export function physicalTrack(track:Track,enabled:boolean):Track {
  const base=track.articulation??DEFAULT_ARTICULATION;
  const physical={...(base.physical??newStringModel(familyOf(track))),enabled};
  return {...beginStrings(track),articulation:{...base,physical}};
}
export function chooseStrings(track:Track,choice:StringChoice):Track {
  if(!canCompareStrings(track))throw Error('Choose a supported electric string blend first.');
  if(stringChoice(track)===choice)return track;
  const t=physicalTrack(track,choice!==0);
  const a=t.articulation!, physical={...a.physical!};
  if(choice===2)physical.presetFirst=true;
  else delete physical.presetFirst;
  return {...t,articulation:{...a,physical}};
}

// Only compare a track-wide change when all its notes can share that
// decision. Overlapping gates could create or remove same-string cutoffs.
// A manual preview can still audition mixed techniques without retagging them.
export function matchableStrings(t:Track) {
  if(!canCompareStrings(t)||!stringChoice(t)||t.autoPerformance?.enabled||t.variation||
    t.enhancement?.enabled||t.sections||t.sound.repetition.voices!==1||
    t.notes.some(n=>n.protected||n.autoHold||n.autoKept||n.articulation||n.actions||
      n.notation?.articulation||n.noteColour||n.contour||n.pianoBalance||n.fingerprint||n.excitation))return false;
  const notes=[...t.notes].sort((a,b)=>a.start-b.start);
  return notes.every((n,i)=>!i||notes[i-1].start+notes[i-1].duration<=n.start);
}

// Keep the score clock fixed. Report actual level changes before matching
// and a gain-independent share of upper energy. Missing sound has no ratio.
export function stringWindows(x:Clip,at:number,next?:number) {
  const rate=x.rate, zero=Math.round(at*rate);
  function level(ms:number,until:number,offset=zero){
    const from=offset+Math.round(rate*ms/1000),to=offset+Math.round(rate*until/1000);
    if((offset===zero&&next!==undefined&&to>Math.round(next*rate))||from<0||to>x.left.length||to>x.right.length||to<=from)return;
    let power=0;
    for(let i=from;i<to;i++)power+=x.left[i]**2+x.right[i]**2;
    return power>0?10*Math.log10(power/(2*(to-from))):undefined;
  }
  const n=Math.round(rate*.1),size=2**Math.ceil(Math.log2(n));
  let upper=0,total=0;
  if(zero>=0 && zero+n<=x.left.length && zero+n<=x.right.length){
    const bins=frameMeter(size)(x.left,x.right,zero,n);
    for(let i=1;i<bins.length;i++){
      total+=bins[i];
      if(i*rate>1000*size)upper+=bins[i];
    }
  }
  return {attack:level(0,40),upper:total?100*upper/total:undefined,body:level(100,190),
    late:level(600,800),next:next===undefined?undefined:level(0,40,Math.round(next*rate))};
}
