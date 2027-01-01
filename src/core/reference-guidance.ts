import { FAMILIES, type Family } from './families';
import { familyOf } from './modelling';
import type { Track } from './project';

/** Relative touch only. No PCM, note IDs, note times, pitches or device identifiers. */
export interface ReferenceGuidance {
  version:1;
  family:Family;
  source:'phrase'|'takes';
  examples:number;
  confidence:number;
  attack:number;
  dynamics:number;
  connection:number;
}

export function readReferenceGuidance(raw:unknown):ReferenceGuidance|undefined {
  if(!raw||typeof raw!=='object')return;
  const {version,family,source,examples,confidence,attack,dynamics,connection}=raw as ReferenceGuidance;
  if(version!==1||!FAMILIES.some(f=>f.id===family)||family==='drums'||
     (source!=='phrase'&&source!=='takes')||!Number.isInteger(examples)||examples<3||
     examples>(source==='phrase'?64:10)||!Number.isFinite(confidence)||confidence<.55||confidence>1||
     ![attack,dynamics,connection].every(x=>Number.isFinite(x)&&Math.abs(x)<=1)||
     (source==='takes'&&(dynamics!==0||connection!==0)))return;
  return {version,family,source,examples,confidence,attack,dynamics,connection};
}

export function guidanceFor(t:Track) {
  const hint=readReferenceGuidance(t.intelligence?.reference);
  return hint&&hint.family===familyOf(t)?hint:undefined;
}
