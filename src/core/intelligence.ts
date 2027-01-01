import { ownsTone } from './humanize-history';
import type { Project, Track } from './project';
import { DEFAULT_ARTICULATION } from './articulation';
import { beginStrings, familyOf, newStringModel } from './modelling';
import { supportsPresetFirst } from '../audio/articulation';
import { profileFor, readInstrumentProfile, type InstrumentProfile } from './instrument-profile';
import { readDecisions, type StoredDecision } from './phrase-decisions';
import { readReferenceGuidance, type ReferenceGuidance } from './reference-guidance';

export type Interpretation = 'original'|'natural'|'expressive';
export interface InstrumentIntelligence {
  version:1;
  mode:'natural'|'expressive';
  enabled?:boolean;
  performance?:boolean;
  enhancement?:boolean;
  autoStrings?:boolean;
  profile?:InstrumentProfile;
  decisions?:StoredDecision[];
  reference?:ReferenceGuidance;
}

// An absent or unknown policy is always the previous player's behaviour.
// A damaged measurement must never prevent recovery of a written score.
export function readIntelligence(raw:unknown):InstrumentIntelligence|undefined {
  if(!raw||typeof raw!=='object')return;
  const i=raw as Record<string,unknown>;
  if(i.version!==1 || (i.mode!=='natural'&&i.mode!=='expressive'))return;
  const next:InstrumentIntelligence={version:1,mode:i.mode};
  for(const key of ['enabled','performance','enhancement','autoStrings'] as const){
    const value=i[key];
    if(value!==undefined){
      if(typeof value!=='boolean')return;
      next[key]=value;
    }
  }
  const profile=readInstrumentProfile(i.profile);
  const reference=readReferenceGuidance(i.reference);
  const decisions=readDecisions(i.decisions);
  if(profile)next.profile=profile;
  if(reference)next.reference=reference;
  if(decisions?.length)next.decisions=decisions;
  return next;
}

export function interpretation(t:Track):Interpretation {
  const i=t.intelligence;
  return i && i.enabled!==false ? i.mode : 'original';
}
export function withInterpretation(t:Track,mode:Interpretation):Track {
  if(t.reconstruction && (!!t.reconstruction.suspended!==(mode==='original')||
      mode!=='original'&&t.reconstruction.notes.some(d=>d.paused))){
    const notes=mode==='original'?t.reconstruction.notes:t.reconstruction.notes.map(({paused,...row})=>row);
    const next={...t,reconstruction:{...t.reconstruction,notes,suspended:mode==='original'}};
    if(mode===interpretation(t))return next;
    t=next;
  }
  if(mode===interpretation(t))return t;
  if(mode==='original')return {...t,intelligence:{...t.intelligence!,enabled:false}};
  return {...t,intelligence:{version:1,autoStrings:true,...t.intelligence,mode,enabled:true}};
}
export function newPart(t:Track){return withInterpretation(t,'natural');}
export function newComposition(p:Project){return {...p,tracks:p.tracks.map(newPart)};}
export function newInstrument(t:Track):Track {
  if(!t.intelligence)return t;
  const {reference,profile,...policy}=t.intelligence;
  return {...t,intelligence:{...policy,...(reference?.family===familyOf(t)&&{reference})}};
}

export function activeInterpretation(t:Track) {
  return interpretation(t)!=='original' && !t.autoPerformance?.enabled && !t.stringTiming;
}

// A modest virtual string, only after the actual bank has been measured.
// Explicit modelling, controller gestures, protected passages and saved
// timing approvals always own their routing. Never serialize this voice.
export function automaticVoice(t:Track,digest?:string,rate?:number):Track {
  const i=t.intelligence;
  if(!i?.autoStrings || !activeInterpretation(t) || i.enhancement===false ||
    t.articulation || t.variation || (t.enhancement&&!ownsTone(t)) || t.fingerprint || t.excitation || t.contour ||
    t.sections?.some(s=>s.musician) || t.sound.repetition.voices!==1 ||
    t.automation?.length || t.musician || t.feel || t.gestureTones || !supportsPresetFirst(t) ||
    t.notes.some(n=>n.pianoBalance || n.velocity<=0 || n.protected || n.autoHold || n.autoKept || n.excitation || n.fingerprint ||
      n.notation?.articulation || (!n.rebuilt||n.rebuilt.edited)&&(n.fingering || n.actions || n.articulation || n.contour || n.noteColour)) ||
    i.decisions?.some(d=>d.choice==='written'))return t;
  const profile=profileFor(t,digest,rate);
  if(!profile || profile.confidence<.55)return t;
  const family=familyOf(t);
  return {...beginStrings(t),articulation:{...DEFAULT_ARTICULATION,blend:i.mode==='expressive'?38:30,
    physical:{...newStringModel(family),presetFirst:true}}};
}
