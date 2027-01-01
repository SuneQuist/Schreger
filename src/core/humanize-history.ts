import { copyPatch, patchId, type Patch, type Track } from './project';
import { readEnhancement, type Enhancement } from './enhancement';
import { readInstrumentProfile, type InstrumentProfile } from './instrument-profile';

// Small ownership receipts. Never deserialize a backup track or arbitrary
// sound controls from the project. Note history lives with Adjust note.
export interface HumanHistory {
  version:1;
  preset?:{original:Patch;applied:Patch;profile?:InstrumentProfile};
  enhancement?:Enhancement;
  volume?:number;
}

function safePatch(p:Patch,current:Patch){
  return !!p&&typeof p.name==='string'&&p.name.length>0&&p.name.length<=256&&
    p.program===current.program&&p.isDrum===current.isDrum&&
    [p.bankMSB,p.bankLSB].every(v=>Number.isInteger(v)&&v>=0&&v<=127)&&
    (p.bankId===undefined||typeof p.bankId==='string'&&/^[a-f0-9]{64}$/.test(p.bankId))&&
    p.layout===current.layout&&(p.tuning===undefined||Array.isArray(p.tuning)&&
      p.tuning.length>0&&p.tuning.length<=12&&p.tuning.every(v=>Number.isInteger(v)&&v>=0&&v<=127));
}
export function ownsTone(t:Track){
  const tone=t.humanized?.enhancement;
  return !!tone&&!!t.enhancement&&tone.patch===patchId(t.instrument)&&
    (tone===t.enhancement||JSON.stringify(tone)===JSON.stringify(t.enhancement));
}
export function readHumanHistory(raw:unknown,t:Track):HumanHistory|undefined{
  const x=raw as HumanHistory;
  if(x?.version!==1)return;
  const h:HumanHistory={version:1},p=x.preset;
  if(p&&safePatch(p.original,t.instrument)&&safePatch(p.applied,t.instrument)&&
     JSON.stringify(copyPatch(p.applied))===JSON.stringify(copyPatch(t.instrument))){
    const profile=readInstrumentProfile(p.profile);
    h.preset={original:copyPatch(p.original),applied:copyPatch(p.applied),
      ...(profile?.patch===patchId(p.original)&&{profile})};
  }
  if(x.enhancement&&t.enhancement){
    try{
      const tone=readEnhancement(x.enhancement);
      if(tone.patch===patchId(t.instrument)&&JSON.stringify(tone)===JSON.stringify(readEnhancement(t.enhancement)))
        h.enhancement=t.enhancement;
    }catch{ /* Ignore an invalid receipt without disabling a valid performance. */ }
  }
  if(x.volume!==undefined&&x.volume===t.balance?.applied&&x.volume===t.sound.volume)h.volume=x.volume;
  return h.preset||h.enhancement||h.volume!==undefined?h:undefined;
}
