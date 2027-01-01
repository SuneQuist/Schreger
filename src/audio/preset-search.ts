import { onRenderGrid } from './match-wave';
import { comparePresetBranches,presetSession,trainingExamples } from './deep-presets';
import { familyOf } from '../core/modelling';
import { auditionInfo, analyse } from './reference';
import type { MatchOptions } from './match-reference';

import { patchId,type Track } from '../core/project';
import { calibration,profileSignal,probeKey,type BankJob,type BankReply,type Probe,type BankSource } from './preset-profile';
import { presetAdvice,pickFinalists,presetAllowed,scoreDry,verifyFinalists,type PresetScope,type PresetTarget,type RatedPatch } from './preset-selection';
import type { Signal } from './preset-profile';

type Complete=Extract<BankReply,{kind:'complete'}>;
export function analyzeBank(bank:BankSource,probes:Probe[],signal:AbortSignal,progress:(msg:string)=>void,refresh=false){
  return new Promise<Complete>((resolve,reject)=>{
    signal.throwIfAborted();
    const worker=new Worker(new URL('./preset-worker.ts',import.meta.url),{type:'module'});
    const finish=()=>{signal.removeEventListener('abort',cancel);worker.terminate();};
    const cancel=()=>{finish();reject(signal.reason);};
    signal.addEventListener('abort',cancel,{once:true});
    worker.onmessage=(event:MessageEvent<BankReply>)=>{
      const result=event.data;
      if(result.kind==='progress'){
        progress(bank.name+' · '+result.done+' / '+result.total+' probes');
        return;
      }
      finish();
      if(result.kind==='error')reject(Error(result.message));
      else resolve(result);
    };
    worker.onerror=e=>{finish();reject(Error(e.message||'The local SoundFont analysis worker could not start.'));};
    worker.onmessageerror=()=>{finish();reject(Error('Could not read the preset analysis.'));};
    try{
      progress('Reading '+bank.name+'…');
      worker.postMessage({bank,probes,refresh} satisfies BankJob);
    }catch(e){finish();reject(e);}
  });
}
export function bankSubset(bank:BankSource,track:Track,scope:PresetScope){
  const presets=bank.presets.filter(p=>presetAllowed(track,p,scope));
  return {id:bank.id,name:bank.name,data:bank.data,presets:[...new Map(presets.map(p=>[patchId(p),p])).values()]};
}

interface Search {
  banks:BankSource[];track:Track;scope:PresetScope;targets:PresetTarget[];signal:AbortSignal;
  render:(track:Track,index:number)=>Promise<Signal>;progress:(msg:string)=>void;
}
export async function findPreset({banks,track,scope,targets,signal,render,progress}:Search){
  signal.throwIfAborted();
  if(!targets.length||targets.length>10)throw Error('Choose one to ten isolated strikes.');
  const measured=targets.map(({reference,key})=>{
    const value=profileSignal(reference,key);
    if(!value)throw Error('Choose an audible isolated note with at least 40 ms of sound.');
    return value;
  });
  const primary=targets[0];
  const probes=calibration(primary.key,primary.velocity);
  const indices=targets.map(({key,velocity})=>{
    const probe=calibration(key,velocity)[0];
    const index=probes.findIndex(p=>probeKey(p)===probeKey(probe));
    return index<0?probes.push(probe)-1:index;
  });
  const all:RatedPatch[]=[];
  const summaries=[];
  const warnings:string[]=[];
  // One worker per bank, sequentially, to bound memory and keep a corrupt
  // custom bank from breaking recommendations from other libraries.
  for(const full of banks){
    const bank=bankSubset(full,track,scope);
    if(!bank.presets.length)continue;
    try{
      const {rows,cached,rendered,stored,failed,digest}=await analyzeBank(bank,probes,signal,progress);
      signal.throwIfAborted();
      let usable=0;
      for(const row of rows){
        const result=scoreDry(row,bank.name,measured,indices);
        if(result){all.push(result);usable++;}
      }
      summaries.push({bank:bank.name,digest,cached,rendered,stored,failed,total:rows.length,usable});
      if(!stored)warnings.push(bank.name+' · local profile storage unavailable');
      if(failed)warnings.push(bank.name+' · '+failed+' failed probes');
    }catch(e){
      signal.throwIfAborted();
      warnings.push(bank.name+' · '+(e instanceof Error?e.message:'analysis failed'));
    }
  }
  if(!all.length)throw Error(warnings[0]??'No playable preset for that note. Try all instruments or another register.');
  const finalists=pickFinalists(all,track.instrument);
  const verified=await verifyFinalists(finalists,track,targets,measured,signal,render,progress);
  if(!verified.choices.some(r=>patchId(r.patch)===patchId(track.instrument)))
    warnings.push('The current preset could not be verified. Compare the alternatives by ear.');
  const clean=!track.instrument.isDrum&&targets.every(({reference,key})=>{
    const row=analyse(reference);
    return row.confidence>.55&&row.frames[0].offGrid<.25&&row.width<55&&
      Math.abs(1200*Math.log2(row.hz/(440*2**((key-69)/12))))<55;
  });
  const advice=presetAdvice(verified.choices,measured,familyOf(track),track.instrument,clean);
  return {advice,choices:verified.choices,warnings:[...warnings,...verified.errors],summaries,probes,measured,
    screened:all.map(({bank,patch,dry,scores})=>({bank,patch,dry,scores})).sort((a,b)=>a.dry-b.dry)};
}
export type SearchResult=Awaited<ReturnType<typeof findPreset>>;

// Screen using the cached dry measurements, verify through the exact
// audition path, then reuse those renders as starting points for Deep.
export async function matchWithPresets(options:MatchOptions,banks:BankSource[],scope:PresetScope,progress:(msg:string)=>void){
  const track=options.original??options.session.tracks[0],signal=options.signal;
  const training=trainingExamples(options);
  const targets=training.map(({session,reference,before})=>{
    if(session.tracks[0].notes.filter(n=>n.velocity>0).length!==1)
      throw Error('Choose a test note or a single written note for each recording.');
    const {key,velocity}=auditionInfo(session);
    return {key,velocity,reference:onRenderGrid(reference,before.rate)};
  });
  const references=targets.map(t=>t.reference);
  const verify=async()=>{
    const clips=new Map<string,Signal[]>();
    let verificationRenders=0;
    const result=await findPreset({track,banks,targets,scope,signal,progress,render:async(candidate,i)=>{
      const p=candidate.instrument,id=patchId(p),example=training[i];
      if(!clips.has(id))clips.set(id,[]);
      const check=async()=>{
        verificationRenders++;
        return options.render(presetSession(example.session,p),0,options.maxTrials??120,'Verify '+p.name,example.seconds);
      };
      const clip=id===patchId(track.instrument)?example.before:await check();
      clips.get(id)![i]=clip;
      return clip;
    }});
    const seeds=result.choices.map(({patch,bank,score})=>({patch,bank,score,clips:clips.get(patchId(patch))!}));
    const profiles=result.summaries.reduce((totals,b)=>({
      cached:totals.cached+b.cached,rendered:totals.rendered+b.rendered
    }),{cached:0,rendered:0});
    return {seeds,info:{screened:result.screened.length,warnings:result.warnings,verificationRenders,profiles,references,advice:result.advice}};
  };
  const activeFirst=(options.maxTrials??120)>=24&&Number.isFinite(options.maxTrials??120)&&
    banks.reduce((n,b)=>n+bankSubset(b,track,scope).presets.length,0)>=3;
  if(activeFirst)return comparePresetBranches(options,[],{screened:0,warnings:[],verificationRenders:0,references},verify);
  const {seeds,info}=await verify();
  return comparePresetBranches(options,seeds,info);
}
