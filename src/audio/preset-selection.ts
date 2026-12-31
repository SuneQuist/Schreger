import { copyPatch,patchId,type Track,type Patch } from '../core/project';
import { isFretted,suggestedFamily } from '../core/families';
import { activeImpact,activeSustained,changeFamily,familyOf,modelTuning } from '../core/modelling';
import { matchBandwidth } from './match-wave';
import { compareProfiles,profileSignal,type PresetProfile,type ProfileRow,type Signal } from './preset-profile';

export type PresetScope='family'|'all';
export interface PresetTarget { key:number;velocity:number;reference:Signal }
export interface RatedPatch {
  patch:Patch;
  bank:string;
  dry:number;
  scores:number[];
  profiles:(PresetProfile|null)[];
}
export type VerifiedPatch=RatedPatch & {
  score:number;
  nativeScores:number[];
  clip:Signal;
  first:PresetProfile;
};
export function presetAllowed(t:Track,p:Patch,scope:PresetScope){
  if(t.instrument.isDrum!==p.isDrum)return false;
  if(patchId(p)===patchId(t.instrument))return true;
  if(t.variation&&patchId({...t.instrument,...t.variation.alternate})===patchId(p))return false;
  if(scope==='family' && !p.isDrum && suggestedFamily(p)!==familyOf(t))return false;
  if((t.instrument.bankId??'generaluser')!==(p.bankId??'generaluser')){
    // Alternate program numbers belong to a bank. Never discard or silently
    // redirect either an active companion or a parked one.
    if(t.variation || t.articulation?.physical?.companion.alternate ||
      Object.values(t.modelling?.strings??{}).some(s=>s?.physical?.companion.alternate))return false;
  }
  return true;
}
export function withPreset(t:Track,p:Patch):Track{
  if(!presetAllowed(t,p,'all'))throw Error('This change would replace a bank-specific layer or switch drum mode.');
  if(patchId(t.instrument)===patchId(p))return t;
  const instrument=copyPatch(p);
  if(t.instrument.layout)instrument.layout=t.instrument.layout;
  if(t.instrument.tuning)instrument.tuning=[...t.instrument.tuning];
  // Retain a configured mechanism and fingering even when an all-family
  // search finds a useful sample outside its declared instrument family.
  const family=familyOf(t);
  const configured=t.articulation||t.autoPerformance?.enabled||activeImpact(t)||activeSustained(t)||
    t.notes.some(n=>n.fingering||n.actions||n.articulation);
  const override=t.modelling?.override??(configured && family!==suggestedFamily(instrument)?family:undefined);
  const next=family===suggestedFamily(instrument)&&!override?{...t,instrument}:changeFamily(t,override,instrument);
  if(isFretted(family)&&familyOf(next)===family){
    // Imported tablature can default to six strings even for a four-string
    // bass. Preserve the effective layout, including previously implicit opens.
    const old=modelTuning(t),fresh=modelTuning(next);
    if(old.length!==fresh.length||old.some((v,i)=>v!==fresh[i]))instrument.tuning=old.slice();
  }
  return {...next,name:t.name===t.instrument.name?p.name:t.name};
}
const mean=(x:number[])=>x.reduce((s,n)=>s+n,0)/x.length;
export function scoreDry(row:ProfileRow,bank:string,targets:PresetProfile[],indices:number[]):RatedPatch|undefined{
  if(!targets.length||targets.length!==indices.length)return;
  const scores:number[]=[];
  for(const [i,target] of targets.entries()){
    const profile=row.profiles[indices[i]];
    if(!profile)return;
    scores.push(compareProfiles(target,profile).score);
  }
  return {...row,bank,scores,dry:mean(scores)};
}
export function pickFinalists(rows:RatedPatch[],current:Patch,limit=4){
  const retained=rows.find(r=>patchId(r.patch)===patchId(current));
  const others=rows.filter(r=>r!==retained).sort((a,b)=>a.dry-b.dry||patchId(a.patch).localeCompare(patchId(b.patch)));
  return [...(retained?[retained]:[]),...others.slice(0,limit)];
}
export function orderFinalists(rows:VerifiedPatch[],current:Patch){
  const sorted=rows.slice().sort((a,b)=>a.score-b.score||a.dry-b.dry||patchId(a.patch).localeCompare(patchId(b.patch)));
  const i=sorted.findIndex(r=>patchId(r.patch)===patchId(current));
  // Flat full-model output must not manufacture a recommendation.
  if(i>0&&sorted[i].score-sorted[0].score<.05)sorted.unshift(...sorted.splice(i,1));
  return sorted;
}
export async function verifyFinalists(rows:RatedPatch[],t:Track,targets:PresetTarget[],profiles:PresetProfile[],
  signal:AbortSignal,render:(track:Track,index:number)=>Promise<Signal>,progress:(s:string)=>void){
  const tested:VerifiedPatch[]=[];
  const errors:string[]=[];
  for(const [i,row] of rows.entries()){
    const track=withPreset(t,row.patch);
    try{
      const nativeScores:number[]=[];
      let clip:Signal|undefined,first:PresetProfile|undefined;
      for(const [j,target]of targets.entries()){
        signal.throwIfAborted();
        progress('Checking '+row.patch.name+' · '+(i+1)+' of '+rows.length+(targets.length>1?' · note '+(j+1)+' of '+targets.length:''));
        const audio=await render(track,j);
        signal.throwIfAborted();
        const measured=profileSignal(target.reference?matchBandwidth(audio,target.reference):audio,target.key);
        if(!measured)throw Error('No measurable sound');
        nativeScores.push(compareProfiles(profiles[j],measured).score);
        if(!j){clip=audio;first=measured;}
      }
      if(clip&&first)tested.push({...row,score:mean(nativeScores),nativeScores,clip,first});
    }catch(error){
      signal.throwIfAborted();
      errors.push(row.patch.name+' · '+(error instanceof Error?error.message:'render failed'));
    }
  }
  if(!tested.length)throw Error('No verified presets. '+(errors[0]??'Choose a different family or note.'));
  return {choices:orderFinalists(tested,t.instrument),errors};
}
