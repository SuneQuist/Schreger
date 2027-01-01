import { type Project, type Track, patchId, PPQ } from '../core/project';
import { type CatalogBank, type InstrumentOption } from '../core/catalog';
import { candidatePresets, chosenPreset, fitPreset, presetGuard, zoneTargets } from '../core/recommend-presets';
import { inferRole } from '../core/reconstruct-score';
import { managedFader } from '../core/balance-mix';
import { withPreset } from './preset-selection';
import { analyzeInstrument, type InstrumentDevice } from './instrument-analysis';
import { zoneReader } from './check-string-timing';
import { mixWindow, balanceLevel, levelTake, compareLevels, type BalanceDevice } from './balance-analysis';
import { regionFor, type InstrumentProfile } from '../core/instrument-profile';

type AutomaticReview={current:InstrumentProfile;candidates:InstrumentOption[]};
type Fit=ReturnType<typeof fitPreset>;

// Keep the interactive comparison's wider choice of presets. In a combined
// review, spend the second bank decode and A/B renders on credible upgrades.
function better(current:Fit,candidate:Fit){
  return candidate.confidence>=.5&&candidate.coverage>=.2&&candidate.score>=current.score+2;
}

// A simultaneous change of velocity can cross a sample boundary. Ask the
// existing zone worker for a few additional points per played key. Only the
// intervals it verifies count, never interpolation across unknown samples.
function velocityChecks(points:{key:number;velocity:number}[]){
  const extra=[];
  const keys=new Map<number,Set<number>>();
  for(const {key,velocity} of points){
    if(!keys.has(key))keys.set(key,new Set());
    keys.get(key)!.add(velocity);
  }
  for(const [key,used] of keys)for(const velocity of [1,32,64,96,127])
    if(!used.has(velocity))extra.push({key,velocity});
  return [...points,...extra];
}
function allVelocities(points:{key:number}[],zones:({low:number;high:number}|undefined)[]){
  const coverage=new Map<number,Uint8Array>();
  for(const [i,p] of points.entries()){
    const zone=zones[i];
    if(!zone)return false;
    if(!coverage.has(p.key))coverage.set(p.key,new Uint8Array(127));
    coverage.get(p.key)!.fill(1,zone.low-1,zone.high);
  }
  return [...coverage.values()].every(row=>!row.includes(0));
}

export async function recommendOptions(p:Project,t:Track,selection:readonly string[],banks:readonly CatalogBank[],
    engine:InstrumentDevice&BalanceDevice,urls:{instrument:string;zones:string;check:string},
    signal:AbortSignal,progress:(value:string)=>void,automatic?:AutomaticReview){
  signal.throwIfAborted();
  const options=automatic?.candidates??candidatePresets(t,banks);
  if(options.length<2)throw Error('No matching alternative installed. Add another bank in SoundFont libraries.');
  const guard=presetGuard(t);
  if(guard)throw Error(guard+'. The current SoundFont is preserved.');
  const ids=new Set(selection),selected=t.notes.filter(n=>n.velocity>0&&(!ids.size||ids.has(n.id)));
  if(automatic)selected.sort((a,b)=>a.start-b.start||a.key-b.key);
  if(!selected.length)throw Error('Choose a phrase with sounding notes first.');
  const scope={...t,muted:false,solo:true};
  const source={...p,tracks:[scope],audioTracks:undefined,space:p.space?{...p.space,ambience:undefined}:undefined};
  const {seek,seconds}=mixWindow(source,automatic?2:4,scope,ids);
  const role=managedFader(t)?.role??inferRole(t);
  const points=zoneTargets(t.notes);
  const load=zoneReader(urls.zones,urls.check);
  const assessed:{option:typeof options[number];profile:InstrumentProfile;fit:ReturnType<typeof fitPreset>;
    zones:number;complete:boolean;index:number}[]=[];
  const omitted:string[]=[];
  for(const [index,option] of options.entries()){
    signal.throwIfAborted();
    const prefix=(index+1)+' of '+options.length+' · '+option.instrument.name;
    const instrument=withPreset(t,option.instrument);
    try{
      const profile=automatic&&index===0?automatic.current:await analyzeInstrument(instrument,engine,urls.instrument,signal,e=>
        progress(prefix+' · '+(e.stage==='cache'?'Checking cache':e.stage+' '+e.done+'/'+e.total)));
      signal.throwIfAborted();
      if(!profile)throw Error('No reliable samples in the probe range');
      const fit=fitPreset(t,selected,role,profile,PPQ);
      if(automatic&&index===0){
        assessed.push({option,profile,fit,index,zones:0,complete:false});
        continue;
      }
      if(automatic){
        if(!better(assessed[0].fit,fit)||fit.coverage<assessed[0].fit.coverage)continue;
        // A sparse profile can lose the panel's fit score just because fewer
        // velocities were tested. Require an advantage on the same material.
        const common=selected.filter(n=>regionFor(automatic.current,n.key,n.velocity)&&regionFor(profile,n.key,n.velocity));
        if(common.length<selected.length*.2||!better(fitPreset(t,common,role,automatic.current,PPQ),
            fitPreset(t,common,role,profile,PPQ)))continue;
      }
      const bank=engine.profileBanks.find(b=>b.id===(option.instrument.bankId??'generaluser'));
      if(!bank)throw Error('Library unavailable');
      progress(prefix+' · Verifying '+points.points.length+' played zones');
      const notes=automatic?velocityChecks(points.points):points.points;
      const zones=await load.many!({bank:bank.data,digest:profile.digest,rate:profile.rate,
        patch:{...option.instrument},notes},signal);
      signal.throwIfAborted();
      if(automatic&&!allVelocities(notes,zones))throw Error('Incomplete velocity coverage');
      const supported=zones.filter(Boolean).length;
      if(index>0&&supported<notes.length)throw Error('Missing samples in this part');
      assessed.push({option,profile,fit,index,
        zones:supported,complete:(!!automatic||points.exact)&&supported===notes.length});
    }catch(error){
      signal.throwIfAborted();
      if(index===0)throw error;
      omitted.push(option.bankName+' · '+option.instrument.name+' — '+(error instanceof Error?error.message:'Could not measure'));
    }
  }
  const [present,...rest]=assessed;
  const ranked=rest.sort((a,b)=>b.fit.score-a.fit.score||a.index-b.index);
  if(!ranked.length)throw Error('No second preset passed the checks. '+omitted.join(' · '));
  const picks:typeof assessed=[];
  const takes=[];
  const levels=[];
  for(const pick of [present,...ranked]){
    signal.throwIfAborted();
    const label=pick.option.bankName+' · '+pick.option.instrument.name;
    progress('Rendering '+label);
    const part=chosenPreset(scope,pick.option,pick.profile);
    const take=await levelTake(engine,{...source,tracks:[part]},signal,seconds,seek);
    const level=balanceLevel(take);
    if(level.lufs<=-70){
      if(!picks.length)throw Error('Current passage is silent. Check the mix and phrase.');
      omitted.push(label+' — No audible take');
      continue;
    }
    picks.push(pick);levels.push(level);takes.push(take);
    if(automatic&&picks.length===2)break;
  }
  if(picks.length<2)throw Error('No audible alternative. '+omitted.join(' · '));
  const pair=compareLevels(takes,levels);
  const decisive=picks.slice(1).find(r=>r.complete&&better(present.fit,r.fit)&&r.profile.patch!==patchId(t.instrument));
  return {picks,levels,pair,seek,seconds,role,omitted,zoneCount:points.points.length,
    recommended:decisive?picks.indexOf(decisive):0,selectionCount:selected.length};
}
