import { renderTrackSections } from './arrangement-render';
import { applyBalance, customFader, managedFader, type BalanceRow } from './balance-mix';
import { phraseScope, type HumanPart } from './humanize-performance';
import { readHumanHistory, type HumanHistory } from './humanize-history';
import { audibleTracks, copyPatch, type Project, type Track } from './project';
import { chosenPreset } from './recommend-presets';
import { approveReconstruction, bakeReconstruction, editableRebuilt, restoreRebuilt, trackOwner, type Scope } from './reconstruction';
import { wholeSoundAllowed, type SoundReview } from '../audio/humanize-analysis';

type Mask=NonNullable<Scope>;
type Keys=ReadonlySet<string>;
export function reviewScope(p:Project,t:Track,mode:string,initial:Scope,selection:readonly string[],position:number,locked:(t:Track)=>boolean){
  const ids=new Map<string,Set<string>>(),whole=new Set<string>(),held:string[]=[];
  const arrangement=mode==='Arrangement',sections=mode==='Selected sections'||mode==='Imported notes';
  const tracks=arrangement?audibleTracks(p):sections?p.tracks.filter(x=>initial?.has(x.id)):[t];
  for(const part of tracks){
    if(locked(part)){held.push(part.name);continue;}
    const target=mode==='Phrase'?phraseScope(p,part,selection[0],position):
      mode==='Selected notes'?new Set(selection.length?selection:initial?.get(part.id)??[]):
      sections?initial?.get(part.id)??new Set<string>():undefined;
    const active=new Set(part.notes.filter(n=>n.velocity>0).map(n=>n.id));
    const played=part.sections?new Set(renderTrackSections(part).flatMap(r=>r.track.notes.map(n=>n.id))):active;
    const allowed=new Set([...active].filter(id=>played.has(id)&&(!target||target.has(id))));
    if(allowed.size)ids.set(part.id,allowed);
    if((arrangement||mode==='Instrument')&&allowed.size&&allowed.size===active.size)whole.add(part.id);
  }
  return {ids,whole,held};
}

export function canReviewTrack(p:Project,t:Track,whole:Keys){
  return whole.has(t.id)&&!trackOwner(p,t)&&!t.humanized&&!t.balance&&wholeSoundAllowed(t);
}
function withBank(t:Track,s:SoundReview){
  const alt=s.alternative!;
  if(alt.option.instrument.program!==t.instrument.program)return t;
  const next=chosenPreset(t,alt.option,alt.profile);
  if(next===t)return t;
  return {...t,instrument:next.instrument,...(t.intelligence&&{intelligence:{...t.intelligence,profile:alt.profile}})};
}
// Profiles inform the scorer. Probing a bank must never opt the user into
// a different live voice, or even write a cache entry to a protected part.
export function measuredScore(p:Project,sounds:readonly SoundReview[],presets:Keys,whole:Keys):Project{
  const result=new Map(sounds.map(s=>[s.id,s]));
  return {...p,tracks:p.tracks.map(t=>{
    const s=result.get(t.id);
    if(!s)return t;
    if(presets.has(t.id)&&s.alternative&&canReviewTrack(p,t,whole)){
      const measured=withBank(t,s);
      if(measured!==t)return measured.intelligence?measured:
        {...measured,intelligence:{version:1,mode:'natural',profile:s.alternative.profile}};
    }
    if(!s.profile&&t.intelligence?.profile){
      const {profile,...policy}=t.intelligence;
      return {...t,intelligence:policy};
    }
    return s.profile?{...t,intelligence:{version:1,mode:'natural',...t.intelligence,profile:s.profile}}:t;
  })};
}

export function applyHumanize(p:Project,parts:readonly HumanPart[],ids:Mask,whole:Keys,
    sounds:readonly SoundReview[],presets:Keys,tones:Keys,mix:readonly BalanceRow[]):Project{
  const changes=new Map(parts.filter(x=>!x.preserved).map(x=>[x.id,x]));
  const results=new Map(sounds.map(x=>[x.id,x]));
  const approved=new Map<string,Set<string>>(),faders=new Set<string>();
  const input={...p,tracks:p.tracks.map(t=>{
    const part=changes.get(t.id),target=ids.get(t.id);
    if(!part||!target?.size||trackOwner(p,t))return t;
    const previous=new Set(t.reconstruction?.notes.map(n=>n.id));
    for(const n of t.notes)if(n.rebuilt||n.writtenDynamic)previous.add(n.id);
    const actual=new Set(part.notes.filter(n=>target.has(n.id)&&!previous.has(n.id)).map(n=>n.id));
    if(actual.size)approved.set(t.id,actual);
    if(!canReviewTrack(p,t,whole)||t.notes.some(n=>n.velocity>0&&!target.has(n.id)))return t;
    if(!customFader(t)&&!t.automation?.length&&!t.sections?.some(s=>s.automation?.length))faders.add(t.id);
    const s=results.get(t.id);
    if(!s?.alternative||!presets.has(t.id))return t;
    const next=withBank(t,s);
    if(next===t)return t;
    const history:HumanHistory={version:1,preset:{original:copyPatch(t.instrument),applied:copyPatch(next.instrument),
      ...(t.intelligence?.profile&&{profile:t.intelligence.profile})}};
    return {...next,humanized:history};
  })};
  const baked=approved.size?bakeReconstruction(approveReconstruction(input,parts,approved),approved,true):input;
  const tracks=baked.tracks.map((b,i)=>{
    const original=p.tracks[i],t=input.tracks[i],part=changes.get(t.id);
    let next=t;
    if(b.notes!==t.notes&&part){
      const reasons=new Map(part.notes.map(n=>[n.id,n.reason]));
      const notes=b.notes.map((n,j)=>n===t.notes[j]||!n.rebuilt||!approved.get(t.id)?.has(n.id)?t.notes[j]:
        {...n,rebuilt:{...n.rebuilt,humanized:true as const,reason:(reasons.get(n.id)||n.rebuilt.reason).slice(0,180)}});
      next={...next,notes};
    }
    const result=results.get(t.id);
    const tone=t!==original?result?.alternative?.enhancement:result?.enhancement;
    if(tone&&tones.has(t.id)&&part&&canReviewTrack(p,original,whole)&&
       original.notes.every(n=>n.velocity<=0||ids.get(t.id)?.has(n.id))){
      next={...next,enhancement:tone,humanized:{version:1,...next.humanized,enhancement:tone}};
    }
    return next;
  });
  const result=applyBalance({...p,tracks},mix.filter(r=>faders.has(r.id)));
  const final=result.tracks.map((t,i)=>t===tracks[i]?t:
    {...t,humanized:{version:1 as const,...t.humanized,volume:t.sound.volume}});
  return final.every((t,i)=>t===p.tracks[i])?p:{...p,tracks:final};
}

export function restoreHumanize(p:Project,ids:Mask,whole:Keys):Project{
  const tracks=p.tracks.map(t=>{
    const target=ids.get(t.id);
    if(!target||trackOwner(p,t))return t;
    const undo=new Set(t.notes.filter(n=>target.has(n.id)&&n.rebuilt?.humanized&&editableRebuilt(n)).map(n=>n.id));
    let next=undo.size?restoreRebuilt(t,undo,false):t;
    const h=readHumanHistory(t.humanized,t);
    if(!whole.has(t.id)||!h||t.notes.some(n=>n.velocity>0&&!target.has(n.id)))return next;
    // Temporarily remove only our own treatments to check today's guards.
    const {humanized,...candidate}=next;
    if(h.enhancement)delete candidate.enhancement;
    if(!wholeSoundAllowed(candidate))return next;
    if(h.preset){
      candidate.instrument=copyPatch(h.preset.original);
      if(candidate.intelligence){
        const {profile,...policy}=candidate.intelligence;
        candidate.intelligence={...policy,...(h.preset.profile&&{profile:h.preset.profile})};
      }
    }
    const fader=managedFader(next);
    if(h.volume!==undefined&&fader){
      candidate.sound={...candidate.sound,volume:fader.original};
      delete candidate.balance;
    }
    return candidate;
  });
  return tracks.every((t,i)=>t===p.tracks[i])?p:{...p,tracks};
}
