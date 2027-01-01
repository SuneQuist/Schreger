import { newInstrument } from '../core/intelligence';
import { copyPatch,patchId,type Track,type Patch } from '../core/project';
import { isFretted,suggestedFamily } from '../core/families';
import { activeImpact,activeSustained,changeFamily,familyOf,isStruck,modelTuning } from '../core/modelling';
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
  return newInstrument({...next,name:t.name===t.instrument.name?p.name:t.name});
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
  // Reserve the scarce verification slots for distinct acoustic profiles.
  // Never eliminate a possible fallback when the library is very small.
  const signature=(row:RatedPatch)=>JSON.stringify(row.profiles.map(p=>p&&[
    p.attack,p.crest.toFixed(2),...p.frames.flatMap(f=>[f.level,f.width,...f.bands,...f.harmonics].map(v=>v.toFixed(4)))]));
  const seen=new Set(retained?[signature(retained)]:[]);
  const unique:RatedPatch[]=[],fallback:RatedPatch[]=[];
  for(const row of others){
    const value=signature(row);
    if(seen.has(value))fallback.push(row);
    else {seen.add(value);unique.push(row);}
    if(unique.length>=limit)break;
  }
  return [...(retained?[retained]:[]),...[...unique,...fallback].slice(0,limit)];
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

export type PresetAdvice={
  confidence:'low'|'moderate'|'strong';
  reason:string; next:string; support:number; total:number;
};

// Confidence here describes agreement among the rendered comparisons. It
// cannot establish the identity of an instrument or separate a mixed source.
export function presetAdvice(choices:VerifiedPatch[],targets:PresetProfile[],family:ReturnType<typeof familyOf>,
  current:Patch,clean:boolean):PresetAdvice {
  const [best,other]=choices;
  const total=targets.length;
  const weak=(reason:string):PresetAdvice=>({confidence:'low',reason,
    next:'Keep the current sound and compare a second isolated note.',total,support:0});
  if(!best||!other||!total)return weak('Only one preset could be verified.');
  if(!clean)return weak('The source may contain other notes, room sound or a different pitch.');
  if(!choices.some(r=>patchId(r.patch)===patchId(current)))return weak('The current sound could not be checked.');
  const gap=other.score-best.score;
  if(gap<Math.max(.5,best.score*.05))return weak('The closest sounds are nearly tied.');
  if(best.score>30)return weak('Even the closest rendered sound differs substantially.');
  const support=best.nativeScores.filter((v,i)=>v+.05<other.nativeScores[i]).length;
  if(support*2<=total)return weak('The examples disagree about the closest sound.');
  const a=compareProfiles(targets[0],best.first).parts,b=compareProfiles(targets[0],other.first).parts;
  const names:Record<keyof typeof a,string>={spectrum:'frequency balance',harmonics:'overtone levels',
    brightness:'brightness',texture:'texture',space:'stereo width',decay:'decay',envelope:'level changes',attack:'attack'};
  const key=(Object.keys(a) as (keyof typeof a)[]).sort((x,y)=>(b[y]-a[y])-(b[x]-a[x]))[0];
  const reason=b[key]-a[key]>.01?'Closer '+names[key]+' on the first note than '+other.patch.name+'.':
    'The average difference across the training notes is smaller.';
  const immediate=targets[0].attack+10<best.first.attack;
  const slow=targets[0].attack>best.first.attack+10;
  const next=immediate?(isFretted(family)?'Try a firmer pluck before brightening the whole instrument.':
    isStruck(family)?'Try a firmer strike before changing the EQ.':'Compare a quicker attack in Enhance.'):
    slow?(family==='bowed'?'Try a gentler bow entrance.':'Compare a softer entrance in Enhance.'):
    a.harmonics>.2?'Compare the sustain in Deep before changing the attack.':
    a.texture>.15?'Check contact noise on a second take before adjusting the tone.':
    'Compare the current sound with this preset before refining the tone.';
  return {confidence:total>=3&&support===total&&gap>=3&&best.score<15?'strong':'moderate',support,total,reason,next};
}
