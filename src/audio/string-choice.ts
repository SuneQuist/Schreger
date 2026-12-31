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
  if(t.stringTiming||!canCompareStrings(t)||!stringChoice(t)||t.autoPerformance?.enabled||t.variation||
    t.enhancement?.enabled||t.sections||t.sound.repetition.voices!==1||
    t.notes.some(n=>n.protected||n.autoHold||n.autoKept||n.articulation||n.actions||
      n.notation?.articulation||n.noteColour||n.contour||n.pianoBalance||n.fingerprint||n.excitation))return false;
  const notes=[...t.notes].sort((a,b)=>a.start-b.start);
  return notes.every((n,i)=>!i||notes[i-1].start+notes[i-1].duration<=n.start);
}

// Times in seconds, on the output clock. Use full stereo windows only.
// The first 40 ms can be valid even when a 100 ms spectrum is unavailable.
export function stringWindows(x:Clip,at:number,next?:number,gateEnd?:number,nextEnd?:number,clean=true,spectrum=true) {
  const rate=x.rate, zero=Math.round(at*rate);
  const frame=(t?:number)=>t===undefined?Infinity:Math.round(t*rate);
  const nextFrame=frame(next),endFrame=frame(gateEnd);
  const heldUntil=Math.min(nextFrame,endFrame);
  const fits=(a:number,b:number,last:number)=>a>=0&&b>a&&b<=last&&b<=x.left.length&&b<=x.right.length;
  function level(ms:number,until:number,offset=zero,limit=heldUntil){
    const from=offset+Math.round(rate*ms/1000),to=offset+Math.round(rate*until/1000);
    if(!fits(from,to,limit))return;
    let power=0;
    for(let i=from;i<to;i++)power+=x.left[i]**2+x.right[i]**2;
    return power>0&&Number.isFinite(power)?10*Math.log10(power/(2*(to-from))):undefined;
  }
  const n=Math.round(rate*.1),size=2**Math.ceil(Math.log2(n));
  let upper=0,total=0;
  if(spectrum&&fits(zero,zero+n,heldUntil)){
    const bins=frameMeter(size,'readout')(x.left,x.right,zero,n);
    for(let i=0;i<bins.length;i++){
      total+=bins[i];
      if(i*rate>1000*size)upper+=bins[i];
    }
  }

  // Contrast the last 200 ms held with the first 200 ms after key-up.
  // Never extrapolate a clipped gate, or amplify a noisy denominator.
  const gate=endFrame-zero>=Math.round(.2*rate)?level(-200,0,endFrame):undefined;
  function tail(){
    if(!clean||!(endFrame>zero&&endFrame<nextFrame))return;
    const value=level(0,200,endFrame,nextFrame);
    if(value===undefined||value< -72)return;
    const head=level(0,40,endFrame,nextFrame);
    if(head===undefined||head< -72)return;
    // A second attack can be present in a recording with no score event.
    // Abstain on a strong resurgence. Gentle beating remains possible.
    let prior=head;
    for(let i=40;i<200;i+=40){
      const db=level(i,i+40,endFrame,nextFrame)??-Infinity;
      if(db> -72 && (db-head>6 || db-prior>12))return;
      prior=db;
    }
    return value;
  }
  const release=tail();
  const releaseVsGate=release!==undefined&&gate!==undefined&&gate>=-72 ? release-gate:undefined;
  return {attack:level(0,40),upper:total>0&&Number.isFinite(total)?100*upper/total:undefined,
    body:level(100,190),late:level(600,800),gate,release,releaseVsGate,
    next:next===undefined?undefined:level(0,40,nextFrame,frame(nextEnd))};
}
